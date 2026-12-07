// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (publishing a signal, the inbound path, the offer
// timeout's schedule) and crates/pika-marmot-runtime/src/message.rs (kind 10 is a call signal, never a chat row). White
// Noise has no calls.
//! Calls of the active account: signals travel as Marmot application messages of kind 10 in the call's chat, sent with
//! MDK's `send_custom_event` and heard on MDK's events. No server. The commands are in commands/calls.rs; the protocol
//! is docs/calls.md.

#[doc(hidden)]
#[cfg(all(target_os = "android", feature = "calls-media"))]
mod android;
#[cfg(any(test, all(target_os = "android", feature = "calls-media")))]
mod engine_start;
pub mod fake_media;
pub mod history;
pub mod line;
pub mod machine;
pub mod media;
pub mod missed;
pub(crate) mod notice;
pub mod screen;
#[cfg(all(feature = "calls-media", target_os = "macos"))]
mod screen_mac;
pub mod sdp;
pub mod signal;
pub mod system;
pub mod video;
#[cfg(feature = "calls-media")]
pub mod webrtc;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use cgka_traits::GroupId;
use cgka_traits::engine::GroupEvent;
use marmot_app::MarmotAppEvent;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::JoinHandle;

pub use machine::{
    Call, CallDirection, CallProblem, CallState, MediaState, Participant, RemoteMedia,
};
pub use media::{MediaEngine, MediaSession, MediaStats};
pub use signal::Candidate;

use crate::{
    error::CommandError, groups::lifecycle::events::follow_events, ipc::redact,
    runtime::AppRuntime, scope::AccountScope, subscriptions::OpenError, subscriptions::Received,
    subscriptions::SubscriptionSource,
};
use machine::{Effects, Machine, Outgoing};
use signal::{Body, Signal, now_ms};

/// How often ringing calls are checked for their timeout, and ended ones let go of.
const TICK: Duration = Duration::from_secs(1);

/// Whether a message of this kind is a call signal: Pika's `classify_message` takes every kind 10 for one. Such messages
/// are never rows of a chat, nor its preview, nor unread.
pub fn is_call_signal(kind: u64) -> bool {
    kind == u64::from(signal::KIND)
}

/// What this side sends one of the others for the media: its offer or answer once gathering is complete, with every
/// candidate found, and then at most once more the candidates found late. No trickle per candidate. `to` is the account
/// it is for; in a call of two it may be left out.
#[derive(Clone, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum CallSignal {
    /// From the one of a pair who joined first, once the other joined.
    Offer {
        #[serde(default)]
        to: Option<String>,
        sdp: String,
        candidates: Vec<Candidate>,
    },
    /// From the other one, after the offer.
    Answer {
        #[serde(default)]
        to: Option<String>,
        sdp: String,
        candidates: Vec<Candidate>,
    },
    Candidates {
        #[serde(default)]
        to: Option<String>,
        candidates: Vec<Candidate>,
    },
}
redact!(CallSignal);

impl From<CallSignal> for Body {
    fn from(value: CallSignal) -> Self {
        match value {
            CallSignal::Offer {
                to,
                sdp,
                candidates,
            } => Body::Offer {
                to,
                sdp,
                candidates,
            },
            CallSignal::Answer {
                to,
                sdp,
                candidates,
            } => Body::Answer {
                to,
                sdp,
                candidates,
            },
            CallSignal::Candidates { to, candidates } => Body::Candidates { to, candidates },
        }
    }
}

/// The account's calls as they now are: the live one, and those that ended in the last minute with why.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallList {
    pub calls: Vec<Call>,
    /// What this device shares of its screen, and in which call; `null` while it shares nothing (#1068). It stops by
    /// itself when the call ends or the window it shows is closed.
    pub screen: Option<screen::ScreenShare>,
}
redact!(CallList);

fn refused(problem: CallProblem) -> OpenError {
    OpenError::Command(CommandError::Call { problem })
}

fn screen_refused(error: screen::ScreenError) -> OpenError {
    match error {
        screen::ScreenError::NoAccess => refused(CallProblem::NoScreenAccess),
        screen::ScreenError::Unavailable(why) => {
            log::warn!("the screen cannot be shared: {why}");
            refused(CallProblem::ScreenUnavailable)
        }
    }
}

/// A signal on its way, and who waits for how it went.
struct Job {
    outgoing: Outgoing,
    done: Option<oneshot::Sender<Result<(), OpenError>>>,
}

/// What MDK told the calls.
enum Heard {
    /// A call signal arrived.
    Signal {
        group_id_hex: String,
        sender: String,
        content: String,
    },
    /// The members of a chat may have changed: someone was added or removed, or this account was.
    Members { group_id_hex: String },
}

/// A picture of one of the others' camera, in a call.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemotePicture {
    pub call_id: String,
    pub account_id_hex: String,
    pub picture: Arc<video::I420>,
    /// Counts the pictures from this account, so that a reader knows which it has seen.
    pub seq: u64,
}

/// The latest picture of each of the others whose camera sent one, by account; empty while no call is connected.
pub type RemotePictures = BTreeMap<String, RemotePicture>;

/// The connection with one of the others in the call this account is in, and what sets it up.
struct Leg {
    session: Option<Arc<dyn MediaSession>>,
    task: Option<JoinHandle<()>>,
    /// Passes their pictures on.
    pictures: Option<JoinHandle<()>>,
}

impl Leg {
    fn stop(self) {
        for task in [self.task, self.pictures].into_iter().flatten() {
            task.abort();
        }
        if let Some(session) = self.session {
            session.close();
        }
    }
}

/// The connections of the call this account is in: one with each of the others (a mesh, #1013).
struct Running {
    call_id: String,
    legs: HashMap<String, Leg>,
}

impl Running {
    fn stop(self) {
        for leg in self.legs.into_values() {
            leg.stop();
        }
    }

    fn sessions(&self) -> Vec<Arc<dyn MediaSession>> {
        self.legs
            .values()
            .filter_map(|leg| leg.session.clone())
            .collect()
    }
}

struct Inner {
    runtime: AppRuntime,
    /// What MDK's calls take.
    account_ref: String,
    machine: Mutex<Machine>,
    changes: watch::Sender<CallList>,
    /// Counts the call signals stored since the service started, sent or received: the call log reads them again.
    log: watch::Sender<u64>,
    jobs: mpsc::UnboundedSender<Job>,
    /// None: the media is the caller's (`send_call_signal`), as for the signalling's own tests.
    engine: Option<Arc<dyn MediaEngine>>,
    media: Mutex<Option<Running>>,
    /// The live call whose microphone is off, also before its connection is made.
    muted: watch::Sender<Option<String>>,
    /// The live call whose camera is on, also before its connection is made.
    camera: Mutex<Option<String>>,
    /// The latest picture of each of the others' cameras in the call this account is in.
    pictures: watch::Sender<RemotePictures>,
    /// Where pictures of the screen come from (#1068).
    capture: Mutex<Arc<dyn screen::ScreenCapture>>,
    /// The capture of the screen this device shares, while it does.
    sharing: Mutex<Option<Sharing>>,
    /// What `CallList::screen` says. Held while the list is sent, so that a change of the calls and one of the screen
    /// never undo each other.
    screen_shown: Mutex<Option<screen::ScreenShare>>,
}

/// A screen this device shares in the call `call_id`: dropping it stops the capture.
struct Sharing {
    call_id: String,
    _stop: screen::ScreenStop,
}

fn guard<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Inner {
    fn sharing(&self) -> std::sync::MutexGuard<'_, Option<Sharing>> {
        guard(&self.sharing)
    }

    /// The call whose screen this device shares.
    fn sharing_call(&self) -> Option<String> {
        self.sharing()
            .as_ref()
            .map(|sharing| sharing.call_id.clone())
    }

    /// Says in the list what is shared now.
    fn show_screen(&self, share: Option<screen::ScreenShare>) {
        let mut shown = guard(&self.screen_shown);
        *shown = share.clone();
        self.changes.send_if_modified(|list| {
            let changed = list.screen != share;
            list.screen = share;
            changed
        });
    }

    /// Stops sharing the screen, in any call or only in `call_id`; whether it did. Touches no session: the caller puts the
    /// camera back where the call goes on (`restore_camera`).
    fn end_sharing(&self, call_id: Option<&str>) -> bool {
        let ended = {
            let mut sharing = self.sharing();
            match sharing.as_ref() {
                Some(now) if call_id.is_none_or(|id| id == now.call_id) => sharing.take(),
                _ => None,
            }
        };
        if ended.is_none() {
            return false;
        }
        drop(ended);
        self.show_screen(None);
        true
    }

    /// After sharing the screen, the video track carries the camera again if it is on, and nothing if it is off.
    fn restore_camera(&self, call_id: &str) {
        let wanted = self.camera().as_deref() == Some(call_id);
        for session in self.sessions_of(call_id) {
            if let Err(why) = session.set_camera(wanted) {
                log::warn!("the camera could not be put back after sharing the screen: {why}");
            }
        }
    }

    fn machine(&self) -> std::sync::MutexGuard<'_, Machine> {
        self.machine.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn media(&self) -> std::sync::MutexGuard<'_, Option<Running>> {
        self.media.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn muted(&self) -> Option<String> {
        self.muted.borrow().clone()
    }

    fn camera(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.camera.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn set_media(&self, call_id: &str, peer: &str, state: MediaState) {
        let mut machine = self.machine();
        if machine.set_media(call_id, peer, state) {
            self.apply(&machine, Effects::changed_only());
        }
    }

    /// Follows the list: the call this account is in gets a connection with each of the others, one who leaves it lets
    /// go of theirs, and a call that is over lets go of all.
    fn follow_media(self: &Arc<Self>, engine: &Arc<dyn MediaEngine>, list: &CallList) {
        let taken = list
            .calls
            .iter()
            .find(|call| call.state == CallState::Connecting);
        // A screen shared in a call that is over stops with it.
        if let Some(shared) = self.sharing_call()
            && taken.is_none_or(|call| call.call_id != shared)
        {
            self.end_sharing(Some(&shared));
        }
        let mut media = self.media();
        if let Some(running) = media.take() {
            if taken.is_some_and(|call| call.call_id == running.call_id) {
                *media = Some(running);
            } else {
                running.stop();
                self.pictures.send_replace(RemotePictures::new());
            }
        }
        let Some(call) = taken.cloned() else {
            return;
        };
        let running = media.get_or_insert_with(|| Running {
            call_id: call.call_id.clone(),
            legs: HashMap::new(),
        });
        let gone: Vec<String> = running
            .legs
            .keys()
            .filter(|peer| !call.participants.iter().any(|p| &p.account_id_hex == *peer))
            .cloned()
            .collect();
        for peer in gone {
            if let Some(leg) = running.legs.remove(&peer) {
                leg.stop();
            }
            self.pictures.send_modify(|pictures| {
                pictures.remove(&peer);
            });
        }
        let mut failed = Vec::new();
        for participant in &call.participants {
            let peer = participant.account_id_hex.clone();
            if running.legs.contains_key(&peer) {
                continue;
            }
            let Some(offers) = self.machine().offers_to(&call.call_id, &peer) else {
                continue;
            };
            let leg = match engine.session(&call, &peer) {
                Ok(session) => self.start_leg(&call, &peer, offers, session),
                Err(why) => {
                    log::warn!("a call has no media: {why}");
                    failed.push(peer.clone());
                    Leg {
                        session: None,
                        task: None,
                        pictures: None,
                    }
                }
            };
            running.legs.insert(peer, leg);
        }
        drop(media);
        for peer in failed {
            self.set_media(&call.call_id, &peer, MediaState::Failed);
        }
    }

    /// Sets up the connection with `peer` in `call` on `session`, and passes their pictures on.
    fn start_leg(
        self: &Arc<Self>,
        call: &Call,
        peer: &str,
        offers: bool,
        session: Arc<dyn MediaSession>,
    ) -> Leg {
        if self.muted().as_deref() == Some(call.call_id.as_str()) {
            session.set_muted(true);
        }
        if (self.camera().as_deref() == Some(call.call_id.as_str())
            || self.sharing_call().as_deref() == Some(call.call_id.as_str()))
            && let Err(why) = session.set_camera(true)
        {
            log::warn!("the camera could not be turned on: {why}");
        }
        let inner = Arc::clone(self);
        let calls = self.changes.subscribe();
        let connecting = Arc::clone(&session);
        let (call, peer) = (call.clone(), peer.to_owned());
        let (id, account) = (call.call_id.clone(), peer.clone());
        let task = tokio::spawn(async move {
            let id = call.call_id.clone();
            let sender = Arc::clone(&inner);
            let send = |signal: CallSignal| {
                let (inner, id) = (Arc::clone(&sender), id.clone());
                async move {
                    inner
                        .change_and_send(|machine| machine.media(&id, signal.into(), now_ms()))
                        .await
                        .map_err(|error| format!("the signal was not sent: {error:?}"))
                }
            };
            let went = tokio::time::timeout(
                media::CONNECT_TIMEOUT,
                media::connect(connecting.as_ref(), &call, &peer, offers, calls, send),
            )
            .await
            .unwrap_or_else(|_| Err("the connection took too long".to_owned()));
            if let Err(why) = went {
                log::warn!("a call did not connect: {why}");
                inner.set_media(&id, &peer, MediaState::Failed);
                return;
            }
            inner.set_media(&id, &peer, MediaState::Connected);
            connecting.lost().await;
            log::warn!("a call lost its connection");
            inner.set_media(&id, &peer, MediaState::Failed);
        });
        let mut remote = session.remote_video();
        let inner = Arc::clone(self);
        let pictures = tokio::spawn(async move {
            let mut seq = 0;
            while remote.changed().await.is_ok() {
                let latest = remote.borrow_and_update().clone();
                if let Some(picture) = latest {
                    seq += 1;
                    let picture = RemotePicture {
                        call_id: id.clone(),
                        account_id_hex: account.clone(),
                        picture,
                        seq,
                    };
                    inner.pictures.send_modify(|pictures| {
                        pictures.insert(account.clone(), picture);
                    });
                }
            }
        });
        Leg {
            session: Some(session),
            task: Some(task),
            pictures: Some(pictures),
        }
    }

    /// The connections of the call `call_id`, while it has them.
    fn sessions_of(&self, call_id: &str) -> Vec<Arc<dyn MediaSession>> {
        match self.media().as_ref() {
            Some(running) if running.call_id == call_id => running.sessions(),
            _ => Vec::new(),
        }
    }

    /// The connection with `peer` in the call `call_id`, while it has one.
    fn session_with(&self, call_id: &str, peer: &str) -> Option<Arc<dyn MediaSession>> {
        match self.media().as_ref() {
            Some(running) if running.call_id == call_id => running
                .legs
                .get(&peer.to_ascii_lowercase())
                .and_then(|leg| leg.session.clone()),
            _ => None,
        }
    }

    /// Tells what changed and queues what is to be sent. `changed` is read under the lock, so that changes go out in
    /// order.
    fn apply(&self, machine: &Machine, effects: Effects) {
        if effects.changed {
            let shown = guard(&self.screen_shown);
            self.changes.send_replace(CallList {
                calls: machine.calls(),
                screen: shown.clone(),
            });
        }
        for outgoing in effects.send {
            let _ = self.jobs.send(Job {
                outgoing,
                done: None,
            });
        }
    }

    /// Runs a change, queues its signal, and waits until the signal was published.
    async fn change_and_send(
        &self,
        change: impl FnOnce(&mut Machine) -> Result<Effects, CallProblem>,
    ) -> Result<(), OpenError> {
        let (done, sent) = oneshot::channel();
        {
            let mut machine = self.machine();
            let mut effects = change(&mut machine).map_err(refused)?;
            let first = (!effects.send.is_empty()).then(|| effects.send.remove(0));
            self.apply(&machine, effects);
            if let Some(outgoing) = first {
                let _ = self.jobs.send(Job {
                    outgoing,
                    done: Some(done),
                });
            } else {
                return Ok(());
            }
        }
        sent.await.unwrap_or(Err(OpenError::SCOPE_CLOSED))
    }

    async fn publish(&self, outgoing: &Outgoing) -> Result<(), OpenError> {
        let group = crate::ids::group_id_from_hex(&outgoing.group_id_hex)?;
        let lease = self.runtime.lease()?;
        lease
            .runtime
            .send_custom_event(
                &self.account_ref,
                &group,
                u64::from(signal::KIND),
                Vec::new(),
                outgoing.signal.to_json(),
            )
            .await?;
        bump(&self.log);
        Ok(())
    }

    /// The other members of the chat, without this account.
    async fn others(&self, group_id_hex: &str) -> Result<Vec<String>, OpenError> {
        let group: GroupId = crate::ids::group_id_from_hex(group_id_hex)?;
        let lease = self.runtime.lease()?;
        let roster = lease
            .runtime
            .group_roster(&self.account_ref, &group)
            .await?;
        let me = self.machine().me().to_owned();
        Ok(roster
            .members
            .into_iter()
            .map(|member| member.member_id_hex.to_ascii_lowercase())
            .filter(|member| *member != me)
            .collect())
    }

    /// Whether this account is still a member of the chat: not removed, and not gone.
    fn is_member(&self, group_id_hex: &str) -> bool {
        let Ok(lease) = self.runtime.lease() else {
            return true;
        };
        match lease.runtime.chat_list_row(&self.account_ref, group_id_hex) {
            Ok(Some(row)) => row.self_membership == marmot_app::SelfMembership::Member,
            Ok(None) => false,
            // Not known now: nothing changes.
            Err(_) => true,
        }
    }

    /// Reads the chat's members again, and tells the machine.
    async fn refresh_members(&self, group_id_hex: &str) {
        let member = self.is_member(group_id_hex);
        let others = if member {
            match self.others(group_id_hex).await {
                Ok(others) => others,
                Err(error) => {
                    log::warn!("the members of a chat with a call could not be read: {error:?}");
                    return;
                }
            }
        } else {
            Vec::new()
        };
        let others: Vec<&str> = others.iter().map(String::as_str).collect();
        let mut machine = self.machine();
        let effects = machine.members(group_id_hex, &others, member, now_ms());
        self.apply(&machine, effects);
    }

    async fn heard(&self, heard: Heard) {
        match heard {
            Heard::Signal {
                group_id_hex,
                sender,
                content,
            } => {
                let Some(signal) = Signal::parse(&content) else {
                    return;
                };
                // Who may answer an invite, and who speaks for the call: the chat's members as they are now.
                if let Body::Invite { .. } = signal.body {
                    self.refresh_members(&group_id_hex).await;
                }
                let mut machine = self.machine();
                let effects = machine.received(&group_id_hex, &sender, signal, now_ms());
                self.apply(&machine, effects);
            }
            Heard::Members { group_id_hex } => {
                let concerned = self.machine().calls().iter().any(|call| {
                    call.group_id_hex == group_id_hex
                        && !matches!(call.state, CallState::Ended { .. })
                });
                if concerned {
                    self.refresh_members(&group_id_hex).await;
                }
            }
        }
    }

    fn tick(&self) {
        let mut machine = self.machine();
        if machine.idle() {
            return;
        }
        let effects = machine.tick(now_ms());
        self.apply(&machine, effects);
    }
}

/// The account's calls: follows MDK's messages for signals, rings out calls, and sends signals one after another. Ends
/// with the scope (or when dropped).
pub struct CallService {
    inner: Arc<Inner>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
}

impl CallService {
    /// Starts following the account `account_id_hex` (named `account_ref` in MDK's calls) on `runtime`, also after it was
    /// suspended and started again. Without an engine: offer, answer and candidates are the caller's to send
    /// (`send_call_signal`).
    pub fn start(runtime: AppRuntime, account_ref: &str, account_id_hex: &str) -> Self {
        Self::start_with(runtime, account_ref, account_id_hex, None)
    }

    /// As `start`, and the call that is taken connects on `engine`: offer, answer and candidates go by themselves, and
    /// each call's `media` says how far it got.
    pub fn start_with_media(
        runtime: AppRuntime,
        account_ref: &str,
        account_id_hex: &str,
        engine: Arc<dyn MediaEngine>,
    ) -> Self {
        Self::start_with(runtime, account_ref, account_id_hex, Some(engine))
    }

    fn start_with(
        runtime: AppRuntime,
        account_ref: &str,
        account_id_hex: &str,
        engine: Option<Arc<dyn MediaEngine>>,
    ) -> Self {
        let (jobs, mut queue) = mpsc::unbounded_channel::<Job>();
        let inner = Arc::new(Inner {
            runtime: runtime.clone(),
            account_ref: account_ref.to_owned(),
            machine: Mutex::new(Machine::new(account_id_hex)),
            changes: watch::channel(CallList::default()).0,
            log: watch::channel(0).0,
            jobs,
            engine,
            media: Mutex::new(None),
            muted: watch::channel(None).0,
            camera: Mutex::new(None),
            pictures: watch::channel(RemotePictures::new()).0,
            capture: Mutex::new(screen::default_capture()),
            sharing: Mutex::new(None),
            screen_shown: Mutex::new(None),
        });
        let account = account_id_hex.to_ascii_lowercase();
        let (heard, mut hearing) = mpsc::unbounded_channel::<Heard>();
        let log = inner.log.clone();
        let follow = tokio::spawn(follow_events(runtime, move |event| {
            if let Some(found) = call_signal(&event, &account) {
                // Also one that rings nothing, such as an old invite MDK delivers after the app was away.
                bump(&log);
                let _ = heard.send(found);
            } else if let Some(found) = members_changed(&event, &account) {
                let _ = heard.send(found);
            }
        }));
        let driving = Arc::clone(&inner);
        let drive = tokio::spawn(async move {
            let mut ticks = tokio::time::interval(TICK);
            ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                tokio::select! {
                    found = hearing.recv() => match found {
                        Some(found) => driving.heard(found).await,
                        None => return,
                    },
                    _ = ticks.tick() => driving.tick(),
                }
            }
        });
        let sending = Arc::clone(&inner);
        let send = tokio::spawn(async move {
            while let Some(job) = queue.recv().await {
                let went = sending.publish(&job.outgoing).await;
                if let Err(error) = &went {
                    log::warn!(
                        "a call signal ({}) was not sent: {error:?}",
                        job.outgoing.signal.body.message_type()
                    );
                    // A call whose invite did not go out rings nowhere: it ends, as Pika's does.
                    if let Body::Invite { .. } = job.outgoing.signal.body {
                        let mut machine = sending.machine();
                        if machine.failed(&job.outgoing.signal.call_id, now_ms()) {
                            sending.apply(&machine, Effects::changed_only());
                        }
                    }
                }
                if let Some(done) = job.done {
                    let _ = done.send(went);
                }
            }
        });
        let mut tasks = vec![follow, drive, send];
        if let Some(engine) = inner.engine.clone() {
            let following = Arc::clone(&inner);
            let mut changes = inner.changes.subscribe();
            tasks.push(tokio::spawn(async move {
                loop {
                    let list = changes.borrow_and_update().clone();
                    following.follow_media(&engine, &list);
                    if changes.changed().await.is_err() {
                        return;
                    }
                }
            }));
        }
        Self {
            inner,
            tasks: Mutex::new(tasks),
        }
    }

    /// Stops following and sending, and hangs up the connection of a call. Nothing changes afterwards.
    pub fn stop(&self) {
        for task in self
            .tasks
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .drain(..)
        {
            task.abort();
        }
        if let Some(running) = self.inner.media().take() {
            running.stop();
        }
        self.inner.pictures.send_replace(RemotePictures::new());
        self.inner.end_sharing(None);
    }

    /// From now on the screen is captured by `capture`: a fake, in tests.
    pub fn use_screen_capture(&self, capture: Arc<dyn screen::ScreenCapture>) {
        *guard(&self.inner.capture) = capture;
    }

    fn capture(&self) -> Arc<dyn screen::ScreenCapture> {
        Arc::clone(&guard(&self.inner.capture))
    }

    /// The screens and windows that can be shared now, the screens first. `Call` with `noScreenAccess` when the system
    /// does not let the app record the screen (on macOS it asks the first time), `screenUnavailable` on a device that
    /// cannot share its screen.
    pub fn screen_sources(&self) -> Result<Vec<screen::ScreenSource>, OpenError> {
        self.capture().sources().map_err(screen_refused)
    }

    /// Shares the screen or window `source_id` of `screenSources` in the call `call_id`, which was taken: its pictures go
    /// on the call's video track in place of the camera's, without a new offer and answer. What was shared before stops.
    /// `Call` with `notFound` for a call that is over, `wrongState` for one that was not taken yet, `noScreenAccess` and
    /// `screenUnavailable` as `screen_sources`, and `screenUnavailable` for a source that is gone.
    pub fn share_screen(
        &self,
        call_id: &str,
        source_id: &str,
    ) -> Result<screen::ScreenShare, OpenError> {
        self.taken(call_id)?;
        let capture = self.capture();
        let source = capture
            .sources()
            .map_err(screen_refused)?
            .into_iter()
            .find(|source| source.id == source_id)
            .ok_or_else(|| refused(CallProblem::ScreenUnavailable))?;
        self.inner.end_sharing(None);
        let weak = Arc::downgrade(&self.inner);
        let id = call_id.to_owned();
        let sink: screen::ScreenSink = Box::new(move |picture| {
            let Some(inner) = weak.upgrade() else {
                return;
            };
            match picture {
                Ok(picture) => {
                    for session in inner.sessions_of(&id) {
                        if let Err(why) = session.send_video(&picture) {
                            log::warn!("a picture of the screen was not sent: {why}");
                        }
                    }
                }
                Err(why) => {
                    log::info!("sharing the screen stopped: {why}");
                    if inner.end_sharing(Some(&id)) {
                        inner.restore_camera(&id);
                    }
                }
            }
        });
        let stop = capture.start(&source, sink).map_err(screen_refused)?;
        *self.inner.sharing() = Some(Sharing {
            call_id: call_id.to_owned(),
            _stop: stop,
        });
        // The call may have ended meanwhile, before the list's follower could stop the capture.
        if self.taken(call_id).is_err() {
            self.inner.end_sharing(Some(call_id));
            return Err(refused(CallProblem::NotFound));
        }
        for session in self.inner.sessions_of(call_id) {
            if let Err(why) = session.set_camera(true) {
                log::warn!("the video track could not carry the screen: {why}");
            }
        }
        let share = screen::ScreenShare {
            call_id: call_id.to_owned(),
            source,
        };
        self.inner.show_screen(Some(share.clone()));
        Ok(share)
    }

    /// Stops sharing the screen in the live call `call_id`: the camera's pictures go again if it is on. Nothing happens
    /// when nothing is shared. `Call` with `notFound` for a call that is over.
    pub fn stop_screen(&self, call_id: &str) -> Result<(), OpenError> {
        if !self.inner.machine().is_live(call_id) {
            return Err(refused(CallProblem::NotFound));
        }
        if self.inner.end_sharing(Some(call_id)) {
            self.inner.restore_camera(call_id);
        }
        Ok(())
    }

    /// The live call `call_id` once it was taken; `notFound` when it is over, `wrongState` while it rings.
    fn taken(&self, call_id: &str) -> Result<(), OpenError> {
        if !self.inner.machine().is_live(call_id) {
            return Err(refused(CallProblem::NotFound));
        }
        let list = self.inner.changes.borrow();
        if list
            .calls
            .iter()
            .any(|call| call.call_id == call_id && call.state == CallState::Connecting)
        {
            Ok(())
        } else {
            Err(refused(CallProblem::WrongState))
        }
    }

    /// Turns the microphone of the live call `call_id` off (silence goes instead) or on again. A call that is not
    /// connected yet starts so.
    pub fn set_muted(&self, call_id: &str, muted: bool) -> Result<(), OpenError> {
        if !self.inner.machine().is_live(call_id) {
            return Err(refused(CallProblem::NotFound));
        }
        let wanted = muted.then(|| call_id.to_owned());
        self.inner.muted.send_if_modified(|now| {
            let changed = *now != wanted;
            *now = wanted;
            changed
        });
        for session in self.inner.sessions_of(call_id) {
            session.set_muted(muted);
        }
        Ok(())
    }

    /// The live call whose microphone is off, whenever that changes.
    pub fn muted_changes(&self) -> watch::Receiver<Option<String>> {
        self.inner.muted.subscribe()
    }

    /// Whether `call_id` is a call this account is in or that rings here: not over, and not one it can only join.
    pub fn is_live(&self, call_id: &str) -> bool {
        self.inner.machine().is_live(call_id)
    }

    /// Turns the camera of the live call `call_id` on (its pictures go to the others) or off (nothing goes). A call
    /// that is not connected yet starts so; every call starts with it off.
    pub fn set_camera(&self, call_id: &str, on: bool) -> Result<(), OpenError> {
        if !self.inner.machine().is_live(call_id) {
            return Err(refused(CallProblem::NotFound));
        }
        *self.inner.camera() = on.then(|| call_id.to_owned());
        // While the screen is shared the track carries it; the camera's switch counts again once sharing stops.
        if self.inner.sharing_call().as_deref() == Some(call_id) {
            return Ok(());
        }
        for session in self.inner.sessions_of(call_id) {
            if let Err(why) = session.set_camera(on) {
                log::warn!("the camera could not be turned on or off: {why}");
            }
        }
        Ok(())
    }

    /// What arrived so far on the connections of the call `call_id`, while it has some: the frames of all of them, and
    /// the loudest. `None` without a connection.
    pub async fn media_stats(&self, call_id: &str) -> Option<MediaStats> {
        let sessions = self.inner.sessions_of(call_id);
        if sessions.is_empty() {
            return None;
        }
        let mut total = MediaStats {
            audio_level_dbfs: f64::NEG_INFINITY,
            ..MediaStats::default()
        };
        for session in sessions {
            let stats = session.stats().await;
            total.audio_frames_received += stats.audio_frames_received;
            total.video_frames_received += stats.video_frames_received;
            total.audio_level_dbfs = total.audio_level_dbfs.max(stats.audio_level_dbfs);
        }
        Some(total)
    }

    /// What arrived so far from `peer` in the call `call_id`, while there is a connection with them.
    pub async fn media_stats_from(&self, call_id: &str, peer: &str) -> Option<MediaStats> {
        let session = self.inner.session_with(call_id, peer)?;
        Some(session.stats().await)
    }

    /// Sends a picture of the camera, a JPEG as the web view takes it, in the live call `call_id`. A picture before the
    /// call is connected, or while the camera is off, goes nowhere. `Call` with `notFound` for a call that is over, and
    /// `badPicture` for what is not a JPEG of at most 1280×720.
    pub fn send_video(&self, call_id: &str, jpeg: &[u8]) -> Result<(), OpenError> {
        if !self.inner.machine().is_live(call_id) {
            return Err(refused(CallProblem::NotFound));
        }
        let picture = video::I420::from_jpeg(jpeg).map_err(|why| {
            log::warn!("a picture of the camera was refused: {why}");
            refused(CallProblem::BadPicture)
        })?;
        // While the screen is shared, its pictures take the camera's place.
        if self.inner.sharing_call().as_deref() == Some(call_id) {
            return Ok(());
        }
        for session in self.inner.sessions_of(call_id) {
            if let Err(why) = session.send_video(&picture) {
                log::warn!("a picture of the camera was not sent: {why}");
            }
        }
        Ok(())
    }

    /// The latest picture of each of the others' cameras, as they change; empty while no call is connected.
    pub fn pictures(&self) -> watch::Receiver<RemotePictures> {
        self.inner.pictures.subscribe()
    }

    /// The account whose calls these are: its reference in MDK's calls, and its key (lowercase hex).
    pub fn account(&self) -> (String, String) {
        (
            self.inner.account_ref.clone(),
            self.inner.machine().me().to_owned(),
        )
    }

    /// The calls as they now are.
    pub fn calls(&self) -> CallList {
        self.inner.changes.borrow().clone()
    }

    /// Every change of the calls, the latest first.
    pub fn changes(&self) -> watch::Receiver<CallList> {
        self.inner.changes.subscribe()
    }

    /// A number that goes up whenever a call signal of the account was stored, sent from here or received: the call log
    /// has changed.
    pub fn log_changes(&self) -> watch::Receiver<u64> {
        self.inner.log.subscribe()
    }

    /// The page `query` asks for of the call log, of every chat or of one, read from the signals MDK keeps.
    pub async fn log_page(
        &self,
        query: history::CallLogQuery,
    ) -> Result<history::CallLogPage, OpenError> {
        let lease = self.inner.runtime.lease()?;
        let runtime = lease.runtime.clone();
        let account_ref = self.inner.account_ref.clone();
        let me = self.inner.machine().me().to_owned();
        let read = tokio::task::spawn_blocking(move || {
            history::read_page(
                |signals| runtime.messages_with_query(&account_ref, signals),
                &me,
                &query,
            )
        });
        let page = read.await.map_err(|_| CommandError::Runtime {
            details: "the call log's read stopped".to_owned(),
        })??;
        drop(lease);
        Ok(page)
    }

    /// Rings the other members of the chat `group_id_hex`: the other person of a chat of two, or a group, where up to
    /// `machine::MAX_IN_CALL` can be in the call. Answers once the invite was published; when it could not be, the call
    /// has ended with `publish_failed`. `Call` `notOneToOne` in a chat without anyone else.
    pub async fn start_call(&self, group_id_hex: &str, video: bool) -> Result<Call, OpenError> {
        let group_id_hex = group_id_hex.to_ascii_lowercase();
        crate::ids::group_id_from_hex(&group_id_hex)?;
        let others = self.inner.others(&group_id_hex).await?;
        if others.is_empty() {
            return Err(refused(CallProblem::NotOneToOne));
        }
        let others: Vec<&str> = others.iter().map(String::as_str).collect();
        let call_id = signal::new_call_id();
        let mut started = None;
        self.inner
            .change_and_send(|machine| {
                let (call, effects) =
                    machine.start(call_id.clone(), &group_id_hex, &others, video, now_ms())?;
                started = Some(call);
                Ok(effects)
            })
            .await?;
        Ok(started.expect("a started call"))
    }

    /// Takes a call that rings here, or joins a group call that goes on without this account. `Call` `full` when the call
    /// has `machine::MAX_IN_CALL` people in it. When the accept could not be published, the call rings on.
    pub async fn accept_call(&self, call_id: &str) -> Result<(), OpenError> {
        let went = self
            .inner
            .change_and_send(|machine| machine.accept(call_id, now_ms()))
            .await;
        if let Err(OpenError::Command(CommandError::Call { .. })) = &went {
            return went;
        }
        if went.is_err() {
            let mut machine = self.inner.machine();
            if machine.accept_failed(call_id) {
                self.inner.apply(&machine, Effects::changed_only());
            }
        }
        went
    }

    /// Declines a call that rings here. It has ended here before the answer, also when the caller could not be told.
    pub async fn decline_call(&self, call_id: &str) -> Result<(), OpenError> {
        self.inner
            .change_and_send(|machine| machine.decline(call_id, now_ms()))
            .await
    }

    /// Hangs up a live call, ringing or not. It has ended here before the answer, also when the other side could not be
    /// told.
    pub async fn end_call(&self, call_id: &str) -> Result<(), OpenError> {
        self.inner
            .change_and_send(|machine| machine.hang_up(call_id, now_ms()))
            .await
    }

    /// "Ring again" (#1067): rings the members of a group call's chat who are not in it, members added since too, under
    /// the call's id. The chat's members are read first, so that one added a moment ago rings. `Call` `wrongState` unless
    /// this account is in a group call that someone is not in, `full` when four are in it.
    pub async fn ring_again(&self, call_id: &str) -> Result<(), OpenError> {
        let group = self
            .inner
            .machine()
            .calls()
            .into_iter()
            .find(|call| call.call_id == call_id)
            .map(|call| call.group_id_hex);
        if let Some(group) = group {
            self.inner.refresh_members(&group).await;
        }
        self.inner
            .change_and_send(|machine| machine.ring_again(call_id, now_ms()))
            .await
    }

    /// Sends this side's offer, answer or late candidates of an accepted call.
    pub async fn send_call_signal(
        &self,
        call_id: &str,
        signal: CallSignal,
    ) -> Result<(), OpenError> {
        self.inner
            .change_and_send(|machine| machine.media(call_id, signal.into(), now_ms()))
            .await
    }
}

impl Drop for CallService {
    fn drop(&mut self) {
        self.stop();
    }
}

fn bump(log: &watch::Sender<u64>) {
    log.send_modify(|count| *count = count.wrapping_add(1));
}

/// The call signal in `event`, if it is one received by `account`.
fn call_signal(event: &MarmotAppEvent, account: &str) -> Option<Heard> {
    let MarmotAppEvent::MessageReceived(received) = event else {
        return None;
    };
    let message = &received.message;
    if !received.account_id_hex.eq_ignore_ascii_case(account) || !is_call_signal(message.kind) {
        return None;
    }
    Some(Heard::Signal {
        group_id_hex: hex::encode(message.group_id.as_slice()),
        sender: message.sender.to_ascii_lowercase(),
        content: message.plaintext.clone(),
    })
}

/// The chat whose members may have changed for `account`, if `event` says so: a commit came in, or the group's state
/// changed (someone was added or removed, or this account was).
fn members_changed(event: &MarmotAppEvent, account: &str) -> Option<Heard> {
    let (event_account, group_id) = match event {
        MarmotAppEvent::GroupStateUpdated {
            account_id_hex,
            group_id,
            ..
        } => (account_id_hex, group_id),
        MarmotAppEvent::GroupEvent(raised) => match &raised.event {
            GroupEvent::EpochChanged { group_id, .. }
            | GroupEvent::GroupStateChanged { group_id, .. } => (&raised.account_id_hex, group_id),
            _ => return None,
        },
        _ => return None,
    };
    event_account
        .eq_ignore_ascii_case(account)
        .then(|| Heard::Members {
            group_id_hex: hex::encode(group_id.as_slice()),
        })
}

/// The scope's calls, once something asked for them.
#[derive(Default)]
pub(crate) struct CallSlot(OnceLock<Arc<CallService>>);

/// What follows each account's calls once they start, and what stops following them when the scope ends.
type Attach = Box<dyn Fn(&Arc<CallService>) -> Box<dyn FnOnce() + Send> + Send + Sync>;

/// What follows the calls: the phone's own call screen (`plugins/call.rs`, on phones only), and the notifications of
/// missed calls (`notify::calls`, everywhere).
static ATTACHED: std::sync::RwLock<Vec<Attach>> = std::sync::RwLock::new(Vec::new());

/// From now on, `attach` follows the calls of every account as they start; what it answers runs when the scope ends.
pub(crate) fn on_service_started(
    attach: impl Fn(&Arc<CallService>) -> Box<dyn FnOnce() + Send> + Send + Sync + 'static,
) {
    ATTACHED
        .write()
        .unwrap_or_else(PoisonError::into_inner)
        .push(Box::new(attach));
}

/// The calls of the account of `scope`, started on first use, and stopped with the scope.
pub(crate) fn service(scope: &AccountScope, runtime: &AppRuntime) -> Arc<CallService> {
    let slot = &scope.calls().0;
    if let Some(service) = slot.get() {
        return Arc::clone(service);
    }
    let account = scope.account();
    let started = Arc::new(CallService::start_with_media(
        runtime.clone(),
        &account.account_ref,
        &account.account_id_hex,
        media::default_engine(),
    ));
    match slot.set(Arc::clone(&started)) {
        Ok(()) => {
            let weak = Arc::downgrade(&started);
            scope.add_cancellation(move || {
                if let Some(service) = weak.upgrade() {
                    service.stop();
                }
            });
            for attach in ATTACHED
                .read()
                .unwrap_or_else(PoisonError::into_inner)
                .iter()
            {
                scope.add_cancellation(attach(&started));
            }
            started
        }
        // Another command started it first: this one stops as it is dropped.
        Err(_) => Arc::clone(slot.get().expect("set")),
    }
}

/// That the call log changed: read its pages again. The number only goes up while the subscription is open.
#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallLogRevision {
    pub revision: u32,
}
redact!(CallLogRevision);

impl CallLogRevision {
    pub(crate) fn of(count: u64) -> Self {
        Self {
            revision: (count & u64::from(u32::MAX)) as u32,
        }
    }
}

/// The call log's changes as a subscription's source: one update whenever signals were stored, however many.
pub(crate) struct CallLogChanges(pub(crate) watch::Receiver<u64>);

impl SubscriptionSource for CallLogChanges {
    type Item = CallLogRevision;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<CallLogRevision> {
        match self.0.changed().await {
            Ok(()) => Received::Item(CallLogRevision::of(*self.0.borrow_and_update())),
            Err(_) => Received::Ended(None),
        }
    }
}

/// At most this many pictures a second of each of the others go to the web view; the engine's others are left out.
pub const PICTURES_PER_SECOND: u64 = 15;

/// A picture of one of the others' cameras, for the web view.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CallPicture {
    pub call_id: String,
    /// Whose camera it is.
    pub account_id_hex: String,
    pub width: u32,
    pub height: u32,
    /// The picture as a JPEG, in base64.
    pub jpeg_base64: String,
}
redact!(CallPicture);

/// The others' cameras in the call `call_id` as a subscription's source: the latest picture of each, at most
/// `PICTURES_PER_SECOND` a second each, as a JPEG, one of them after the other. Quiet while their cameras are off.
pub(crate) struct CallPictures {
    pub(crate) pictures: watch::Receiver<RemotePictures>,
    pub(crate) call_id: String,
    /// Of each of the others, the last picture sent and when.
    pub(crate) sent: HashMap<String, (u64, tokio::time::Instant)>,
}

impl CallPictures {
    pub(crate) fn new(pictures: watch::Receiver<RemotePictures>, call_id: String) -> Self {
        Self {
            pictures,
            call_id,
            sent: HashMap::new(),
        }
    }

    /// The picture to send now: a new one of the account that waited longest, or when the next one may go.
    fn next(&self) -> Result<RemotePicture, Option<tokio::time::Instant>> {
        let now = tokio::time::Instant::now();
        let gap = Duration::from_millis(1000 / PICTURES_PER_SECOND);
        let mut ready: Option<(Option<tokio::time::Instant>, &RemotePicture)> = None;
        let mut later: Option<tokio::time::Instant> = None;
        let pictures = self.pictures.borrow();
        for picture in pictures.values() {
            if picture.call_id != self.call_id {
                continue;
            }
            let last = self.sent.get(&picture.account_id_hex);
            if last.is_some_and(|(seq, _)| *seq >= picture.seq) {
                continue;
            }
            let at = last.map(|(_, at)| *at);
            match at.map(|at| at + gap) {
                Some(next) if next > now => later = Some(later.map_or(next, |l| l.min(next))),
                _ if ready.is_none_or(|(waited, _)| at < waited) => ready = Some((at, picture)),
                _ => {}
            }
        }
        ready.map(|(_, picture)| picture.clone()).ok_or(later)
    }
}

impl SubscriptionSource for CallPictures {
    type Item = Option<CallPicture>;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Option<CallPicture>> {
        use base64::Engine as _;
        loop {
            // Seen before it is read: a picture that comes after this wakes the wait below.
            self.pictures.borrow_and_update();
            let RemotePicture {
                call_id,
                account_id_hex,
                picture,
                seq,
            } = match self.next() {
                Ok(picture) => picture,
                Err(later) => {
                    let changed = self.pictures.changed();
                    match later {
                        Some(at) => {
                            tokio::select! {
                                changed = changed => if changed.is_err() { return Received::Ended(None) },
                                () = tokio::time::sleep_until(at) => {}
                            }
                        }
                        None => {
                            if changed.await.is_err() {
                                return Received::Ended(None);
                            }
                        }
                    }
                    continue;
                }
            };
            self.sent
                .insert(account_id_hex.clone(), (seq, tokio::time::Instant::now()));
            let encoded = tokio::task::spawn_blocking(move || {
                picture.to_jpeg().map(|jpeg| CallPicture {
                    call_id,
                    account_id_hex,
                    width: picture.width,
                    height: picture.height,
                    jpeg_base64: base64::engine::general_purpose::STANDARD.encode(jpeg),
                })
            })
            .await;
            match encoded {
                Ok(Ok(picture)) => return Received::Item(Some(picture)),
                Ok(Err(why)) => log::warn!("a picture of the others was not shown: {why}"),
                Err(_) => return Received::Ended(None),
            }
        }
    }
}

/// The calls as a subscription's source: the latest list, whenever it changed.
pub(crate) struct CallChanges(pub(crate) watch::Receiver<CallList>);

impl SubscriptionSource for CallChanges {
    type Item = CallList;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<CallList> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}
