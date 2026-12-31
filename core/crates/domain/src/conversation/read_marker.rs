// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationReadMarker.swift
//! How far the reader got in a chat: the newest message seen, marked once for each burst of scrolling. Marking a message
//! marks all before it, so only the newest one counts, and what was marked never moves back. The page says which messages
//! are on the screen while it is in front; the chat's open window says where each is in MDK's order and what MDK saved as
//! read. Without a window, nothing is marked.

use std::{
    collections::HashMap,
    future::Future,
    sync::{Mutex, PoisonError},
    time::Duration,
};

use std::sync::Arc;

use super::{
    MessageContent,
    timeline::TimelineMessageRecord,
    window::{ConversationOpenReadState, ConversationWindowUpdate},
};

/// How long the marks of one burst of scrolling are gathered.
pub const COALESCING: Duration = Duration::from_millis(100);
/// A message just sent has no row to mark for a moment, and nothing else would try again.
pub const MAX_FAILED_ATTEMPTS: u32 = 5;

/// A row's place in MDK's order: its rank (an own message that was not delivered has none yet and is at the end), its
/// epoch or time, what MDK recorded of the group first in its epoch, its time, and its id.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct OrderKey(u8, u64, u8, u64, String);

impl OrderKey {
    pub fn of(row: &TimelineMessageRecord) -> Self {
        let epoch = row.source_epoch.as_ref().map(|epoch| epoch.0);
        let rank = match (epoch, &row.source_message_id_hex) {
            (Some(_), _) => 1,
            (None, None) => 2,
            (None, Some(_)) => 0,
        };
        let recorded = row.content == MessageContent::System
            && row.source_message_id_hex.is_none()
            && epoch.is_some();
        let phase = u8::from(!recorded);
        let at = if recorded { 0 } else { row.timeline_at };
        Self(
            rank,
            epoch.unwrap_or(row.timeline_at),
            phase,
            at,
            row.message_id_hex.clone(),
        )
    }

    /// As text that sorts as the keys do: each number at its full width.
    pub fn text(&self) -> String {
        format!("{}{:020}{}{:020}{}", self.0, self.1, self.2, self.3, self.4)
    }

    fn undelivered(&self) -> bool {
        self.0 == 2
    }
}

/// Chat messages, polls, thread messages, and what the group system says; not what is deleted, nor an own message that was
/// not delivered.
pub fn can_be_marked(row: &TimelineMessageRecord, key: &OrderKey) -> bool {
    !row.deleted
        && !key.undelivered()
        && matches!(
            row.content,
            MessageContent::Text
                | MessageContent::Location { .. }
                | MessageContent::Contact { .. }
                | MessageContent::RemoteGif { .. }
                | MessageContent::Poll
                | MessageContent::System
        )
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Mark {
    id: String,
    key: OrderKey,
}

fn later(a: Option<Mark>, b: Option<Mark>) -> Option<Mark> {
    match (a, b) {
        (Some(a), Some(b)) => Some(if b.key > a.key { b } else { a }),
        (a, b) => a.or(b),
    }
}

/// What MDK saved as read while it is not among the loaded rows: nothing says where it is.
struct Unplaced {
    unread_count: u32,
    first_unread: Option<String>,
    has_more_after: bool,
}

/// How a mark went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Marked {
    Done,
    /// The runtime does not run: it waits for it, without asking again and again.
    Unavailable,
    Failed,
}

/// One chat's marker.
#[derive(Default)]
pub struct ChatMarker {
    /// The loaded rows' places, and whether each can be marked.
    keys: HashMap<String, (OrderKey, bool)>,
    seen: Vec<String>,
    pending: Option<Mark>,
    flushed: Option<Mark>,
    in_flight: Option<Mark>,
    unplaced: Option<Unplaced>,
    attempts: u32,
    /// The chat's open windows. Another one may open before the one it replaces is closed.
    windows: u32,
}

impl ChatMarker {
    /// Epochs settle late: the place now, when the message is loaded.
    fn refreshed(&self, mark: Option<&Mark>) -> Option<Mark> {
        let mark = mark?;
        Some(match self.keys.get(&mark.id) {
            Some((key, _)) if !key.undelivered() => Mark {
                id: mark.id.clone(),
                key: key.clone(),
            },
            _ => mark.clone(),
        })
    }

    /// What the chat's window shows now, and what MDK says is read, also by another device. That only moves the floor up.
    pub fn update(
        &mut self,
        rows: impl IntoIterator<Item = (OrderKey, bool)>,
        read: &ConversationOpenReadState,
        has_more_after: bool,
    ) {
        self.keys = rows
            .into_iter()
            .map(|(key, markable)| (key.4.clone(), (key, markable)))
            .collect();
        if let Some(id) = &read.last_read_message_id_hex {
            match self.keys.get(id) {
                Some((key, _)) if !key.undelivered() => {
                    let floor = Some(Mark {
                        id: id.clone(),
                        key: key.clone(),
                    });
                    self.flushed = later(self.refreshed(self.flushed.as_ref()), floor);
                    self.unplaced = None;
                }
                _ if self.flushed.as_ref().is_some_and(|mark| &mark.id == id) => {
                    self.unplaced = None;
                }
                _ => {
                    self.unplaced = Some(Unplaced {
                        unread_count: read.unread_count,
                        first_unread: read.first_unread_message_id_hex.clone(),
                        has_more_after,
                    });
                }
            }
        }
        self.advance();
    }

    /// A window of the chat opens.
    pub fn opened(&mut self) {
        self.windows += 1;
    }

    /// A window of the chat is closed. Without one, the places are no longer known, nor what was on the screen; what was
    /// to be marked still is.
    pub fn closed(&mut self) {
        self.windows = self.windows.saturating_sub(1);
        if self.windows == 0 {
            self.keys.clear();
            self.seen.clear();
        }
    }

    /// The messages on the screen. True when a mark is to be made.
    pub fn seen(&mut self, ids: Vec<String>) -> bool {
        if self.windows == 0 {
            return false;
        }
        self.seen = ids;
        self.advance()
    }

    /// Whether a message is surely after what MDK has saved. When nothing says so, nothing is marked.
    fn after_unplaced(&self, key: &OrderKey) -> bool {
        let Some(unplaced) = &self.unplaced else {
            return true;
        };
        let first = unplaced
            .first_unread
            .as_ref()
            .and_then(|id| self.keys.get(id));
        if let Some((first, _)) = first.filter(|(first, _)| !first.undelivered()) {
            return key >= first;
        }
        // All that is loaded at the end is after the first unread message.
        !unplaced.has_more_after && unplaced.unread_count > 0 && unplaced.first_unread.is_some()
    }

    fn is_new(&self, mark: &Mark) -> bool {
        self.after_unplaced(&mark.key)
            && [self.flushed.as_ref(), self.in_flight.as_ref()]
                .into_iter()
                .filter_map(|floor| self.refreshed(floor))
                .all(|floor| mark.key > floor.key)
    }

    fn advance(&mut self) -> bool {
        if self.windows == 0 {
            return false;
        }
        let candidate = self
            .seen
            .iter()
            .filter_map(|id| match self.keys.get(id) {
                Some((key, true)) => Some(Mark {
                    id: id.clone(),
                    key: key.clone(),
                }),
                _ => None,
            })
            .max_by(|a, b| a.key.cmp(&b.key));
        let Some(candidate) = candidate.filter(|candidate| self.is_new(candidate)) else {
            return self.pending.is_some();
        };
        if let Some(before) = self.refreshed(self.pending.as_ref())
            && candidate.key <= before.key
        {
            return true;
        }
        self.pending = Some(candidate);
        self.attempts = 0;
        true
    }

    /// The message to mark now, if one is still new; it is in flight until `done`.
    pub fn take(&mut self) -> Option<String> {
        if self.in_flight.is_some() {
            return None;
        }
        let pending = self.pending.take();
        let mark = self.refreshed(pending.as_ref())?;
        if !self.is_new(&mark) {
            return None;
        }
        let id = mark.id.clone();
        self.in_flight = Some(mark);
        Some(id)
    }

    /// How the mark in flight went. True when another is to be made.
    pub fn done(&mut self, marked: Marked) -> bool {
        let Some(mark) = self.in_flight.take() else {
            return self.pending.is_some();
        };
        match marked {
            Marked::Done => {
                let refreshed = self.refreshed(Some(&mark));
                self.flushed = later(self.refreshed(self.flushed.as_ref()), refreshed);
                self.attempts = 0;
            }
            Marked::Unavailable => self.pending = later(Some(mark), self.pending.take()),
            Marked::Failed => {
                self.attempts += 1;
                // A newer one is tried next anyway.
                if self.attempts < MAX_FAILED_ATTEMPTS {
                    self.pending = later(Some(mark), self.pending.take());
                } else {
                    self.attempts = 0;
                }
            }
        }
        self.pending.is_some()
    }
}

/// An account's markers, by chat (its id in lowercase hex), and whether each is being marked.
#[derive(Default)]
pub struct ReadMarks(Mutex<HashMap<String, (ChatMarker, bool)>>);

impl ReadMarks {
    /// Works on a chat's marker. `marking` says whether a mark is being made for it.
    pub fn with<T>(&self, chat: &str, work: impl FnOnce(&mut ChatMarker, &mut bool) -> T) -> T {
        let mut chats = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let (marker, marking) = chats.entry(chat.to_ascii_lowercase()).or_default();
        work(marker, marking)
    }
}

/// What one window of a chat shows, for the chat's marker: the places of its rows, kept from update to update, as an
/// update has only the rows that changed. The marker knows the window is closed when this is dropped.
pub struct WindowPlaces {
    marks: Arc<ReadMarks>,
    chat: String,
    places: HashMap<String, (OrderKey, bool)>,
}

impl WindowPlaces {
    pub fn open(marks: Arc<ReadMarks>, chat: String) -> Self {
        marks.with(&chat, |marker, _| marker.opened());
        Self {
            marks,
            chat,
            places: HashMap::new(),
        }
    }

    pub fn shown(&mut self, update: &ConversationWindowUpdate) {
        for id in &update.removed {
            self.places.remove(id);
        }
        for message in &update.upserts {
            let key = OrderKey::of(&message.timeline);
            let markable = can_be_marked(&message.timeline, &key);
            self.places
                .insert(message.timeline.message_id_hex.clone(), (key, markable));
        }
        let rows = update
            .order
            .iter()
            .filter_map(|id| self.places.get(id).cloned());
        self.marks.with(&self.chat, |marker, _| {
            marker.update(rows, &update.read_state, update.has_more_after);
        });
    }
}

impl Drop for WindowPlaces {
    fn drop(&mut self) {
        self.marks.with(&self.chat, |marker, _| marker.closed());
    }
}

/// Makes a chat's marks until none is left to make, each after the burst of scrolling that asked for it. `running` waits
/// until the runtime runs. The one who starts it sets the chat's `marking`; it is unset here when it ends.
pub async fn marking<Mark, Marking, Running, Runs>(
    marks: &ReadMarks,
    chat: &str,
    mut mark: Mark,
    mut running: Running,
) where
    Mark: FnMut(String) -> Marking,
    Marking: Future<Output = Marked>,
    Running: FnMut() -> Runs,
    Runs: Future<Output = ()>,
{
    loop {
        tokio::time::sleep(COALESCING).await;
        let id = marks.with(chat, |marker, marking| {
            let id = marker.take();
            *marking = id.is_some();
            id
        });
        let Some(id) = id else { return };
        let marked = mark(id).await;
        let again = marks.with(chat, |marker, marking| {
            *marking = marker.done(marked);
            *marking
        });
        if !again {
            return;
        }
        if marked == Marked::Unavailable {
            running().await;
        }
    }
}

#[cfg(test)]
#[path = "read_marker_tests.rs"]
mod tests;
