// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app.rs (message_view, radio_view: a message that
// came by radio before its relay copy, and the radio mark it keeps after) and core/src/app/radio.rs (receive_by_radio,
// drop_radio_text). Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! The radio messages laid over MDK's rows (#1030): a received text MDK doesn't have yet is a row of its own in the
//! conversation window, the chat list's preview and its unread count, until the relay copy with the same id comes. Every
//! message that travelled by radio keeps its radio fields after that. See docs/radio.md.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use tokio::sync::broadcast::{self, error::RecvError};

use super::{KnownMessage, RadioMessage, RadioStore, RadioUpdate, view::MessageRadio};
use crate::subscriptions::{Received, Revision, SubscriptionSource};

/// A received radio message MDK doesn't have yet: a row of its own.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RadioRow {
    pub chat_id: String,
    pub id: String,
    /// The sender's account key, in hex.
    pub sender: String,
    pub text: String,
    /// The sender's time, in milliseconds since the Unix epoch (whole seconds).
    pub sent_at: u64,
    /// When this device kept it: orders rows sent within the same second.
    pub kept_at: u64,
    /// The user saw it as a row of its own.
    pub read: bool,
}

impl RadioRow {
    /// The sender's time in seconds, as MDK's `timeline_at`.
    pub fn timeline_at(&self) -> u64 {
        self.sent_at / 1000
    }
}

/// What the radio adds to one chat.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ChatOverlay {
    /// The radio fields of every message of the chat that travelled by radio, by MDK's id.
    pub marks: BTreeMap<String, MessageRadio>,
    /// Received ones MDK doesn't have yet, oldest first.
    pub rows: Vec<RadioRow>,
}

impl ChatOverlay {
    /// From the chat's messages in the radio store. Only a received one that still holds its text is a row: one whose
    /// relay copy came, that its sender deleted or whose time is up holds none.
    pub fn from_messages(messages: &[RadioMessage]) -> Self {
        let marks = messages
            .iter()
            .map(|message| (message.id.clone(), MessageRadio::from(message)))
            .collect();
        let mut rows: Vec<RadioRow> = messages
            .iter()
            .filter(|message| !message.outgoing && !message.deleted && !message.expired)
            .filter_map(|message| {
                Some(RadioRow {
                    chat_id: message.chat_id.clone(),
                    id: message.id.clone(),
                    sender: message.sender.clone(),
                    text: message.text.clone()?,
                    sent_at: message.sent_at,
                    kept_at: message.kept_at,
                    read: message.read,
                })
            })
            .collect();
        rows.sort_by_key(|row| (row.sent_at, row.kept_at));
        Self { marks, rows }
    }

    pub fn mark(&self, id: &str) -> Option<MessageRadio> {
        self.marks.get(id).cloned()
    }

    /// The rows the user hasn't seen: not read as rows, and after what MDK's read state passed (`last_read_timeline_at`,
    /// in seconds). Oldest first.
    pub fn unread(&self, last_read_timeline_at: Option<u64>) -> impl Iterator<Item = &RadioRow> {
        self.rows.iter().filter(move |row| {
            !row.read && last_read_timeline_at.is_none_or(|read| row.timeline_at() > read)
        })
    }
}

/// Where a row goes in a window over MDK's rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    /// MDK's row at this index of its page.
    Native(usize),
    /// The radio row at this index of [`ChatOverlay::rows`].
    Radio(usize),
}

/// MDK's rows, whose `timeline_at` are `times` (oldest first), with the radio rows laid between them by time: a radio
/// row after MDK's rows of the same second. A page with more before it takes no radio row older than its first row, and
/// one with more after it none newer than its last: those belong to another page.
pub fn place(times: &[u64], more_before: bool, more_after: bool, rows: &[RadioRow]) -> Vec<Slot> {
    let first = times.first().copied();
    let last = times.last().copied();
    let mut radio = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| {
            let at = row.timeline_at();
            !(more_before && first.is_some_and(|first| at < first))
                && !(more_after && last.is_some_and(|last| at > last))
        })
        .peekable();
    let mut slots = Vec::with_capacity(times.len() + rows.len());
    for (index, at) in times.iter().enumerate() {
        while let Some((radio_index, _)) = radio.next_if(|(_, row)| row.timeline_at() < *at) {
            slots.push(Slot::Radio(radio_index));
        }
        slots.push(Slot::Native(index));
    }
    slots.extend(radio.map(|(index, _)| Slot::Radio(index)));
    slots
}

/// MDK's rows on either side of a radio row in a window: what a command about the radio row is about in MDK's terms.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Neighbors {
    pub before: Option<String>,
    pub after: Option<String>,
}

/// Each radio row's [`Neighbors`] in `slots`, by its id. `ids` are MDK's ids by index.
pub fn neighbors(slots: &[Slot], ids: &[&str], rows: &[RadioRow]) -> HashMap<String, Neighbors> {
    let mut found = HashMap::new();
    let mut before = None;
    let mut waiting = Vec::new();
    for slot in slots {
        match *slot {
            Slot::Native(index) => {
                let id = ids[index].to_owned();
                for radio in waiting.drain(..) {
                    found.insert(
                        radio,
                        Neighbors {
                            before: before.clone(),
                            after: Some(id.clone()),
                        },
                    );
                }
                before = Some(id);
            }
            Slot::Radio(index) => waiting.push(rows[index].id.clone()),
        }
    }
    for radio in waiting {
        found.insert(
            radio,
            Neighbors {
                before: before.clone(),
                after: None,
            },
        );
    }
    found
}

/// What the radio changes in a row of the chat list.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RowRadio {
    /// A radio row newer than MDK's last message, shown as the preview in its place.
    pub last: Option<RadioRow>,
    /// The radio fields of the message the preview shows.
    pub mark: Option<MessageRadio>,
    /// Radio rows the user hasn't seen, on top of MDK's count.
    pub unread: u32,
    /// The oldest of them.
    pub first_unread: Option<String>,
}

impl RowRadio {
    /// For a chat whose last message in MDK is `last_message` (its id and `timeline_at`), and whose read state passed
    /// `last_read_timeline_at`.
    pub fn new(
        overlay: &ChatOverlay,
        last_message: Option<(&str, u64)>,
        last_read_timeline_at: Option<u64>,
    ) -> Self {
        let last = overlay
            .rows
            .last()
            .filter(|row| last_message.is_none_or(|(_, at)| row.timeline_at() >= at))
            .cloned();
        let mark = match &last {
            Some(row) => overlay.mark(&row.id),
            None => last_message.and_then(|(id, _)| overlay.mark(id)),
        };
        let unread: Vec<&RadioRow> = overlay.unread(last_read_timeline_at).collect();
        Self {
            last,
            mark,
            unread: u32::try_from(unread.len()).unwrap_or(u32::MAX),
            first_unread: unread.first().map(|row| row.id.clone()),
        }
    }

    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }
}

/// What the account's radio overlay shares, whichever radio path is open: the store and the changes.
pub struct RadioShared {
    store: Mutex<Option<Arc<RadioStore>>>,
    updates: broadcast::Sender<RadioUpdate>,
    /// Each radio row's neighbors in the last window that showed it, with its chat.
    neighbors: Mutex<HashMap<String, (String, Neighbors)>>,
}

impl Default for RadioShared {
    fn default() -> Self {
        Self {
            store: Mutex::default(),
            updates: super::path::update_channel(),
            neighbors: Mutex::default(),
        }
    }
}

impl RadioShared {
    /// The store, once opened.
    pub fn store(&self) -> Option<Arc<RadioStore>> {
        lock(&self.store).clone()
    }

    /// The store, opened with `open` if it isn't yet. One store per account, so nothing one writes is lost to another.
    pub fn store_or_open<E>(
        &self,
        open: impl FnOnce() -> Result<RadioStore, E>,
    ) -> Result<Arc<RadioStore>, E> {
        let mut store = lock(&self.store);
        if let Some(store) = store.as_ref() {
            return Ok(Arc::clone(store));
        }
        let opened = Arc::new(open()?);
        *store = Some(Arc::clone(&opened));
        Ok(opened)
    }

    pub fn updates(&self) -> &broadcast::Sender<RadioUpdate> {
        &self.updates
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The radio messages of one account, as the timeline and the chat list lay them over MDK's rows.
#[derive(Clone)]
pub struct RadioOverlay {
    shared: Arc<RadioShared>,
    known: KnownMessage,
}

impl RadioOverlay {
    pub fn new(shared: Arc<RadioShared>, known: KnownMessage) -> Self {
        Self { shared, known }
    }

    /// Over `store`, the one a radio path keeps, with `known` telling whether MDK has a message.
    pub fn over(store: Arc<RadioStore>, known: KnownMessage) -> Self {
        let shared = RadioShared::default();
        *lock(&shared.store) = Some(store);
        Self::new(Arc::new(shared), known)
    }

    /// What the radio adds to the chat `chat_id` now. A row whose relay copy MDK has now is dropped from the store's
    /// text here, and shown as MDK's row from then on.
    pub fn chat(&self, chat_id: &str) -> ChatOverlay {
        let Some(store) = self.shared.store() else {
            return ChatOverlay::default();
        };
        self.overlay(&store, store.messages_in(chat_id))
    }

    /// The same for every chat with a message that travelled by radio, by the chat's id.
    pub fn chats(&self) -> BTreeMap<String, ChatOverlay> {
        let Some(store) = self.shared.store() else {
            return BTreeMap::new();
        };
        let mut chats: BTreeMap<String, Vec<RadioMessage>> = BTreeMap::new();
        for message in store.messages() {
            chats
                .entry(message.chat_id.clone())
                .or_default()
                .push(message);
        }
        chats
            .into_iter()
            .map(|(chat, messages)| (chat, self.overlay(&store, messages)))
            .collect()
    }

    fn overlay(&self, store: &RadioStore, mut messages: Vec<RadioMessage>) -> ChatOverlay {
        for message in &mut messages {
            if message.holds_text() && (self.known)(&message.chat_id, &message.id) {
                // The relay copy came: MDK's row replaces this one.
                if let Err(error) = store.drop_text(&message.id) {
                    log::warn!("could not drop a radio message's text: {error}");
                }
                message.text = None;
            }
        }
        ChatOverlay::from_messages(&messages)
    }

    /// Follows the radio's changes, whichever path sends them.
    pub fn updates(&self) -> broadcast::Receiver<RadioUpdate> {
        self.shared.updates.subscribe()
    }

    /// The user saw the radio row `id` of the chat `chat_id`: it and every received radio row before it are read. Returns
    /// false when it isn't a radio row this device received.
    pub fn mark_read(&self, chat_id: &str, id: &str) -> bool {
        let Some(store) = self.shared.store() else {
            return false;
        };
        match store.mark_read(chat_id, id) {
            Ok(false) => false,
            Ok(true) => {
                let _ = self.shared.updates.send(RadioUpdate::Message {
                    chat_id: chat_id.to_owned(),
                    message_id: id.to_owned(),
                });
                true
            }
            Err(error) => {
                log::warn!("could not keep that a radio message was read: {error}");
                true
            }
        }
    }

    /// A window of the chat `chat_id` shows its radio rows with these MDK rows around them.
    pub fn shown(&self, chat_id: &str, shown: HashMap<String, Neighbors>) {
        let mut neighbors = lock(&self.shared.neighbors);
        neighbors.retain(|id, (chat, _)| chat != chat_id || shown.contains_key(id));
        neighbors.extend(
            shown
                .into_iter()
                .map(|(id, around)| (id, (chat_id.to_owned(), around))),
        );
    }

    /// MDK's rows around the radio row `id`, when a window showed it.
    pub fn neighbors(&self, id: &str) -> Option<Neighbors> {
        lock(&self.shared.neighbors)
            .get(id)
            .map(|(_, around)| around.clone())
    }

    /// The message a window command about `id` names in MDK's terms: a radio row's neighbor, the one before it first.
    pub fn native_id(&self, id: String) -> String {
        self.neighbors(&id)
            .and_then(|around| around.before.or(around.after))
            .unwrap_or(id)
    }
}

/// An item of a window laid over with radio rows: MDK's next state, or a change of what lies over it (the radio's rows,
/// or what the account does not see, `conversation/withheld.rs`).
pub enum Fed<T> {
    Native(T),
    Over,
}

/// A window of MDK's, and the radio's changes of the chat `chat` (or of every chat).
pub struct RadioFed<S> {
    native: S,
    radio: Option<broadcast::Receiver<RadioUpdate>>,
    chat: Option<String>,
}

impl<S> RadioFed<S> {
    /// `radio` is none without an overlay; `chat` none for every chat.
    pub fn new(
        native: S,
        radio: Option<broadcast::Receiver<RadioUpdate>>,
        chat: Option<String>,
    ) -> Self {
        Self {
            native,
            radio,
            chat,
        }
    }
}

impl<S: SubscriptionSource> SubscriptionSource for RadioFed<S>
where
    S::Item: Send,
{
    type Item = Fed<S::Item>;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Self::Item> {
        loop {
            let Some(radio) = self.radio.as_mut() else {
                return fed(self.native.recv().await);
            };
            let update = tokio::select! {
                biased;
                received = self.native.recv() => return fed(received),
                update = radio.recv() => update,
            };
            match update {
                Ok(RadioUpdate::Message { chat_id, .. })
                    if self.chat.as_ref().is_none_or(|chat| *chat == chat_id) =>
                {
                    return Received::Item(Fed::Over);
                }
                Ok(_) => {}
                // Some were missed: one of them may have been for this window.
                Err(RecvError::Lagged(_)) => return Received::Item(Fed::Over),
                Err(RecvError::Closed) => self.radio = None,
            }
        }
    }

    fn revision(item: &Self::Item) -> Option<Revision> {
        match item {
            Fed::Native(item) => S::revision(item),
            // MDK's state is the one before: the front end gets it again, with the radio's change.
            Fed::Over => None,
        }
    }
}

/// What MDK's source gave, as a fed source gives it.
pub(crate) fn fed<T>(received: Received<T>) -> Received<Fed<T>> {
    match received {
        Received::Item(item) => Received::Item(Fed::Native(item)),
        Received::Failed(error) => Received::Failed(error),
        Received::Ended(error) => Received::Ended(error),
    }
}

/// Turns what a [`RadioFed`] gives into MDK's state with what lies over it: a change of that takes MDK's last state again.
pub struct Replay<T> {
    last: T,
}

impl<T: Clone> Replay<T> {
    /// From the state the window was opened with.
    pub fn new(first: T) -> Self {
        Self { last: first }
    }

    pub fn take(&mut self, item: Fed<T>) -> T {
        match item {
            Fed::Native(state) => {
                self.last = state.clone();
                state
            }
            Fed::Over => self.last.clone(),
        }
    }
}

#[cfg(test)]
#[path = "overlay_tests.rs"]
mod tests;
