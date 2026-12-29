// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app.rs (the relays' watcher, which fed the reach)
// and core/src/app/radio.rs (what the radio caused, told to the interface). Brian allowed taking the radio code from main
// (2026-12-03). White Noise has no radio.
//! The radio path of the active account: opened on first use, over MDK, and ended with the account's scope. What it
//! tells goes to the front end through a subscription of the scope (`openRadioChanges`). See docs/radio.md.

use std::ops::RangeInclusive;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use cgka_traits::MARMOT_APP_EVENT_KIND_CHAT;
use marmot_app::{
    AppMessageQuery, MarmotAppRuntime, RelayLiveness, RelayLivenessStatus,
    RuntimeRelayLivenessSubscription,
};
use tokio::sync::broadcast::{self, error::RecvError};
use tokio::time::Instant;

use super::{
    KnownMessage, MdkChatState, RadioPath, RadioPorts, RadioRecords, RadioStore, RadioUpdate,
    StoreError, follow, follow_relays,
    overlay::{RadioOverlay, RadioShared},
};
use crate::error::CommandError;
use crate::notify::radio::{Receiver, radio_update};
use crate::ports::CoreEvent;
use crate::radio::notice::RadioContactInRange;
use crate::runtime::OpenRuntime;
use crate::scope::AccountScope;
use crate::subscriptions::{Received, SubscriptionSource};

/// The account scope's radio path, once something asked for it.
#[derive(Default)]
pub struct RadioSlot {
    /// Emptied when the path stops following MDK's runtime, so that nothing of a stopped runtime is held.
    path: Arc<Mutex<Option<Arc<RadioPath>>>>,
    /// One opening at a time.
    opening: tokio::sync::Mutex<()>,
    /// The store and the changes, which outlive a path: the timeline and the chat list follow them (#1030).
    shared: Arc<RadioShared>,
}

impl RadioSlot {
    /// The path, while it follows the runtime it was opened with.
    pub fn current(&self) -> Option<Arc<RadioPath>> {
        self.path
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
            .filter(|path| path.following())
    }

    /// Tells the account's timeline and chat list a change, as a path does.
    #[cfg(any(test, feature = "test-support"))]
    pub fn tell(&self, update: RadioUpdate) {
        let _ = self.shared.updates().send(update);
    }

    /// Whether it holds a path at all, following or not.
    #[cfg(any(test, feature = "test-support"))]
    pub fn holds(&self) -> bool {
        self.path
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .is_some()
    }
}

/// Where this device's radios are plugged in, for pairing: the computer's USB serial ports, the radios a phone or a Mac
/// finds over Bluetooth (`plugins::radio`), and mock ports in tests. The app manages one.
#[derive(Clone, Default)]
pub struct RadioPortsState(pub Option<Arc<dyn RadioPorts>>);

impl RadioPortsState {
    /// Windows' and Linux's own: the USB serial ports. A phone's Bluetooth, and a Mac's USB ports with its Bluetooth, come
    /// with the app's plugins (`plugins::radio::launch`).
    #[cfg(not(any(target_os = "android", target_os = "ios", target_os = "macos")))]
    pub fn system() -> Self {
        Self(Some(Arc::new(super::SerialPorts)))
    }
}

/// The radio path of the account of `scope`, opened on first use, and again after MDK's runtime it followed stopped (as
/// when a phone suspends the app): its records follow MDK's events, and its reach the relays' liveness. A new path pairs
/// on `ports`, and opens the radio paired there. All of it ends with the scope.
pub async fn path(
    scope: &AccountScope,
    open: &OpenRuntime,
    ports: &RadioPortsState,
) -> Result<Arc<RadioPath>, CommandError> {
    let slot = scope.radio();
    let _one_at_a_time = slot.opening.lock().await;
    if let Some(path) = slot.current() {
        return Ok(path);
    }
    let path = open_path(scope, open, &slot.path).await?;
    let previous = slot
        .path
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .replace(Arc::clone(&path));
    // Its radio goes with it, and its link with the port: the new path opens the paired radio again.
    if let Some(previous) = previous {
        previous.close();
    }
    if let Some(ports) = &ports.0 {
        path.use_ports(Arc::clone(ports));
    }
    Ok(path)
}

/// Opens the account's radio path when the account has a radio paired on this device's ports, so that the paired radio is
/// opened again as the account becomes active, before anything asks for the path. Nothing on a device without ports, nor
/// for an account that never paired a radio.
pub async fn open_if_paired(scope: &AccountScope, open: &OpenRuntime, ports: &RadioPortsState) {
    if ports.0.is_none() {
        return;
    }
    let account = scope.account().account_id_hex.to_ascii_lowercase();
    if !RadioStore::exists_for_account(&open.home, &account) {
        return;
    }
    let shared = &scope.radio().shared;
    let paired = shared
        .store_or_open(|| RadioStore::open_for_account(&open.home, &account))
        .is_ok_and(|store| store.pairing().is_some());
    if !paired {
        return;
    }
    if let Err(error) = path(scope, open, ports).await {
        log::warn!(
            "could not open the radio path for the paired radio: {}",
            error.code()
        );
    }
}

async fn open_path(
    scope: &AccountScope,
    open: &OpenRuntime,
    held: &Arc<Mutex<Option<Arc<RadioPath>>>>,
) -> Result<Arc<RadioPath>, CommandError> {
    let account = scope.account().account_id_hex.to_ascii_lowercase();
    let shared = &scope.radio().shared;
    let store = shared
        .store_or_open(|| RadioStore::open_for_account(&open.home, &account))
        .map_err(|error| match error {
            StoreError::NoSecret => CommandError::Runtime {
                details: "the account can't sign, and has no radio".to_owned(),
            },
            StoreError::Account(error) => CommandError::Runtime {
                details: error.to_string(),
            },
        })?;
    let liveness = open
        .runtime
        .subscribe_relay_liveness(&account)
        .await
        .map_err(CommandError::from)?;
    let state = MdkChatState::new(open.runtime.clone(), &account);
    let records = Arc::new(RadioRecords::new(Arc::new(state), store));
    let path = RadioPath::with_updates(
        Arc::clone(&records),
        known(open.runtime.clone(), &account),
        shared.updates().clone(),
    );
    // A relay that comes back while the network stayed up wakes what waited and catches up, as the network's return does.
    let around = scope.around().clone();
    let connectivity = around.connectivity.clone();
    path.on_relays_back(Arc::new(move || connectivity.relays_returned()));
    // A contact that comes within radio range while the internet is down, for those who asked (#1046).
    let (owner, events) = (account.clone(), Arc::clone(&around.events));
    path.on_contact_in_range(Arc::new(move |arrival| {
        events.tell(CoreEvent::RadioContactInRange(RadioContactInRange::new(
            &owner, arrival,
        )));
    }));
    // A text that came over the radio is notified as a message, once; its relay copy is not (#1047).
    let receiver = Receiver {
        account_ref: scope.account().account_ref.clone(),
        account_id_hex: account.clone(),
    };
    let (names, notices) = (open.runtime.clone(), Arc::clone(&around.notices));
    path.on_text_received(Arc::new(move |received| {
        let sender_name = names.display_name_for_account_id(&received.sender);
        // Marked "by radio", as a message of the direct chat.
        notices.radio_text(radio_update(&receiver, received, sender_name));
    }));
    path.relays_changed(&links(&liveness.snapshot), Instant::now());
    // While the radio carries the messages, an iPhone keeps the runtime and this path open in the background (#1069).
    path.on_carrying(around.carriers.hook());
    let liveness = Arc::new(liveness);
    scope.own(tokio::spawn(follow(
        Arc::downgrade(&records),
        open.runtime.subscribe_events(),
    )));
    let following = Arc::downgrade(&path);
    let held = Arc::clone(held);
    scope.own(tokio::spawn(async move {
        follow_relays(following.clone(), move || next_links(Arc::clone(&liveness))).await;
        // MDK's runtime stopped, or the path went: the slot lets go of it.
        let mut held = held.lock().unwrap_or_else(PoisonError::into_inner);
        if held
            .as_ref()
            .is_some_and(|path| Arc::as_ptr(path) == following.as_ptr())
        {
            held.take();
        }
    }));
    Ok(path)
}

/// The radio messages of the account of `scope`, to lay over MDK's rows. Its store is opened here only when it has a file:
/// an account that never used a radio has nothing to lay over, and gets its store when a radio path opens. An account
/// that can't sign has none.
pub fn overlay(scope: &AccountScope, open: &OpenRuntime) -> RadioOverlay {
    let account = scope.account().account_id_hex.to_ascii_lowercase();
    let shared = Arc::clone(&scope.radio().shared);
    if shared.store().is_none() && RadioStore::exists_for_account(&open.home, &account) {
        let opened = shared.store_or_open(|| RadioStore::open_for_account(&open.home, &account));
        if let Err(error) = opened {
            log::warn!("could not open the radio store: {error}");
        }
    }
    RadioOverlay::new(shared, known(open.runtime.clone(), &account))
}

/// MDK has taken `text` in the chat `group_id_hex` as `message_id_hex`, at a time within `sent_between` (seconds since the
/// Unix epoch): the account's radio path, if it is open, sends it by radio when the rules say so. The send isn't held up:
/// a `message` change tells what came of it.
pub fn after_submit(
    scope: &AccountScope,
    group_id_hex: &str,
    message_id_hex: &str,
    text: String,
    sent_between: RangeInclusive<u64>,
) {
    // Without a path there is no radio either.
    let Some(path) = scope.radio().current() else {
        return;
    };
    let chat = group_id_hex.to_ascii_lowercase();
    let message = message_id_hex.to_ascii_lowercase();
    tokio::spawn(async move {
        let went = path
            .after_submit(&chat, &message, &text, sent_between)
            .await;
        log::debug!("a message went: {went:?}");
    });
}

/// Seconds since the Unix epoch, as MDK stamps a message.
pub fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// What the path tells, as a subscription's source.
pub struct RadioChanges(pub broadcast::Receiver<RadioUpdate>);

impl SubscriptionSource for RadioChanges {
    type Item = RadioUpdate;
    const IN_FLIGHT: usize = 16;

    async fn recv(&mut self) -> Received<Self::Item> {
        match self.0.recv().await {
            Ok(update) => Received::Item(update),
            // Some were missed: the radio's state is read again, which is all the front end can do.
            Err(RecvError::Lagged(_)) => Received::Item(RadioUpdate::Radio),
            Err(RecvError::Closed) => Received::Ended(None),
        }
    }
}

/// The next report of the relays' liveness, as the path takes it. None once the reports end.
async fn next_links(
    liveness: Arc<RuntimeRelayLivenessSubscription>,
) -> Option<Vec<(String, bool)>> {
    match liveness.recv().await {
        Ok(Some(rows)) => Some(links(&rows)),
        Ok(None) => None,
        Err(error) => {
            log::warn!("the relays' liveness ended: {error}");
            None
        }
    }
}

/// Each relay by its address, and whether it is connected.
fn links(rows: &[RelayLiveness]) -> Vec<(String, bool)> {
    rows.iter()
        .map(|row| {
            (
                row.url.clone(),
                row.status == RelayLivenessStatus::Connected,
            )
        })
        .collect()
}

/// Whether MDK has a chat message with the id in the chat.
fn known(runtime: MarmotAppRuntime, account: &str) -> KnownMessage {
    let account = account.to_owned();
    Arc::new(move |chat_id, message_id| {
        let query = AppMessageQuery {
            group_id_hex: Some(chat_id.to_owned()),
            kinds: Some(vec![MARMOT_APP_EVENT_KIND_CHAT]),
            limit: None,
        };
        runtime
            .messages_with_query(&account, query)
            .is_ok_and(|messages| {
                messages
                    .iter()
                    .any(|message| message.message_id_hex.eq_ignore_ascii_case(message_id))
            })
    })
}
