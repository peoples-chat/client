// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app/radio.rs (attach_radio, radio_ready, radio_send,
// await_confirmation, retry_by_radio, radio_timed_out, radio_confirmed, receive_by_radio, watch_radio, airtime_left),
// core/src/app.rs (send_message's route, refresh_reach) and core/src/app/waiting.rs (the route of a send). Brian allowed
// taking the radio code from main (2026-12-03). White Noise has no radio.
//! The radio path of one account (docs/radio.md, "Reach, path and confirmation"): which way each direct chat can be
//! reached, the radio that sends, and what happens to a message after MDK has taken it.
//!
//! - **Sending.** MDK takes every message first, and publishes it once a relay can be reached: that copy is the
//!   permanent record. After it has taken a plain text in a direct chat, [`RadioPath::after_submit`] chooses the way by
//!   [`route`]: the internet while a relay is reachable, else radio, else the message waits for a relay. By radio, a
//!   packet carries the same text and time, so the other device rebuilds the same id. What a packet can't carry (a text
//!   with mentions, a reply, more than 96 bytes) waits for the internet.
//! - **Airtime.** Each packet's time on air is logged; the app sends nothing that would take the last hour's over
//!   [`HOURLY_AIRTIME`].
//! - **Confirmation.** When the other radio confirms a message, it is `confirmed`. Without a confirmation in time it goes
//!   once more, while the chat is still reachable by radio, no relay is, and the airtime allows; without one after that
//!   either, it is `timedOut`. A confirmation that comes later still counts. Its relay copy goes as for any message.
//! - **Receiving.** A packet goes through the [`RadioInbox`]; what passes is kept in the radio store until its relay
//!   copy comes (the timeline shows it, #1030).

use std::collections::{HashMap, VecDeque};
use std::ops::RangeInclusive;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::broadcast::{self, error::RecvError};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::airtime::{HOURLY_AIRTIME, packet_airtime};
use super::format;
use super::inbox::{ReceiveError, ReceivedText, Refusal, receive_text_message};
use super::reach::{RadioIssue, Reach, Reachability, Route, radio_reach, route};
use super::store::{Arrival, RadioMessage, RadioStore, Transmission, TransmissionReason};
use super::{
    Mesh, Radio, RadioError, RadioEvent, RadioInbox, RadioInfo, RadioRecords, RecordedRadio,
};

#[path = "pairing.rs"]
mod pairing;
pub use self::pairing::{
    Connection, HEARD_RECENTLY_MS, HeardContact, OUT_OF_RANGE_AFTER_MS, RadioPairingProblem,
    RadioStatus, StatusRadio, came_within_range,
};
#[path = "apply.rs"]
mod apply;
pub use self::apply::{ApplyOutcome, ApplyProblem};
#[path = "channels.rs"]
mod channels;
pub use self::channels::RadioChannelProblem;

/// What the app adds to the radio's own estimate of how long a confirmation may take: the confirmation still has to come
/// over the link from the radio. Provisional, until the lab run measures it.
pub const CONFIRM_MARGIN: Duration = Duration::from_secs(1);
/// How many times a radio message goes again when no confirmation comes: once, as each try costs shared airtime.
pub const RADIO_RETRIES: u32 = 1;
/// How many confirmations are kept for messages not kept yet: the radio can confirm before `send_text` returns.
const EARLY_CONFIRMATIONS: usize = 16;
/// How many updates a listener may fall behind before it misses some.
const UPDATE_BUFFER: usize = 64;

/// How a chat can be reached now, and why not by radio.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChatReach {
    pub reach: Reach,
    /// When the chat is `unreachable`: why radio can't carry its messages. None for a chat that isn't direct.
    pub radio_issue: Option<RadioIssue>,
}

/// The way a message went after MDK took it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SendPath {
    /// A relay is reachable: MDK publishes it.
    Internet,
    /// The radio sent it too; MDK publishes it once a relay is back.
    Radio,
    /// No path, or one radio can't take: MDK keeps it until a relay is back.
    Waits,
}

/// Something the screens show changed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RadioUpdate {
    /// The radio, its link or the hour's airtime.
    Radio,
    /// The reach of a chat the front end asked about.
    Reach { chat_id: String, reach: ChatReach },
    /// A message that travelled by radio: sent, confirmed, timed out or received.
    Message { chat_id: String, message_id: String },
    /// A message on a radio's channel was kept, received or sent (#509): `radio` is the radio's public key, `channel`
    /// the channel's index on it.
    Channel { radio: String, channel: u8 },
}

/// A channel for a path's [`RadioUpdate`]s.
pub fn update_channel() -> broadcast::Sender<RadioUpdate> {
    broadcast::channel(UPDATE_BUFFER).0
}

/// The radio the path sends with, and the task that follows its events.
struct Link {
    radio: Arc<dyn Radio>,
    info: RadioInfo,
    connected: bool,
    /// What the link checks last read of its battery, until the link is replaced.
    battery: Option<Battery>,
    /// The radio's channels, once read (#509), until the link is replaced.
    channels: Option<Vec<super::RadioChannel>>,
    watcher: JoinHandle<()>,
}

/// A radio's battery, as a link check read it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Battery {
    pub millivolts: u16,
    pub percent: u8,
}

impl Drop for Link {
    fn drop(&mut self) {
        self.watcher.abort();
    }
}

/// What tests and the lab run may set in place of the defaults.
#[derive(Default)]
struct Tuning {
    hourly_airtime: Option<Duration>,
    confirm_wait: Option<Duration>,
}

/// A radio message whose confirmation is awaited.
struct Awaited {
    id: String,
    chat_id: String,
    /// How long until its confirmation is due.
    wait: Duration,
    /// What a retry needs. None after a restart: retries don't outlive the app.
    retry: Option<Retry>,
}

struct Retry {
    /// The text message that carried the packet: a retry sends it as it was, so a copy that got through already is
    /// refused as a replay on the other device.
    text: String,
    bytes: usize,
    airtime: Duration,
}

/// Whether MDK has a message with this id in this chat: `(chat_id, message_id)`.
pub type KnownMessage = Arc<dyn Fn(&str, &str) -> bool + Send + Sync>;

/// What the app does when a relay that had counted as gone connects again: in the app, the connectivity recovery that
/// the network's return starts (src/network/connectivity/), so that what waited goes now (#1042).
pub type RelaysBack = Arc<dyn Fn() + Send + Sync>;

/// A contact came within radio range while no relay was reachable, and the user asked to be told (#1046).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InRange {
    /// The contact's account key, in hex.
    pub contact: String,
    /// The direct chat with them, when there is exactly one.
    pub chat_id: Option<String>,
}

/// What the app does when a contact comes within radio range: in the app, a notification on a computer
/// (notify/desktop_follow.rs).
/// Nothing goes on the air for it.
pub type ContactInRange = Arc<dyn Fn(InRange) + Send + Sync>;

/// What the app does with a text the radio brought that MDK doesn't have yet: in the app, the notification of a message
/// (notify/notices.rs, #1047).
pub type TextReceived = Arc<dyn Fn(&ReceivedText) + Send + Sync>;

/// What the app does when the radio starts or stops carrying the messages ([`RadioPath::carries_messages`]): in the app,
/// on an iPhone, the runtime stays open in the background while it does (src/radio/background.rs, #1069).
pub type Carrying = Arc<dyn Fn(bool) + Send + Sync>;

/// The radio path of one account. See the module's documentation.
pub struct RadioPath {
    me: Weak<RadioPath>,
    records: Arc<RadioRecords>,
    known: KnownMessage,
    link: Mutex<Option<Link>>,
    relays: Mutex<Reachability>,
    relays_back: Mutex<Option<RelaysBack>>,
    in_range: Mutex<Option<ContactInRange>>,
    text_received: Mutex<Option<TextReceived>>,
    /// The hook for [`RadioPath::carries_messages`], and what it was last told.
    carrying: Mutex<(Option<Carrying>, bool)>,
    inbox: Mutex<RadioInbox>,
    tuning: Mutex<Tuning>,
    /// Confirmations of no message the store holds yet. Held while keeping a sent message or a confirmation, so that each
    /// sees the other.
    early: Mutex<VecDeque<String>>,
    /// The chats the front end asked about: whether each is direct, and its reach as last told.
    followed: Mutex<HashMap<String, (bool, ChatReach)>>,
    updates: broadcast::Sender<RadioUpdate>,
    /// [`follow_relays`] runs for it: false once the relays' reports ended, as when MDK's runtime stopped.
    following: AtomicBool,
    /// The ports, and the look for the paired radio (pairing.rs).
    pairing: pairing::PairingParts,
    /// The account's radio log (#498): the radio's modules write to it while this is the newest path.
    log: Arc<super::radio_log::RadioLog>,
}

impl RadioPath {
    /// The path of the account whose radio records are `records`. `known` tells whether MDK has a message. Messages whose
    /// confirmation was due while the app was closed time out now; those still due are awaited, without a retry.
    pub fn new(records: Arc<RadioRecords>, known: KnownMessage) -> Arc<Self> {
        Self::with_updates(records, known, update_channel())
    }

    /// The same, telling its changes on `updates`, which may outlive it: the account's timeline and chat list follow
    /// one channel whichever path is open.
    pub fn with_updates(
        records: Arc<RadioRecords>,
        known: KnownMessage,
        updates: broadcast::Sender<RadioUpdate>,
    ) -> Arc<Self> {
        let log = super::radio_log::use_folder(records.store().folder());
        let path = Arc::new_cyclic(|me| Self {
            me: me.clone(),
            records,
            known,
            link: Mutex::new(None),
            relays: Mutex::default(),
            relays_back: Mutex::default(),
            in_range: Mutex::default(),
            text_received: Mutex::default(),
            carrying: Mutex::default(),
            inbox: Mutex::default(),
            tuning: Mutex::default(),
            early: Mutex::default(),
            followed: Mutex::default(),
            updates,
            following: AtomicBool::new(true),
            pairing: pairing::PairingParts::default(),
            log,
        });
        let store = path.store();
        let now = now_ms();
        // The replay windows, from the counters of what the store kept.
        path.inbox().restore(
            &store.chat_keys(Mesh::MeshCore, now),
            store.messages().iter().filter(|message| !message.outgoing),
        );
        match store.after_restart(now) {
            Ok(awaited) => {
                for message in awaited {
                    let due = message.confirm_by.unwrap_or(now);
                    path.await_confirmation(Awaited {
                        id: message.id,
                        chat_id: message.chat_id,
                        wait: Duration::from_millis(due.saturating_sub(now)),
                        retry: None,
                    });
                }
            }
            Err(error) => log::warn!("could not look at the radio messages after a start: {error}"),
        }
        path
    }

    pub fn store(&self) -> &Arc<RadioStore> {
        self.records.store()
    }

    pub fn records(&self) -> &Arc<RadioRecords> {
        &self.records
    }

    /// The lines of the account's radio log, the newest first (#498).
    pub fn log_lines(&self) -> Vec<String> {
        self.log.lines()
    }

    /// Follows what changes for the screens from now on.
    pub fn updates(&self) -> broadcast::Receiver<RadioUpdate> {
        self.updates.subscribe()
    }

    /// Whether its reach still follows the relays' reports: not once they ended, as when MDK's runtime stopped. Such a
    /// path is opened again.
    pub fn following(&self) -> bool {
        self.following.load(Ordering::SeqCst)
    }

    /// Sends with `radio` from now on, in place of any radio before, and brings the direct chats' records up to date with
    /// it.
    pub async fn attach_radio(&self, radio: Arc<dyn Radio>) -> Result<RadioInfo, RadioError> {
        let info = radio.info().await?;
        // Following starts before anything else, so that no message is missed.
        let events = radio.events();
        let watcher = tokio::spawn(watch(self.me.clone(), events));
        let previous = self.link().replace(Link {
            radio: Arc::clone(&radio),
            info: info.clone(),
            connected: true,
            battery: None,
            channels: None,
            watcher,
        });
        drop(previous);
        self.tell(RadioUpdate::Radio);
        self.reach_changed();
        self.records.attach_radio(radio).await?;
        self.reach_changed();
        Ok(info)
    }

    /// Stops using the radio.
    pub fn detach_radio(&self) {
        let previous = self.link().take();
        self.records.detach_radio();
        if previous.is_some() {
            drop(previous);
            self.tell(RadioUpdate::Radio);
            self.reach_changed();
        }
    }

    /// The radio in use, and whether its link is open.
    pub fn radio(&self) -> Option<(RadioInfo, bool)> {
        self.link()
            .as_ref()
            .map(|link| (link.info.clone(), link.connected))
    }

    /// Takes the account's relays as MDK reports them at `now`: each by its address, connected or not.
    pub fn relays_changed(&self, links: &[(String, bool)], now: Instant) {
        let back = self.relays().update(links, now);
        self.reach_changed();
        if back {
            log::info!("a relay that had gone is connected again: what waited goes now");
            let hook = self
                .relays_back
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone();
            if let Some(hook) = hook {
                hook();
            }
        }
    }

    /// Calls `hook` whenever a relay that had counted as gone ([`super::DOWN_AFTER`] unconnected) connects again: a relay
    /// outage that ended while the device kept its network, which the system doesn't report as the network's return.
    pub fn on_relays_back(&self, hook: RelaysBack) {
        self.relays_back
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replace(hook);
    }

    /// Calls `hook` when a contact comes within radio range ([`came_within_range`]) while no relay is reachable and the
    /// user turned "A contact comes within radio range" on: once per arrival, not again while they stay in range.
    pub fn on_contact_in_range(&self, hook: ContactInRange) {
        self.in_range
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replace(hook);
    }

    /// Calls `hook` for each text the radio brings that passes the inbox while MDK doesn't have its relay copy: once per
    /// message, as the inbox refuses the same packet again.
    pub fn on_text_received(&self, hook: TextReceived) {
        self.text_received
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replace(hook);
    }

    /// Calls `hook` with [`carries_messages`](Self::carries_messages) now and whenever it changes, and with `false` when
    /// the path ends while it carried them.
    pub fn on_carrying(&self, hook: Carrying) {
        let now = self.carries_messages(Instant::now());
        let (before, was) =
            std::mem::replace(&mut *self.carrying(), (Some(Arc::clone(&hook)), now));
        // A hook told `true` hears the end of it.
        if was && let Some(before) = before {
            before(false);
        }
        if now {
            hook(true);
        }
    }

    /// Whether the radio carries the messages at `now`: the path follows MDK's runtime, the paired radio's link is up
    /// and no relay is reachable. On an iPhone the runtime and this path then stay open in the background (#1069).
    pub fn carries_messages(&self, now: Instant) -> bool {
        self.following() && self.paired_radio_connected() && !self.relays().internet(now)
    }

    /// Tells the hook of [`on_carrying`](Self::on_carrying) when [`carries_messages`](Self::carries_messages) changed.
    fn carrying_changed(&self, now: Instant) {
        let carries = self.carries_messages(now);
        let hook = {
            let mut carrying = self.carrying();
            if carrying.1 == carries {
                return;
            }
            carrying.1 = carries;
            carrying.0.clone()
        };
        log::info!("the radio carries the messages: {carries}");
        if let Some(hook) = hook {
            hook(carries);
        }
    }

    fn contact_in_range(&self, arrival: InRange) {
        let hook = self
            .in_range
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some(hook) = hook {
            hook(arrival);
        }
    }

    /// Turns "Share my radio address" on or off, and brings every direct chat's state in line with it.
    pub async fn set_sharing(&self, sharing: bool) -> std::io::Result<()> {
        let done = self.records.set_sharing(sharing).await;
        self.tell(RadioUpdate::Radio);
        done
    }

    /// Turns "A contact comes within radio range" on or off.
    pub fn set_in_range_notices(&self, on: bool) -> std::io::Result<()> {
        if self.store().set_in_range_notices(on)? {
            self.tell(RadioUpdate::Radio);
        }
        Ok(())
    }

    /// When a chat's reach may change next by itself: a relay counts as gone, or airtime comes free.
    pub fn next_change(&self, now: Instant) -> Option<Instant> {
        let relays = self.relays().next_change(now);
        let now_epoch = now_ms();
        let (left, frees_at) = self.airtime_left(now_epoch);
        let airtime = frees_at
            .filter(|_| !left && self.link().is_some())
            .map(|at| now + Duration::from_millis(at.saturating_sub(now_epoch)));
        [relays, airtime].into_iter().flatten().min()
    }

    /// How the chat `chat_id` can be reached now. From now on, a change to it is told as [`RadioUpdate::Reach`].
    pub async fn chat_reach(&self, chat_id: &str) -> ChatReach {
        let direct = self.records.is_direct(chat_id).await;
        let reach = self.reach_of(chat_id, direct, Instant::now());
        self.followed().insert(chat_id.to_owned(), (direct, reach));
        reach
    }

    /// Looks at the followed chats' reach again now, and tells those that changed.
    pub fn reach_changed(&self) {
        self.reach_changed_at(Instant::now());
    }

    fn reach_changed_at(&self, now: Instant) {
        self.carrying_changed(now);
        let chats: Vec<(String, bool)> = self
            .followed()
            .iter()
            .map(|(chat, (direct, _))| (chat.clone(), *direct))
            .collect();
        for (chat_id, direct) in chats {
            let reach = self.reach_of(&chat_id, direct, now);
            let changed = match self.followed().get_mut(&chat_id) {
                Some((_, told)) if *told != reach => {
                    *told = reach;
                    true
                }
                _ => false,
            };
            if changed {
                log::info!("a chat's reach is now {reach:?}");
                self.tell(RadioUpdate::Reach { chat_id, reach });
            }
        }
    }

    fn reach_of(&self, chat_id: &str, direct: bool, now: Instant) -> ChatReach {
        if self.relays().internet(now) {
            return ChatReach {
                reach: Reach::Internet,
                radio_issue: None,
            };
        }
        // Radio keys are for the two people of a direct chat.
        if !direct {
            return ChatReach {
                reach: Reach::Unreachable,
                radio_issue: None,
            };
        }
        match self.radio_reach(chat_id) {
            Ok(()) => ChatReach {
                reach: Reach::Radio,
                radio_issue: None,
            },
            Err(issue) => ChatReach {
                reach: Reach::Unreachable,
                radio_issue: Some(issue),
            },
        }
    }

    /// Whether the contact's radio in the direct chat `chat_id` can be reached from this device's, or why not.
    fn radio_reach(&self, chat_id: &str) -> Result<(), RadioIssue> {
        let own = self.own_radio();
        let contact = self
            .store()
            .contact_record(chat_id, Mesh::MeshCore)
            .map(|record| record.radio());
        let (airtime_left, _) = self.airtime_left(now_ms());
        radio_reach(own.as_ref(), contact.as_ref(), airtime_left)
    }

    /// The radio that sends, while its link is open: only MeshCore radios send.
    fn own_radio(&self) -> Option<RecordedRadio> {
        self.link()
            .as_ref()
            .filter(|link| link.connected && link.info.mesh == Mesh::MeshCore)
            .map(|link| RecordedRadio::new(&link.info))
    }

    /// The airtime the app may use in an hour.
    pub fn hourly_airtime(&self) -> Duration {
        self.tuning().hourly_airtime.unwrap_or(HOURLY_AIRTIME)
    }

    /// Sets the airtime the app may use in an hour, in place of [`HOURLY_AIRTIME`]: for tests and the lab run.
    pub fn set_hourly_airtime(&self, cap: Duration) {
        self.tuning().hourly_airtime = Some(cap);
        self.tell(RadioUpdate::Radio);
        self.reach_changed();
    }

    /// How long to wait for the other radio to confirm each try, in place of the radio's own estimate: for tests and the
    /// lab run.
    pub fn set_confirm_wait(&self, wait: Duration) {
        self.tuning().confirm_wait = Some(wait);
    }

    fn confirm_wait(&self, estimate: Duration) -> Duration {
        self.tuning()
            .confirm_wait
            .unwrap_or(estimate + CONFIRM_MARGIN)
    }

    /// Whether the radio has airtime left this hour for the shortest message at `now_ms`, and when the oldest airtime in
    /// the count comes free, in milliseconds since the Unix epoch.
    pub fn airtime_left(&self, now_ms: u64) -> (bool, Option<u64>) {
        let (used, frees_at) = self.store().airtime_used(now_ms);
        let Some(settings) = self.link().as_ref().map(|link| link.info.settings) else {
            return (true, frees_at);
        };
        let (_, shortest) = packet_airtime(&settings, 1);
        (
            Duration::from_millis(used) + shortest <= self.hourly_airtime(),
            frees_at,
        )
    }

    /// The messages of the chat `chat_id` that travelled by radio, oldest first.
    pub fn messages_in(&self, chat_id: &str) -> Vec<RadioMessage> {
        self.store().messages_in(chat_id)
    }

    /// Every transmission the app caused in the last two days, oldest first.
    pub fn transmissions(&self) -> Vec<Transmission> {
        self.store().transmissions_since(0)
    }

    /// MDK has taken `text` in the chat `chat_id` as the message `message_id`, at a time within `sent_between` (seconds
    /// since the Unix epoch). Sends it by radio when the rules say so and a packet can carry it.
    pub async fn after_submit(
        &self,
        chat_id: &str,
        message_id: &str,
        text: &str,
        sent_between: RangeInclusive<u64>,
    ) -> SendPath {
        let direct = self.records.is_direct(chat_id).await;
        let relays_up = self.relays().internet(Instant::now());
        let radio = if direct {
            self.radio_reach(chat_id)
        } else {
            Err(RadioIssue::NoContactRadio)
        };
        match route(relays_up, radio) {
            Route::Internet => SendPath::Internet,
            Route::Wait => SendPath::Waits,
            Route::Radio => {
                match self
                    .send_by_radio(chat_id, message_id, text, sent_between)
                    .await
                {
                    Ok(()) => SendPath::Radio,
                    Err(why) => {
                        log::info!("a message waits for the internet: {why}");
                        SendPath::Waits
                    }
                }
            }
        }
    }

    async fn send_by_radio(
        &self,
        chat_id: &str,
        message_id: &str,
        text: &str,
        sent_between: RangeInclusive<u64>,
    ) -> Result<(), &'static str> {
        if !format::fits(text) {
            return Err("it is too long for radio");
        }
        // MDK made the id from the account, the time and the text, without tags: then a packet rebuilds it.
        let account = self.records.account().to_owned();
        let sent_at = sent_between
            .filter_map(|seconds| u32::try_from(seconds).ok())
            .find(|seconds| format::message_id(&account, *seconds, text) == message_id)
            .ok_or("a packet can't carry its id")?;
        // A new key first, if the chat's members changed, and the contact's radio into the radio's contacts.
        self.records.chat_changed(chat_id).await;
        self.radio_reach(chat_id)
            .map_err(|_| "the chat is no longer reachable by radio")?;
        let contact = self
            .store()
            .contact_record(chat_id, Mesh::MeshCore)
            .ok_or("the contact's radio isn't known")?;
        let (radio, settings) = self
            .link()
            .as_ref()
            .map(|link| (Arc::clone(&link.radio), link.info.settings))
            .ok_or("no radio")?;
        let (bytes, airtime) = packet_airtime(&settings, text.len());
        let (used, _) = self.store().airtime_used(now_ms());
        if Duration::from_millis(used) + airtime > self.hourly_airtime() {
            return Err("the hour's airtime is used");
        }
        // The counter is stored as used before the packet goes out, so that it is never used twice.
        let sending = self
            .store()
            .take_counter(chat_id, Mesh::MeshCore)
            .map_err(|_| "the radio store failed")?
            .ok_or("the chat's state hasn't had this device's key yet")?;
        let packet = format::to_text_message(&format::seal_text(
            &sending.key,
            sending.number,
            sending.counter,
            sent_at,
            text,
        ));
        let sent = radio
            .send_text(contact.addr.key(), &packet)
            .await
            .map_err(|error| {
                log::warn!("the radio failed: {error}");
                "the radio failed"
            })?;
        self.log_transmission(bytes, airtime, TransmissionReason::Message);
        let wait = self.confirm_wait(sent.timeout);
        let kept = RadioMessage::sent(
            chat_id,
            message_id,
            &account,
            u64::from(sent_at) * 1000,
            (sending.number, sending.counter),
            sent.ack.clone(),
            due(wait),
            now_ms(),
        );
        self.keep_sent(&sent.ack, |store| store.add_message(kept).map(|_| ()));
        self.tell(RadioUpdate::Message {
            chat_id: chat_id.to_owned(),
            message_id: message_id.to_owned(),
        });
        self.await_confirmation(Awaited {
            id: message_id.to_owned(),
            chat_id: chat_id.to_owned(),
            wait,
            retry: Some(Retry {
                text: packet,
                bytes,
                airtime,
            }),
        });
        Ok(())
    }

    /// Logs a transmission the app caused, with its airtime for the hourly cap.
    fn log_transmission(&self, bytes: usize, airtime: Duration, reason: TransmissionReason) {
        let now = now_ms();
        let logged = self.store().log_transmission(
            Transmission {
                at: now,
                bytes,
                airtime_ms: airtime.as_millis().try_into().unwrap_or(u64::MAX),
                reason,
            },
            now,
        );
        if let Err(error) = logged {
            log::warn!("could not log a radio transmission: {error}");
        }
        self.tell(RadioUpdate::Radio);
        // The airtime may be used up now.
        self.reach_changed();
    }

    /// Keeps what was sent with the confirmation code `ack`, by `keep`, then takes a confirmation that came for it
    /// already.
    fn keep_sent(&self, ack: &str, keep: impl FnOnce(&RadioStore) -> std::io::Result<()>) {
        let early = {
            let mut early = self.early();
            if let Err(error) = keep(self.store()) {
                log::warn!("could not keep a message sent by radio: {error}");
            }
            early
                .iter()
                .position(|code| code == ack)
                .and_then(|at| early.remove(at))
        };
        if early.is_some() {
            self.confirmed(ack);
        }
    }

    fn await_confirmation(&self, awaited: Awaited) {
        tokio::spawn(await_confirmation(self.me.clone(), awaited));
    }

    /// Sends the message of `awaited` again, while the chat is still reachable by radio, no relay carries it instead,
    /// and the hour's airtime allows. Returns how long to wait for this try's confirmation.
    async fn retry_by_radio(&self, awaited: &Awaited, retry: &Retry) -> Option<Duration> {
        // A chat that stopped being direct may have a member who can read the packet's key.
        if !self.records.is_direct(&awaited.chat_id).await {
            return None;
        }
        if let Err(issue) = self.radio_reach(&awaited.chat_id) {
            log::info!("no radio retry: {issue:?}");
            return None;
        }
        // Once a relay is back, the internet carries the message.
        if self.relays().internet(Instant::now()) {
            return None;
        }
        let (used, _) = self.store().airtime_used(now_ms());
        if Duration::from_millis(used) + retry.airtime > self.hourly_airtime() {
            log::info!("no radio retry: the hour's airtime is used");
            return None;
        }
        let radio = self.link().as_ref().map(|link| Arc::clone(&link.radio))?;
        let contact = self
            .store()
            .contact_record(&awaited.chat_id, Mesh::MeshCore)?;
        let sent = match radio.send_text(contact.addr.key(), &retry.text).await {
            Ok(sent) => sent,
            Err(error) => {
                log::warn!("a radio retry failed: {error}");
                return None;
            }
        };
        self.log_transmission(retry.bytes, retry.airtime, TransmissionReason::Retry);
        let wait = self.confirm_wait(sent.timeout);
        let ack = sent.ack.clone();
        self.keep_sent(&sent.ack, |store| {
            store.retried(&awaited.id, ack, due(wait)).map(|_| ())
        });
        Some(wait)
    }

    /// No confirmation came in time for the message `id`, after any retry.
    fn timed_out(&self, id: &str) {
        match self.store().time_out(id) {
            Ok(Some(message)) => {
                log::info!("a radio message timed out");
                self.tell(RadioUpdate::Message {
                    chat_id: message.chat_id,
                    message_id: message.id,
                });
            }
            Ok(None) => {}
            Err(error) => log::warn!("could not note a radio message that timed out: {error}"),
        }
    }

    /// The other radio confirmed the message sent with `ack`: its first try or its retry, also after it timed out.
    fn confirmed(&self, ack: &str) {
        let confirmed = {
            let mut early = self.early();
            match self.store().confirm(ack, now_ms()) {
                Ok(Some(message)) => message,
                Ok(None) => {
                    // The radio may confirm before the message is kept: `keep_sent` looks here.
                    if early.len() >= EARLY_CONFIRMATIONS {
                        early.pop_front();
                    }
                    early.push_back(ack.to_owned());
                    return;
                }
                Err(error) => {
                    log::warn!("could not keep a radio confirmation: {error}");
                    return;
                }
            }
        };
        // The contact's radio confirmed it, so it was heard.
        let radio = self
            .store()
            .contact_record(&confirmed.chat_id, Mesh::MeshCore)
            .map(|record| record.radio().addr.key().to_owned());
        self.tell(RadioUpdate::Message {
            chat_id: confirmed.chat_id,
            message_id: confirmed.id,
        });
        if let Some(radio) = radio {
            self.hear(&radio);
        }
    }

    async fn on_radio_event(&self, event: RadioEvent) {
        match event {
            RadioEvent::TextReceived {
                from,
                text,
                snr,
                hops,
                ..
            } => {
                self.receive(from.as_deref(), &text, Arrival::new(hops, snr))
                    .await;
                // After taking it: that may have read the record that names this radio.
                if let Some(radio) = &from {
                    self.hear(radio);
                }
            }
            RadioEvent::ChannelTextReceived {
                channel,
                text,
                sent_at,
                snr,
                hops,
            } => self.channel_text_received(channel, &text, sent_at, Arrival::new(hops, snr)),
            RadioEvent::Delivered { ack } => self.confirmed(&ack),
            RadioEvent::ContactHeard { public_key } => self.hear(&public_key),
            RadioEvent::Battery {
                millivolts,
                percent,
            } => {
                if let Some(link) = self.link().as_mut() {
                    link.battery = Some(Battery {
                        millivolts,
                        percent,
                    });
                }
                self.tell(RadioUpdate::Radio);
            }
            // The hops in the Radio settings' "Heard recently".
            RadioEvent::RouteChanged { public_key } => {
                let contacts = self
                    .store()
                    .contact_with_radio(&public_key.to_ascii_lowercase());
                if contacts.is_some() {
                    self.tell(RadioUpdate::Radio);
                }
            }
            RadioEvent::Disconnected => {
                let radio = self.link().as_mut().map(|link| {
                    link.connected = false;
                    link.info.public_key.clone()
                });
                log::info!("the radio's link ended");
                // The paired radio restarted, or its cable was pulled: the path looks for it.
                if let Some(radio) = radio {
                    self.link_dropped(&radio);
                }
                self.tell(RadioUpdate::Radio);
                self.reach_changed();
            }
        }
    }

    /// Takes a text message the radio received. Only a packet that passes the inbox is kept; anything else is dropped,
    /// and nothing is sent for it.
    async fn receive(&self, from_radio: Option<&str>, text: &str, arrival: Arrival) {
        if format::from_text_message(text).is_err() {
            // Ordinary text, most likely from someone on a stock MeshCore app.
            log::info!("a message that is no packet of this app's was left alone");
            return;
        }
        let from_chat = from_radio.and_then(|radio| self.chat_of_radio(radio));
        log::info!(
            "handed a packet to the inbox, {}",
            if from_chat.is_some() {
                "from a contact's radio"
            } else {
                "from a radio no direct chat names"
            }
        );
        let mut received = self.open(text, from_chat.as_deref(), arrival);
        if matches!(
            received,
            Err(ReceiveError::Refused(
                Refusal::UnknownKey | Refusal::NotAuthentic | Refusal::UnknownChat
            ))
        ) {
            // The contact's new key may be in the chat's state and not taken yet.
            self.records.refresh().await;
            received = self.open(text, from_chat.as_deref(), arrival);
        }
        let received = match received {
            Ok(received) => received,
            Err(error) => {
                log::info!("the inbox refused the packet: {error}");
                return;
            }
        };
        // The relay copy may have come while this one was being taken: then MDK told it.
        if (self.known)(&received.chat_id, &received.message_id) {
            log::info!("the inbox took the packet: its relay copy came first");
            if let Err(error) = self.store().drop_text(&received.message_id) {
                log::warn!("could not drop a radio message's text: {error}");
            }
        } else {
            log::info!("the inbox took the packet: a new message");
            let hook = self
                .text_received
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .clone();
            if let Some(hook) = hook {
                hook(&received);
            }
        }
        self.tell(RadioUpdate::Message {
            chat_id: received.chat_id,
            message_id: received.message_id,
        });
    }

    fn open(
        &self,
        text: &str,
        from_chat: Option<&str>,
        arrival: Arrival,
    ) -> Result<super::ReceivedText, ReceiveError> {
        let known = Arc::clone(&self.known);
        receive_text_message(
            &mut self.inbox(),
            self.store(),
            Mesh::MeshCore,
            text,
            from_chat,
            arrival,
            |chat, id| known(chat, id),
            now_ms(),
        )
    }

    /// The one direct chat with the contact whose records name the radio `radio`, if there is exactly one.
    fn chat_of_radio(&self, radio: &str) -> Option<String> {
        let contact = self.store().contact_with_radio(radio)?;
        let mut chats = self
            .store()
            .known_chats()
            .into_iter()
            .filter(|(_, known)| known.eq_ignore_ascii_case(&contact))
            .map(|(chat, _)| chat);
        let chat = chats.next()?;
        chats.next().is_none().then_some(chat)
    }

    fn tell(&self, update: RadioUpdate) {
        // The radio was paired, forgotten, or its link changed.
        if update == RadioUpdate::Radio {
            self.carrying_changed(Instant::now());
        }
        // Nobody may be listening.
        let _ = self.updates.send(update);
    }

    fn link(&self) -> MutexGuard<'_, Option<Link>> {
        self.link.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn relays(&self) -> MutexGuard<'_, Reachability> {
        self.relays.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn inbox(&self) -> MutexGuard<'_, RadioInbox> {
        self.inbox.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn tuning(&self) -> MutexGuard<'_, Tuning> {
        self.tuning.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn early(&self) -> MutexGuard<'_, VecDeque<String>> {
        self.early.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn followed(&self) -> MutexGuard<'_, HashMap<String, (bool, ChatReach)>> {
        self.followed.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn carrying(&self) -> MutexGuard<'_, (Option<Carrying>, bool)> {
        self.carrying.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for RadioPath {
    fn drop(&mut self) {
        // Nothing carries the messages any more.
        let carrying = std::mem::take(
            self.carrying
                .get_mut()
                .unwrap_or_else(PoisonError::into_inner),
        );
        if let (Some(hook), true) = carrying {
            hook(false);
        }
        // The watcher holds only a weak reference; this ends it at once.
        drop(self.link.get_mut().ok().and_then(Option::take));
    }
}

/// Waits for the confirmation of `awaited`. Without one in time, sends the message again, up to [`RADIO_RETRIES`] times
/// while it may, then marks it timed out.
async fn await_confirmation(path: Weak<RadioPath>, awaited: Awaited) {
    let mut wait = awaited.wait;
    let mut retries = 0;
    loop {
        tokio::time::sleep(wait).await;
        let Some(path) = path.upgrade() else { return };
        let awaiting = path
            .store()
            .message(&awaited.id)
            .is_some_and(|message| message.awaits_confirmation());
        if !awaiting {
            return;
        }
        if retries < RADIO_RETRIES
            && let Some(retry) = &awaited.retry
            && let Some(next) = path.retry_by_radio(&awaited, retry).await
        {
            retries += 1;
            wait = next;
            continue;
        }
        path.timed_out(&awaited.id);
        return;
    }
}

/// Follows the radio's events while the path lives.
async fn watch(path: Weak<RadioPath>, mut events: broadcast::Receiver<RadioEvent>) {
    loop {
        match events.recv().await {
            Ok(event) => {
                let Some(path) = path.upgrade() else { return };
                path.on_radio_event(event).await;
            }
            Err(RecvError::Lagged(missed)) => log::warn!("missed {missed} radio events"),
            Err(RecvError::Closed) => return,
        }
    }
}

/// How often the followed chats' reach is looked at again besides the relays' changes: the contact's records, and this
/// device's, change on MDK's epochs, which the records follow.
pub const REACH_REFRESH: Duration = Duration::from_secs(5);

/// Keeps the path's relays in step with MDK's reports (`liveness`, each relay by its address and whether it is
/// connected), and looks at the followed chats' reach again when a relay counts as gone, airtime comes free, and every
/// [`REACH_REFRESH`]. Ends when the path is dropped, or when the reports end: then the path is no longer
/// [`RadioPath::following`].
pub async fn follow_relays<F>(path: Weak<RadioPath>, mut liveness: impl FnMut() -> F)
where
    F: Future<Output = Option<Vec<(String, bool)>>>,
{
    let mut refresh = tokio::time::interval(REACH_REFRESH);
    refresh.tick().await;
    loop {
        let next = {
            let Some(path) = path.upgrade() else { return };
            path.next_change(Instant::now())
        };
        tokio::select! {
            links = liveness() => {
                let Some(path) = path.upgrade() else { return };
                let Some(links) = links else {
                    log::info!("the relays' reports ended: the radio path is opened again when next asked for");
                    path.following.store(false, Ordering::SeqCst);
                    path.carrying_changed(Instant::now());
                    return;
                };
                path.relays_changed(&links, Instant::now());
            }
            () = async {
                match next {
                    Some(at) => tokio::time::sleep_until(at).await,
                    None => std::future::pending().await,
                }
            } => {
                let Some(path) = path.upgrade() else { return };
                path.reach_changed();
            }
            _ = refresh.tick() => {
                let Some(path) = path.upgrade() else { return };
                path.reach_changed();
            }
        }
    }
}

/// When a confirmation awaited for `wait` from now is due, in milliseconds since the Unix epoch.
fn due(wait: Duration) -> u64 {
    now_ms().saturating_add(wait.as_millis().try_into().unwrap_or(u64::MAX))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

#[cfg(test)]
#[path = "path_tests.rs"]
mod tests;
