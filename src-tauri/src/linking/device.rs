// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source for the handover: White Noise has no keyless linking. Built from docs/device-linking-protocol.md
// sections 6.2, 6.4 to 6.8, 6.15 and 7, and docs/spikes/474-join-by-scan.md. The device-group step drives MDK v0.19.0's own pairing as
// crates/marmot-uniffi/src/commands/device_link.rs offers it (start, confirm the match, link), and as
// whitenoise-mac/whitenoise-mac/Features/Devices/DeviceLinkingViewModel.swift (startLink) calls it.
//! Linking by code, flows A and B, on both devices: what the screens show, and the steps from the code to a linked
//! device.
//!
//! Flow B (6.3, 6.4): the old device shows a code that renews every two minutes until the new device scans it; the new
//! device then shows three emoji, and the old one three rows. Only the right row, then the device's authentication,
//! sends the key; any other row or "None of these" ends both. From there both flows go the same way.
//!
//! Flow A. On the new device (Target): a code that renews every two minutes, "Waiting for your other device…", "Sign in as …?",
//! the sign-in with the key as the pasted-key path does it, and MDK's pairing with its emoji compared over the
//! handover channel. On the old device (Source): the scanned code, the approval, the key sent sealed, and MDK's link of
//! the device whose emoji the channel vouched for.
//!
//! A join (spike #474, docs/device-linking-protocol.md 6.15): a new device that already signed in with the key opens
//! either flow with S6, the old device answers S8 at once and S7 after its user approved, no key moves, and the devices
//! go straight to MDK's pairing.
//!
//! No flow falls back to the user's comparison of MDK's emoji (spike #474, card 2): when another device of the profile
//! answers first, the new device asks again on the same channel, three times at most; when the devices cannot check
//! each other, the link ends.
//!
//! One link at a time on a device: starting one ends the one before.

use std::{
    future::Future,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use marmot_app as app;
use nostr::prelude::{Keys, SecretKey, ToBech32};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{Manager, Runtime};
use tauri_specta::Event;
use tokio::sync::{mpsc, watch};
use zeroize::Zeroizing;

use super::{
    Purpose, Role,
    flow_a::{self, Channel, FlowError, Showing, ShownCode},
    flow_b::{self, ShowingSource},
    frame::{
        AbortReason, Frame, Go, Greeting, Hello, Identity, Join, MAX_DEVICE_NAME_BYTES,
        MAX_LABEL_BYTES,
    },
    limits::{self, HourlyLimit, LiveSession, LiveSessions},
    qr::{MAX_RELAY_HINTS, QrCode, QrError, valid_hint},
    session::{SdkRelays, SessionError, rendezvous_relays},
};
use crate::{
    accounts::{self, Accounts},
    ipc::{U64Text, redact},
    onboarding,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// How often MDK's pairing is read again while a step waits for it. Its own events would do; reading is simpler and
/// each read also drives the pairing.
const POLL: Duration = Duration::from_millis(250);

/// Why a link by code ended. Nothing was shared, unless the reason says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CodeLinkEndReason {
    /// The user cancelled here.
    Cancelled,
    /// The other device cancelled, or its user said no.
    CancelledElsewhere,
    /// "Sign in as …?" was answered "No, stop" on the new device.
    Declined,
    /// A limit of 6.8 ran out.
    TimedOut,
    /// The scanned code had no answer within ten seconds: scan again (section 7).
    NoAnswer,
    /// Two devices answered the same code.
    TwoAnswers,
    /// Flow B: the user tapped another row or "None of these" on the old device (6.4). Nothing was shared.
    NotMatched,
    /// Not a linking code.
    NotACode,
    /// A linking code that is damaged, or of a later version.
    DamagedCode,
    /// A code shown by a device of this one's own role: two new devices, or two old ones.
    SameRole,
    /// Ten links in the last hour on this device.
    RateLimited,
    /// The account signs with a remote signer: there is no key to send.
    RemoteSigner,
    /// No relay could be reached: no network.
    Unreachable,
    /// Relays answered, but each refused the link's events: the network is there, no relay would carry it (#463).
    RelaysRefused,
    /// Another link started on this device.
    Replaced,
    /// The key arrived and this device is signed in, but MDK did not link it. It can be linked again from the devices
    /// page, as after any sign-in.
    LinkFailed,
    /// New device: signed in with the key, but the account's setup needs the user before MDK can link it. Finish the
    /// setup, then link from the devices page. (The old device ends with `linkFailed` then.)
    SetupNeeded,
    /// Anything else, including a key that did not install. Nothing was shared.
    Failed,
    /// A join: the new device is signed in to another profile than the one open on the old device. Nothing was shared.
    OtherProfile,
    /// Another device of the profile answered the new device's request first, three times in a row, so the old device
    /// could not check it. Nothing was linked: close the app on the other devices and try again.
    AnsweredElsewhere,
    /// A join, on the new device: the old device runs an older version, which does not know joins. Update it and try
    /// again. (The old device ends `timedOut`.)
    OtherDeviceOutdated,
    /// The devices could not check MDK's pairing with each other (the emoji differ, no request came, or two were live
    /// at once), so nothing was linked. If it repeats, someone else may hold the profile key. After the key moved, the
    /// new device stays signed in and can be linked by code again.
    NotVerified,
}

/// Where a link by code stands, on this device.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CodeLinkState {
    /// No link by code.
    Idle,
    /// The code to show: on the new device in flow A, on the old one in flow B. Secret: it is drawn as a QR code and
    /// never logged. A new one comes before `expiresAt` (Unix seconds).
    ShowingCode {
        code: String,
        #[specta(type = u32)]
        expires_at: u64,
    },
    /// New device: the other device scanned the code; its user is asked to approve.
    WaitingForApproval,
    /// New device, flow B: "Tap these on your other device." The three emoji, each with its name, until the key
    /// arrives or the link ends (6.4).
    CheckEmoji {
        emoji: Vec<CodeLinkEmoji>,
    },
    /// Old device, flow B: "Link …?" with three rows of three emoji and "None of these" (6.4). One row is the new
    /// device's; which one is not told. The device name is the new device's claim. `join`: the new device already
    /// signed in with the key and asks only to be linked; no key is sent (spike #474).
    PickRow {
        device_name: String,
        platform: String,
        account_id_hex: String,
        rows: Vec<Vec<CodeLinkEmoji>>,
        join: bool,
    },
    /// New device: the key arrived. Ask "Sign in as …?" before anything is stored (6.4). The name and picture are the
    /// other device's claims.
    ConfirmSignIn {
        account_id_hex: String,
        npub: String,
        display_name: String,
        picture: String,
    },
    /// New device: signing in with the key.
    SigningIn,
    /// The devices are setting up the channel: on the old device after it scanned (flow A) or its code was scanned
    /// (flow B; the code is used up and leaves the screen), on the new device after it scanned (flow B).
    Connecting,
    /// Old device: ask "Link this device to …'s account?" (6.6). The device name is the new device's claim. `join` as
    /// for `pickRow`.
    Approve {
        device_name: String,
        platform: String,
        account_id_hex: String,
        join: bool,
    },
    /// Old device: approved; the key is on its way.
    Sending,
    /// Both: the key moved, or in a join the old device said go; MDK's pairing runs and the devices compare its emoji
    /// themselves. The user never compares them: where the devices cannot, the link ends (spike #474, section 2).
    Linking {
        account_id_hex: String,
    },
    /// Both: linked.
    Linked {
        account_id_hex: String,
    },
    Ended {
        reason: CodeLinkEndReason,
    },
}
redact!(CodeLinkState);

/// One emoji of flow B's check, from Matrix's table that MDK's pairing uses, with its name for screen readers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CodeLinkEmoji {
    pub emoji: String,
    pub description: String,
}

/// The emoji of three numbers of Matrix's table.
fn emoji_of(numbers: &[u8; 3]) -> Vec<CodeLinkEmoji> {
    numbers
        .iter()
        .map(|number| {
            let entry = &marmot_pairing::SAS_EMOJI[usize::from(*number & 0x3f)];
            CodeLinkEmoji {
                emoji: entry.emoji.to_owned(),
                description: entry.description.to_owned(),
            }
        })
        .collect()
}

/// Flow B's rows on the old device: where the right one is, and whether the user picked it.
#[derive(Debug)]
struct RowAnswer {
    generation: u64,
    right: usize,
    picked: bool,
}

/// A link by code changed. `codeLinkState` reads the same.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct CodeLinkChanged {
    pub state: CodeLinkState,
}
redact!(CodeLinkChanged);

/// What the user does while a link runs.
#[derive(Debug)]
enum Action {
    Cancel,
    /// Old device: approved, after the device's authentication (in flow B, after the right row).
    Approve,
    /// Old device, flow B: another row or "None of these".
    NotMatched,
    /// New device: "Sign in as …?" answered.
    SignIn(bool),
}

pub(crate) type Notify = Arc<dyn Fn(CodeLinkState) + Send + Sync>;

/// The app's links by code: one at a time, and at most ten an hour on the old device.
pub struct CodeLinks {
    state: watch::Sender<CodeLinkState>,
    notify: Notify,
    live_sessions: LiveSessions,
    hourly: HourlyLimit,
    /// The actions of the link that runs.
    live: Mutex<Option<mpsc::UnboundedSender<Action>>>,
    generation: Mutex<u64>,
    /// Flow B on the old device: the right row, kept from the screens.
    rows: Mutex<Option<RowAnswer>>,
    /// How often a link here read the profile key to send it (S2). A join never does.
    key_reads: AtomicUsize,
}

impl CodeLinks {
    pub(crate) fn new(notify: Notify) -> Self {
        Self {
            state: watch::channel(CodeLinkState::Idle).0,
            notify,
            live_sessions: LiveSessions::default(),
            hourly: HourlyLimit::default(),
            live: Mutex::new(None),
            generation: Mutex::new(0),
            rows: Mutex::new(None),
            key_reads: AtomicUsize::new(0),
        }
    }

    /// How often a link on this device read the profile key to send it.
    pub fn key_reads(&self) -> usize {
        self.key_reads.load(Ordering::Relaxed)
    }

    fn generation(&self) -> u64 {
        *self
            .generation
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    pub fn state(&self) -> CodeLinkState {
        self.state.borrow().clone()
    }

    fn set(&self, generation: u64, state: CodeLinkState) {
        if *self
            .generation
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            != generation
        {
            return;
        }
        if self.state.send_replace(state.clone()) != state {
            (self.notify)(state);
        }
    }

    /// A new link: the one before ends. Answers its generation, its place as the live session and its actions.
    fn begin(&self) -> (u64, LiveSession, mpsc::UnboundedReceiver<Action>) {
        let live = self.live_sessions.begin();
        let (actions, received) = mpsc::unbounded_channel();
        let generation = {
            let mut current = self
                .generation
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            *current += 1;
            *current
        };
        *self.live.lock().unwrap_or_else(PoisonError::into_inner) = Some(actions);
        (generation, live, received)
    }

    fn act(&self, action: Action) -> bool {
        let live = self.live.lock().unwrap_or_else(PoisonError::into_inner);
        live.as_ref()
            .is_some_and(|actions| actions.send(action).is_ok())
    }

    /// Resolves once the state is one `done` accepts, and answers it.
    async fn until(&self, done: impl Fn(&CodeLinkState) -> bool) -> CodeLinkState {
        let mut changes = self.state.subscribe();
        let state = changes
            .wait_for(|state| done(state))
            .await
            .map(|state| state.clone());
        state.unwrap_or_else(|_| self.state())
    }

    /// Ends the link that runs, if any. The other device is told.
    pub fn cancel(&self) -> bool {
        self.act(Action::Cancel)
    }

    /// Old device: the user approved, and proved who they are where the device can ask. In flow B only after the right
    /// row was picked (`pick_row`).
    pub fn approve(&self) -> bool {
        match self.state() {
            CodeLinkState::Approve { .. } => self.act(Action::Approve),
            CodeLinkState::PickRow { .. } => {
                let generation = self.generation();
                let picked = self
                    .rows
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .as_ref()
                    .is_some_and(|answer| answer.generation == generation && answer.picked);
                picked && self.act(Action::Approve)
            }
            _ => false,
        }
    }

    /// Old device, flow B: the row the user tapped, from the top; None for "None of these". True for the right row,
    /// which goes on to the device's authentication and `approve`. Any other answer ends the link at once, and the new
    /// device is told (6.4). None when no rows are shown.
    pub fn pick_row(&self, row: Option<u32>) -> Option<bool> {
        if !matches!(self.state(), CodeLinkState::PickRow { .. }) {
            return None;
        }
        let generation = self.generation();
        let right = {
            let mut rows = self.rows.lock().unwrap_or_else(PoisonError::into_inner);
            let answer = rows
                .as_mut()
                .filter(|answer| answer.generation == generation)?;
            let right = row.and_then(|row| usize::try_from(row).ok()) == Some(answer.right);
            answer.picked = right;
            right
        };
        if !right {
            self.act(Action::NotMatched);
        }
        Some(right)
    }

    /// New device: the answer to "Sign in as …?".
    pub fn answer_sign_in(&self, accept: bool) -> bool {
        matches!(self.state(), CodeLinkState::ConfirmSignIn { .. })
            && self.act(Action::SignIn(accept))
    }

    /// New device: shows a code, and renews it every two minutes until the other device scans it. Answers once the
    /// first code can be shown, or why not.
    pub async fn show_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        device_name: String,
        platform: String,
    ) -> CodeLinkState {
        self.show_target_code(handle, hello(&device_name, &platform), None)
            .await
    }

    /// New device, signed in with the profile key and not linked (a join, spike #474): shows a code for the old device
    /// to scan, for the account of `scope_id`, as `show_code` does. The old device sends no key: once its user approved,
    /// this device asks MDK to be linked and the devices compare MDK's emoji themselves. Never `confirmSignIn`.
    pub async fn show_join_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        scope_id: U64Text,
        device_name: String,
        platform: String,
    ) -> Result<CodeLinkState, OpenError> {
        let joiner = Joiner::of_scope(&handle, scope_id)?;
        Ok(self
            .show_target_code(handle, hello(&device_name, &platform), Some(joiner))
            .await)
    }

    async fn show_target_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        hello: Hello,
        joiner: Option<Joiner>,
    ) -> CodeLinkState {
        let (generation, live, actions) = self.begin();
        self.set(generation, CodeLinkState::Idle);
        let links = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut run = Run {
                links: links.clone(),
                generation,
                live,
                actions,
            };
            let end = match target(&handle, &mut run, hello, joiner).await {
                Ok(state) => state,
                Err(reason) => CodeLinkState::Ended { reason },
            };
            links.set(generation, end);
        });
        self.until(|state| {
            matches!(
                state,
                CodeLinkState::ShowingCode { .. } | CodeLinkState::Ended { .. }
            )
        })
        .await
    }

    /// Old device: the code the camera read, for the account of `scope_id`. Answers once the user can be asked to
    /// approve, or why not. Codes from anywhere but the live camera are for the screens to refuse (6.6).
    pub async fn scan_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        scope_id: U64Text,
        text: String,
    ) -> Result<CodeLinkState, OpenError> {
        let text = Zeroizing::new(text);
        let account = {
            let session = handle.state::<SessionState>();
            session.scope(scope_id.into())?.account().clone()
        };
        let code = match QrCode::parse_for(Role::Source, &text) {
            Ok(code) => code,
            Err(error) => {
                // Nothing started: the link that runs, if any, goes on.
                return Ok(CodeLinkState::Ended {
                    reason: code_error(error),
                });
            }
        };
        drop(text);
        let (generation, live, actions) = self.begin();
        if !self.hourly.try_start(tokio::time::Instant::now()) {
            let ended = CodeLinkState::Ended {
                reason: CodeLinkEndReason::RateLimited,
            };
            self.set(generation, ended.clone());
            return Ok(ended);
        }
        self.set(generation, CodeLinkState::Connecting);
        let links = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut run = Run {
                links: links.clone(),
                generation,
                live,
                actions,
            };
            let end = match source(&handle, &mut run, code, account).await {
                Ok(state) => state,
                Err(reason) => CodeLinkState::Ended { reason },
            };
            links.set(generation, end);
        });
        Ok(self
            .until(|state| {
                matches!(
                    state,
                    CodeLinkState::Approve { .. } | CodeLinkState::Ended { .. }
                )
            })
            .await)
    }

    /// Old device, flow B: shows a code for the new device to scan, for the account of `scope_id`, a new one every two
    /// minutes until one is scanned. Answers once the first code can be shown, or why not. Counts towards the ten links
    /// an hour. An account that signs elsewhere shows a code too: it has no key to send (6.5), so it ends a session whose
    /// new device asks for the key (S1) as `remoteSigner`, and links one that already has it (S6, spike #474).
    pub async fn show_source_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        scope_id: U64Text,
    ) -> Result<CodeLinkState, OpenError> {
        let account = {
            let session = handle.state::<SessionState>();
            session.scope(scope_id.into())?.account().clone()
        };
        let (generation, live, actions) = self.begin();
        if !self.hourly.try_start(tokio::time::Instant::now()) {
            let ended = CodeLinkState::Ended {
                reason: CodeLinkEndReason::RateLimited,
            };
            self.set(generation, ended.clone());
            return Ok(ended);
        }
        self.set(generation, CodeLinkState::Idle);
        let links = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut run = Run {
                links: links.clone(),
                generation,
                live,
                actions,
            };
            let end = match source_shows(&handle, &mut run, account).await {
                Ok(state) => state,
                Err(reason) => CodeLinkState::Ended { reason },
            };
            links.set(generation, end);
        });
        Ok(self
            .until(|state| {
                matches!(
                    state,
                    CodeLinkState::ShowingCode { .. } | CodeLinkState::Ended { .. }
                )
            })
            .await)
    }

    /// New device, flow B: the code the camera read on the old device's screen. `device_name` and `platform` as for
    /// `show_code`. Answers once the three emoji can be shown, or why not.
    pub async fn scan_source_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        text: String,
        device_name: String,
        platform: String,
    ) -> CodeLinkState {
        self.scan_as_target(handle, text, hello(&device_name, &platform), None)
            .await
    }

    /// New device, signed in with the profile key and not linked (a join, spike #474), flow B: the code the camera read
    /// on the old device's screen, for the account of `scope_id`. As `scan_source_code`, except that no key comes: once
    /// the old device's user picked the right row and approved, this device asks MDK to be linked.
    pub async fn scan_join_code<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        scope_id: U64Text,
        text: String,
        device_name: String,
        platform: String,
    ) -> Result<CodeLinkState, OpenError> {
        let joiner = Joiner::of_scope(&handle, scope_id)?;
        Ok(self
            .scan_as_target(handle, text, hello(&device_name, &platform), Some(joiner))
            .await)
    }

    async fn scan_as_target<R: Runtime>(
        self: &Arc<Self>,
        handle: tauri::AppHandle<R>,
        text: String,
        hello: Hello,
        joiner: Option<Joiner>,
    ) -> CodeLinkState {
        let text = Zeroizing::new(text);
        let code = match QrCode::parse_for(Role::Target, &text) {
            Ok(code) => code,
            // Nothing started: the link that runs, if any, goes on.
            Err(error) => {
                return CodeLinkState::Ended {
                    reason: code_error(error),
                };
            }
        };
        drop(text);
        let (generation, live, actions) = self.begin();
        self.set(generation, CodeLinkState::Connecting);
        let links = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut run = Run {
                links: links.clone(),
                generation,
                live,
                actions,
            };
            let end = match target_scans(&handle, &mut run, code, hello, joiner).await {
                Ok(state) => state,
                Err(reason) => CodeLinkState::Ended { reason },
            };
            links.set(generation, end);
        });
        self.until(|state| {
            matches!(
                state,
                CodeLinkState::CheckEmoji { .. } | CodeLinkState::Ended { .. }
            )
        })
        .await
    }

    fn set_rows(&self, generation: u64, right: usize) {
        *self.rows.lock().unwrap_or_else(PoisonError::into_inner) = Some(RowAnswer {
            generation,
            right,
            picked: false,
        });
    }
}

/// What a scanned text that is not a usable code tells the user.
fn code_error(error: QrError) -> CodeLinkEndReason {
    match error {
        QrError::NotACode => CodeLinkEndReason::NotACode,
        QrError::Malformed => CodeLinkEndReason::DamagedCode,
        QrError::SameRole => CodeLinkEndReason::SameRole,
    }
}

/// S1 Hello: the claims the new device makes about itself, cut to their limits.
fn hello(device_name: &str, platform: &str) -> Hello {
    Hello {
        app_version: clip(env!("CARGO_PKG_VERSION"), MAX_LABEL_BYTES),
        platform: clip(platform, MAX_LABEL_BYTES),
        device_name: clip(device_name.trim(), MAX_DEVICE_NAME_BYTES),
    }
}

/// The profile a new device that signed in with the key asks to be linked to (a join).
struct Joiner {
    account_ref: String,
    account_id_hex: String,
}

impl Joiner {
    fn of_scope<R: Runtime>(
        handle: &tauri::AppHandle<R>,
        scope_id: U64Text,
    ) -> Result<Self, OpenError> {
        let session = handle.state::<SessionState>();
        let account = session.scope(scope_id.into())?.account().clone();
        Ok(Self {
            account_ref: account.account_ref,
            account_id_hex: account.account_id_hex,
        })
    }

    /// The profile's public key, as S6 and S7 carry it.
    fn pubkey(&self) -> Option<[u8; 32]> {
        pubkey_of(&self.account_id_hex)
    }
}

fn pubkey_of(account_id_hex: &str) -> Option<[u8; 32]> {
    hex::decode(account_id_hex).ok()?.try_into().ok()
}

/// The app's links by code, made at the first use (nothing happens at launch), telling the front end of each change.
pub(crate) fn of(app: &tauri::AppHandle) -> Arc<CodeLinks> {
    if let Some(links) = app.try_state::<Arc<CodeLinks>>() {
        return links.inner().clone();
    }
    let handle = app.clone();
    // Two first uses at once: one of them is kept.
    app.manage(Arc::new(CodeLinks::new(Arc::new(move |state| {
        // An emit fails only in an app that is closing.
        let _ = CodeLinkChanged { state }.emit(&handle);
    }))));
    app.state::<Arc<CodeLinks>>().inner().clone()
}

/// At most `max` bytes, cut at a character.
fn clip(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// One link as it runs.
struct Run {
    links: Arc<CodeLinks>,
    generation: u64,
    live: LiveSession,
    actions: mpsc::UnboundedReceiver<Action>,
}

/// What ended a wait for the user.
enum Interrupt {
    Cancelled,
    Replaced,
}

impl From<Interrupt> for CodeLinkEndReason {
    fn from(value: Interrupt) -> Self {
        match value {
            Interrupt::Cancelled => Self::Cancelled,
            Interrupt::Replaced => Self::Replaced,
        }
    }
}

impl Run {
    fn set(&self, state: CodeLinkState) {
        self.links.set(self.generation, state);
    }

    /// Runs `work` until it ends, the user cancels, or another link starts.
    async fn guard<T>(&mut self, work: impl Future<Output = T>) -> Result<T, Interrupt> {
        tokio::select! {
            done = work => Ok(done),
            () = self.live.superseded() => Err(Interrupt::Replaced),
            () = cancelled(&mut self.actions) => Err(Interrupt::Cancelled),
        }
    }
}

/// Resolves when the user cancels. Other actions out of turn are dropped.
async fn cancelled(actions: &mut mpsc::UnboundedReceiver<Action>) {
    while let Some(action) = actions.recv().await {
        if matches!(action, Action::Cancel) {
            return;
        }
    }
    std::future::pending::<()>().await;
}

/// What a user's answer was, or what came instead.
enum Answer<T> {
    User(T),
    Peer(Result<Frame, FlowError>),
    Interrupted(Interrupt),
}

/// Waits for the user's action that `wanted` takes, while the channel goes on: an abort from the other device, two
/// answers or the session's end come first when they happen.
async fn user<T, R: super::session::Relays>(
    run: &mut Run,
    channel: &mut Channel<R>,
    wanted: impl Fn(&Action) -> Option<T>,
) -> Answer<T> {
    let actions = &mut run.actions;
    let wait_user = async {
        loop {
            match actions.recv().await {
                Some(Action::Cancel) | None => return None,
                Some(action) => {
                    if let Some(answer) = wanted(&action) {
                        return Some(answer);
                    }
                }
            }
        }
    };
    tokio::select! {
        answer = wait_user => match answer {
            Some(answer) => Answer::User(answer),
            None => Answer::Interrupted(Interrupt::Cancelled),
        },
        frame = channel.next() => Answer::Peer(frame),
        () = run.live.superseded() => Answer::Interrupted(Interrupt::Replaced),
    }
}

/// What a flow's end says to the user.
fn reason(error: FlowError) -> CodeLinkEndReason {
    match error {
        FlowError::Session(SessionError::Timeout) => CodeLinkEndReason::TimedOut,
        FlowError::Session(SessionError::Unreachable) => CodeLinkEndReason::Unreachable,
        FlowError::Session(SessionError::Refused) => CodeLinkEndReason::RelaysRefused,
        FlowError::NoAnswer => CodeLinkEndReason::NoAnswer,
        FlowError::TwoAnswers => CodeLinkEndReason::TwoAnswers,
        FlowError::Aborted(AbortReason::RemoteSigner) => CodeLinkEndReason::RemoteSigner,
        FlowError::Aborted(AbortReason::Timeout) => CodeLinkEndReason::TimedOut,
        FlowError::Aborted(AbortReason::TwoAnswers) => CodeLinkEndReason::TwoAnswers,
        FlowError::Aborted(AbortReason::NotMatched) => CodeLinkEndReason::NotMatched,
        FlowError::Aborted(AbortReason::Cancelled | AbortReason::Declined) => {
            CodeLinkEndReason::CancelledElsewhere
        }
        FlowError::Aborted(AbortReason::OtherProfile) => CodeLinkEndReason::OtherProfile,
        FlowError::Aborted(AbortReason::AnsweredElsewhere) => CodeLinkEndReason::AnsweredElsewhere,
        FlowError::OldPeer => CodeLinkEndReason::OtherDeviceOutdated,
        _ => CodeLinkEndReason::Failed,
    }
}

/// What to tell the other device when this one ends a channel.
fn abort_reason(reason: CodeLinkEndReason) -> AbortReason {
    match reason {
        CodeLinkEndReason::Cancelled | CodeLinkEndReason::Replaced => AbortReason::Cancelled,
        CodeLinkEndReason::Declined => AbortReason::Declined,
        CodeLinkEndReason::TimedOut => AbortReason::Timeout,
        CodeLinkEndReason::TwoAnswers => AbortReason::TwoAnswers,
        CodeLinkEndReason::NotMatched => AbortReason::NotMatched,
        CodeLinkEndReason::RemoteSigner => AbortReason::RemoteSigner,
        CodeLinkEndReason::OtherProfile => AbortReason::OtherProfile,
        CodeLinkEndReason::AnsweredElsewhere => AbortReason::AnsweredElsewhere,
        CodeLinkEndReason::NotVerified => AbortReason::NotMatched,
        _ => AbortReason::Failed,
    }
}

/// Ends a channel for `reason`, telling the other device, and answers the reason.
async fn end<R: super::session::Relays>(
    channel: Channel<R>,
    reason: CodeLinkEndReason,
) -> CodeLinkEndReason {
    channel.abort(abort_reason(reason)).await;
    reason
}

/// This device's relays for a session, before the code's hints (6.1, 6.14): the rendezvous relays, which carry the
/// handover's kind, then the runtime's, then the account's NIP-65 list on the old device. The White Noise relays and
/// ours refuse kind 24910 (#463), so without the first a link could not get through.
pub(crate) fn own_relays(
    rendezvous: &[String],
    runtime: &[String],
    account: &[String],
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for relay in rendezvous.iter().chain(runtime).chain(account) {
        if !out.contains(relay) {
            out.push(relay.clone());
        }
    }
    out
}

/// What a device that shows a code names in it: its first two rendezvous relays that a code can carry, so a device with
/// another list (another version) listens and speaks where this one does.
pub(crate) fn shown_hints(rendezvous: &[String]) -> Vec<String> {
    rendezvous
        .iter()
        .filter(|relay| valid_hint(relay))
        .take(MAX_RELAY_HINTS)
        .cloned()
        .collect()
}

/// This device's relays for a session, and the hints a code it shows names.
async fn own<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    account: Option<&crate::scope::ScopeAccount>,
) -> Result<(Vec<String>, Vec<String>), CodeLinkEndReason> {
    let runtime = handle.state::<AppRuntime>();
    let lease = runtime.lease().map_err(|_| CodeLinkEndReason::Failed)?;
    let account_relays = match account {
        Some(account) => match accounts::resolve(&lease, &account.account_ref).await {
            Ok(item) => lease
                .app
                .account_relay_list_status(&item.label)
                .map(|lists| lists.nip65.relays)
                .unwrap_or_default(),
            Err(_) => Vec::new(),
        },
        None => Vec::new(),
    };
    Ok((
        own_relays(&lease.rendezvous_relays, &lease.relays, &account_relays),
        shown_hints(&lease.rendezvous_relays),
    ))
}

/// The relays of a session: this device's (`own_relays`) and the code's hints (6.1).
async fn relays<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    account: Option<&crate::scope::ScopeAccount>,
    hints: &[String],
) -> Result<SdkRelays, CodeLinkEndReason> {
    let (own, _) = own(handle, account).await?;
    connect(&own, hints).await
}

async fn connect(own: &[String], hints: &[String]) -> Result<SdkRelays, CodeLinkEndReason> {
    SdkRelays::connect(&rendezvous_relays(own, hints))
        .await
        .map_err(|_| CodeLinkEndReason::Unreachable)
}

// ----- The new device -----

/// What the new device opens a session with: S6 when it joins as `joiner`, S1 otherwise.
fn greeting_of(hello: Hello, joiner: Option<&Joiner>) -> Result<Greeting, CodeLinkEndReason> {
    match joiner {
        None => Ok(Greeting::Key(hello)),
        Some(joiner) => Ok(Greeting::Join(Join {
            hello,
            account_pubkey: joiner.pubkey().ok_or(CodeLinkEndReason::Failed)?,
        })),
    }
}

/// Both flows on the new device, once the channel is up: the key, or in a join the go.
async fn target_after<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    channel: Channel<X>,
    joiner: Option<Joiner>,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    match joiner {
        Some(joiner) => target_joins(handle, run, channel, joiner).await,
        None => target_receives(handle, run, channel).await,
    }
}

async fn target<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    hello: Hello,
    joiner: Option<Joiner>,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let greeting = greeting_of(hello, joiner.as_ref())?;
    // A new code, with a new key and secret, every two minutes, until one is answered.
    let channel = loop {
        let (own, hints) = run.guard(own(handle, None)).await??;
        let shown = ShownCode::new(hints);
        let relays = run.guard(connect(&own, &[])).await??;
        let showing = run
            .guard(Showing::open(relays, shown, Purpose::Link))
            .await?
            .map_err(reason)?;
        let expires_at = unix_now() + showing.deadline().remaining().as_secs();
        run.set(CodeLinkState::ShowingCode {
            code: showing.text().to_string(),
            expires_at,
        });
        match run.guard(showing.answered(&greeting)).await? {
            Ok(channel) => break channel,
            Err(FlowError::Session(SessionError::Timeout)) => continue,
            Err(error) => return Err(reason(error)),
        }
    };
    run.set(CodeLinkState::WaitingForApproval);
    target_after(handle, run, channel, joiner).await
}

/// Flow B on the new device: the scanned code, the handshake, then the three emoji while the user finds them on the old
/// device.
async fn target_scans<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    code: QrCode,
    hello: Hello,
    joiner: Option<Joiner>,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let greeting = greeting_of(hello, joiner.as_ref())?;
    let relays = run.guard(relays(handle, None, &code.relay_hints)).await??;
    let (channel, check) = run
        .guard(flow_b::scan(relays, &code, Purpose::Link, &greeting))
        .await?
        .map_err(reason)?;
    drop(code);
    run.set(CodeLinkState::CheckEmoji {
        emoji: emoji_of(&check),
    });
    target_after(handle, run, channel, joiner).await
}

/// A join on the new device, once the channel is up and S6 sent: S8 within thirty seconds (else the old device is of an
/// older version), S7 after its user approved, then MDK's pairing with its emoji compared over the channel. No key comes
/// and nothing is signed in; never the emoji screen.
async fn target_joins<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    mut channel: Channel<X>,
    joiner: Joiner,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let Some(pubkey) = joiner.pubkey() else {
        return Err(end(channel, CodeLinkEndReason::Failed).await);
    };
    match run.guard(channel.go_ahead(&pubkey)).await {
        Ok(Ok(_)) => {}
        Ok(Err(error @ (FlowError::OldPeer | FlowError::BadIdentity | FlowError::Unexpected))) => {
            return Err(end(channel, reason(error)).await);
        }
        Ok(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Err(interrupt) => return Err(end(channel, interrupt.into()).await),
    }
    run.set(CodeLinkState::Linking {
        account_id_hex: joiner.account_id_hex.clone(),
    });
    let linked = target_link(
        handle,
        run,
        &mut channel,
        &joiner.account_ref,
        &joiner.account_id_hex,
    )
    .await;
    channel.close().await;
    linked
}

/// Both flows on the new device, once the channel is up: the key, "Sign in as …?", the sign-in and the link.
async fn target_receives<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    mut channel: Channel<X>,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let identity = match run.guard(channel.identity()).await {
        Ok(Ok(identity)) => identity,
        Ok(Err(FlowError::BadIdentity)) => {
            return Err(end(channel, CodeLinkEndReason::Failed).await);
        }
        Ok(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Err(interrupt) => return Err(end(channel, interrupt.into()).await),
    };
    let account_id_hex = hex::encode(identity.account_pubkey);
    let npub = nostr::prelude::PublicKey::from_slice(&identity.account_pubkey)
        .ok()
        .and_then(|key| key.to_bech32().ok())
        .unwrap_or_default();
    run.set(CodeLinkState::ConfirmSignIn {
        account_id_hex: account_id_hex.clone(),
        npub,
        display_name: identity.display_name.clone(),
        picture: identity.picture.clone(),
    });
    let accepted = match user(run, &mut channel, |action| match action {
        Action::SignIn(accept) => Some(*accept),
        _ => None,
    })
    .await
    {
        Answer::User(accepted) => accepted,
        Answer::Peer(Ok(_)) => return Err(end(channel, CodeLinkEndReason::Failed).await),
        Answer::Peer(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Answer::Interrupted(interrupt) => return Err(end(channel, interrupt.into()).await),
    };
    if !accepted {
        return Err(end(channel, CodeLinkEndReason::Declined).await);
    }
    run.set(CodeLinkState::SigningIn);
    let account_ref = match sign_in(handle, &identity).await {
        Ok(account_ref) => account_ref,
        Err(SignInError::Failed) => return Err(end(channel, CodeLinkEndReason::Failed).await),
        // The key is here: tell the old device it may stop waiting (S3), then that no link follows now.
        Err(SignInError::SetupNeeded) => {
            let _ = channel.send(&Frame::Installed).await;
            return Err(end(channel, CodeLinkEndReason::SetupNeeded).await);
        }
    };
    drop(identity);
    if let Err(error) = channel.send(&Frame::Installed).await {
        // Signed in: the key is here. The link can be made from the devices page, as after any sign-in.
        channel.close().await;
        let _ = error;
        return Err(CodeLinkEndReason::LinkFailed);
    }
    run.set(CodeLinkState::Linking {
        account_id_hex: account_id_hex.clone(),
    });
    let linked = target_link(handle, run, &mut channel, &account_ref, &account_id_hex).await;
    channel.close().await;
    linked
}

/// Why the new device is not ready to be linked after the key arrived.
enum SignInError {
    /// The key did not sign in. Nothing was stored.
    Failed,
    /// Signed in, but the account's setup needs the user (a relay list to repair, say). MDK links only a set-up account.
    SetupNeeded,
}

/// Signs in with the key, as the pasted-key path does (`beginOnboarding`), then runs the account's setup as far as it
/// goes without the user, as `advanceOnboarding` with the single-device notice acknowledged: the user links the device
/// right after. Answers the account's label once it is set up.
async fn sign_in<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    identity: &Identity,
) -> Result<String, SignInError> {
    let secret = SecretKey::from_slice(&identity.secret[..]).map_err(|_| SignInError::Failed)?;
    let nsec = Zeroizing::new(
        Keys::new(secret)
            .secret_key()
            .to_bech32()
            .map_err(|_| SignInError::Failed)?,
    );
    let (runtime, session, accounts) = (
        handle.state::<AppRuntime>(),
        handle.state::<SessionState>(),
        handle.state::<Accounts>(),
    );
    let begun = Box::pin(onboarding::begin(&runtime, &session, &accounts, nsec))
        .await
        .map_err(|_| SignInError::Failed)?;
    let label = begun.account.label;
    if begun.snapshot.is_none_or(|snapshot| snapshot.ready) {
        return Ok(label);
    }
    let setup = onboarding::Onboarding::of(&runtime, &label)
        .await
        .map_err(|_| SignInError::SetupNeeded)?;
    let advanced = setup.advance(true).await;
    match setup.answer(&accounts, advanced).await {
        Ok(snapshot) if snapshot.ready => Ok(label),
        _ => Err(SignInError::SetupNeeded),
    }
}

/// How often a new device asks MDK again in one session when another device of the profile answered its request
/// before the old device could (spike #474, section 2). Until MDK lets the app choose which device answers (section 6),
/// a third device that is open somewhere can win the race.
pub(crate) const LINK_TRIES: usize = 3;

/// How one request of 6.7 step 4 went on the new device.
enum Try {
    /// The old device vouched for the emoji of this request.
    Compared,
    /// Another device of the profile answered first, the old device says: ask again.
    AnsweredElsewhere,
}

/// 6.7 on the new device: asks to be linked, and compares MDK's emoji with the old device over the channel. Never the
/// user's comparison: when another device answered first, the request is cancelled and made again, up to `LINK_TRIES`
/// times on the same channel; when the devices cannot check each other, the link ends, with the request cancelled and
/// the old device told.
async fn target_link<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    channel: &mut Channel<X>,
    account_ref: &str,
    account_id_hex: &str,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let step = MdkStep {
        runtime: handle.state::<AppRuntime>().inner(),
        account_ref,
    };
    target_link_with(&step, run, channel, account_id_hex).await
}

/// `target_link` over `step`'s MDK.
async fn target_link_with<S: LinkStep, X: super::session::Relays>(
    step: &S,
    run: &mut Run,
    channel: &mut Channel<X>,
    account_id_hex: &str,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let mut tries = 0;
    loop {
        tries += 1;
        match target_try(step, run, channel).await? {
            Ok(Try::Compared) => break,
            Ok(Try::AnsweredElsewhere) if tries < LINK_TRIES => {}
            // The old device counts the same tries and ends with the same words: nothing to tell it.
            Ok(Try::AnsweredElsewhere) => {
                step.cancel().await;
                return Err(CodeLinkEndReason::AnsweredElsewhere);
            }
            Err(why) => {
                step.cancel().await;
                let _ = channel.send(&Frame::Abort(abort_reason(why))).await;
                return Err(why);
            }
        }
    }
    if run.guard(step.confirm()).await?.is_err() {
        step.cancel().await;
        let _ = channel.send(&Frame::Abort(AbortReason::Failed)).await;
        return Err(CodeLinkEndReason::LinkFailed);
    }
    let linked = run
        .guard(tokio::time::timeout(
            limits::APPROVAL,
            own_link(step, |state| match state {
                app::NewDeviceLinkState::Linked => Some(Ok(())),
                app::NewDeviceLinkState::Ended { .. } => Some(Err(())),
                _ => None,
            }),
        ))
        .await?;
    match linked {
        Ok(Ok(())) => Ok(CodeLinkState::Linked {
            account_id_hex: account_id_hex.to_owned(),
        }),
        _ => Err(CodeLinkEndReason::LinkFailed),
    }
}

/// One request of 6.7 step 4 on the new device: cancels the one before, if any (a sign-in with the key asks at once, and
/// an earlier try's was answered elsewhere), asks, waits for an old device's answer and compares its emoji over the
/// channel. Err: the end, which `target_link` tells the old device.
async fn target_try<S: LinkStep, X: super::session::Relays>(
    step: &S,
    run: &mut Run,
    channel: &mut Channel<X>,
) -> Result<Result<Try, CodeLinkEndReason>, Interrupt> {
    step.cancel().await;
    if run.guard(step.start()).await?.is_err() {
        return Ok(Err(CodeLinkEndReason::LinkFailed));
    }
    // The emoji, once an old device answered; MDK ends the request after its own ten minutes.
    let comparing = run
        .guard(tokio::time::timeout(
            limits::APPROVAL,
            own_link(step, |state| match state {
                app::NewDeviceLinkState::Comparing { code } => Some(Ok(code.clone())),
                app::NewDeviceLinkState::Ended { .. } => Some(Err(())),
                _ => None,
            }),
        ))
        .await?;
    let Ok(Ok(code)) = comparing else {
        return Ok(Err(CodeLinkEndReason::LinkFailed));
    };
    let (Some(emoji), Some(slot)) = (emoji_numbers(&code), step.slot().await) else {
        return Ok(Err(CodeLinkEndReason::NotVerified));
    };
    let compared = run
        // The old device looks for MDK's prompt for up to `HANDSHAKE` after this tag arrives: wait past that.
        .guard(tokio::time::timeout(
            2 * limits::HANDSHAKE,
            channel.compare(&emoji, slot.as_bytes()),
        ))
        .await?;
    Ok(match compared {
        Ok(Ok(true)) => Ok(Try::Compared),
        // The old device saw its prompt for this device end: another device answered first, and its emoji are the ones
        // this device holds. Nothing it vouches for; the channel stays open for the next request.
        Ok(Err(FlowError::Aborted(AbortReason::AnsweredElsewhere))) => Ok(Try::AnsweredElsewhere),
        // The old device ended the link: it found no request to vouch for, or its user stopped it.
        Ok(Err(FlowError::Aborted(AbortReason::NotMatched))) => Err(CodeLinkEndReason::NotVerified),
        Ok(Err(error @ FlowError::Aborted(_))) => Err(reason(error)),
        _ => Err(CodeLinkEndReason::NotVerified),
    })
}

/// As the `cancelDeviceLink` command: ends this device's own request, if it has one.
async fn cancel_own_link(runtime: &AppRuntime, account_ref: &str) -> Result<(), ()> {
    with_runtime(runtime, |open| async move {
        open.runtime.cancel_device_link(account_ref).await
    })
    .await
    .map(|_| ())
}

/// As the `startDeviceLink` command: publishes a key package first when MDK has none.
async fn start_device_link(runtime: &AppRuntime, account_ref: &str) -> Result<(), ()> {
    with_runtime(runtime, |open| async move {
        match open.runtime.start_device_link(account_ref).await {
            Err(app::AppError::DeviceGroupRefused("key_package_not_published")) => {
                open.runtime.rotate_key_package(account_ref).await?;
                open.runtime.start_device_link(account_ref).await
            }
            started => started,
        }
    })
    .await
    .map(|_| ())
}

async fn with_runtime<'a, T, F>(
    runtime: &'a AppRuntime,
    work: impl FnOnce(crate::runtime::RuntimeLease<crate::runtime::OpenRuntime>) -> F,
) -> Result<T, ()>
where
    F: Future<Output = Result<T, app::AppError>> + 'a,
{
    let lease = runtime.lease_for_user().await.map_err(|_| ())?;
    work(lease).await.map_err(|_| ())
}

/// What the step of 6.7 asks of MDK on one device, for one account: the app's runtime (`MdkStep`), or a script in the
/// tests, which choose there which device answers a request first.
pub(crate) trait LinkStep: Sync {
    /// New device: ends its own request, if it has one.
    fn cancel(&self) -> impl Future<Output = ()> + Send;
    /// New device: asks to be linked.
    fn start(&self) -> impl Future<Output = Result<(), ()>> + Send;
    /// New device: where its own request stands, when it can be read.
    fn own(&self) -> impl Future<Output = Option<app::NewDeviceLinkState>> + Send;
    /// New device: its slot, which the old device's prompt shows.
    fn slot(&self) -> impl Future<Output = Option<String>> + Send;
    /// New device: confirms the emoji the old device vouched for.
    fn confirm(&self) -> impl Future<Output = Result<(), ()>> + Send;
    /// Old device: the requests it sees, when they can be read.
    fn prompts(&self) -> impl Future<Output = Option<Vec<app::DeviceLinkPrompt>>> + Send;
    /// Old device: links the device of `prompt_id` under `label`.
    fn link(&self, prompt_id: &str, label: String) -> impl Future<Output = Result<(), ()>> + Send;
}

/// The step of 6.7 on this app's MDK.
struct MdkStep<'a> {
    runtime: &'a AppRuntime,
    account_ref: &'a str,
}

impl LinkStep for MdkStep<'_> {
    async fn cancel(&self) {
        let _ = cancel_own_link(self.runtime, self.account_ref).await;
    }

    async fn start(&self) -> Result<(), ()> {
        start_device_link(self.runtime, self.account_ref).await
    }

    async fn own(&self) -> Option<app::NewDeviceLinkState> {
        let lease = self.runtime.lease().ok()?;
        let snapshot = lease
            .runtime
            .device_link_snapshot(self.account_ref)
            .await
            .ok()?;
        snapshot.new_device
    }

    async fn slot(&self) -> Option<String> {
        own_slot(self.runtime, self.account_ref).await
    }

    async fn confirm(&self) -> Result<(), ()> {
        let account_ref = self.account_ref;
        with_runtime(self.runtime, |open| async move {
            open.runtime.confirm_device_link_match(account_ref).await
        })
        .await
        .map(|_| ())
    }

    async fn prompts(&self) -> Option<Vec<app::DeviceLinkPrompt>> {
        let lease = self.runtime.lease().ok()?;
        let snapshot = lease
            .runtime
            .device_link_snapshot(self.account_ref)
            .await
            .ok()?;
        Some(snapshot.prompts)
    }

    async fn link(&self, prompt_id: &str, label: String) -> Result<(), ()> {
        let account_ref = self.account_ref;
        with_runtime(self.runtime, |open| async move {
            open.runtime
                .link_device(account_ref, prompt_id, app::DeviceLinkChoices::new(label))
                .await
        })
        .await
        .map(|_| ())
    }
}

/// Reads this device's own link until `found` answers.
async fn own_link<T, S: LinkStep>(
    step: &S,
    found: impl Fn(&app::NewDeviceLinkState) -> Option<T>,
) -> T {
    loop {
        if let Some(state) = step.own().await
            && let Some(answer) = found(&state)
        {
            return answer;
        }
        tokio::time::sleep(POLL).await;
    }
}

/// This device's slot, which the old device sees in its prompt: MDK derives it from the key package the request names.
async fn own_slot(runtime: &AppRuntime, account_ref: &str) -> Option<String> {
    let lease = runtime.lease().ok()?;
    let status = lease
        .runtime
        .key_package_maintenance_status(account_ref)
        .await
        .ok()??;
    Some(status.stable_slot_id)
}

/// The numbers of MDK's seven emoji in Matrix's table of 64. None when one is not in it.
pub(crate) fn emoji_numbers(code: &[app::DeviceLinkEmoji]) -> Option<[u8; 7]> {
    if code.len() != 7 {
        return None;
    }
    let mut numbers = [0u8; 7];
    for (number, emoji) in numbers.iter_mut().zip(code) {
        let entry = marmot_pairing::SAS_EMOJI
            .iter()
            .find(|entry| entry.emoji == emoji.emoji)?;
        *number = entry.number;
    }
    Some(numbers)
}

// ----- The old device -----

async fn source<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    code: QrCode,
    account: crate::scope::ScopeAccount,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let relays = run
        .guard(relays(handle, Some(&account), &code.relay_hints))
        .await??;
    let (mut channel, greeting) = run
        .guard(flow_a::scan(relays, &code, Purpose::Link))
        .await?
        .map_err(reason)?;
    drop(code);
    let item = {
        let runtime = handle.state::<AppRuntime>();
        let lease = runtime.lease().map_err(|_| CodeLinkEndReason::Failed)?;
        accounts::resolve(&lease, &account.account_ref).await
    };
    let Ok(item) = item else {
        return Err(end(channel, CodeLinkEndReason::Failed).await);
    };
    let join = match admit(&mut channel, &greeting, &item).await {
        Ok(join) => join,
        Err(why) => return Err(end(channel, why).await),
    };
    let hello = greeting.hello();
    run.set(CodeLinkState::Approve {
        device_name: hello.device_name.clone(),
        platform: hello.platform.clone(),
        account_id_hex: item.account_id_hex.clone(),
        join,
    });
    match user(run, &mut channel, |action| {
        matches!(action, Action::Approve).then_some(())
    })
    .await
    {
        Answer::User(()) => {}
        Answer::Peer(Ok(_)) => return Err(end(channel, CodeLinkEndReason::Failed).await),
        Answer::Peer(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Answer::Interrupted(interrupt) => return Err(end(channel, interrupt.into()).await),
    }
    source_approved(handle, run, channel, &item, &greeting).await
}

/// What the old device makes of the new device's greeting before its user is asked (`admit` without the channel): S1
/// asks for the key, which an account that signs elsewhere does not have (6.5); S6 must name the profile open here. True
/// for a join.
fn admission(
    greeting: &Greeting,
    account_id_hex: &str,
    local_signing: bool,
) -> Result<bool, CodeLinkEndReason> {
    match greeting {
        Greeting::Key(_) if local_signing => Ok(false),
        Greeting::Key(_) => Err(CodeLinkEndReason::RemoteSigner),
        // Any profile's devices sign with a key of their own in MDK's pairing: no key is read, so a remote signer joins.
        Greeting::Join(join) if hex::encode(join.account_pubkey) == account_id_hex => Ok(true),
        Greeting::Join(_) => Err(CodeLinkEndReason::OtherProfile),
    }
}

/// `admission`, and S8 at once for a join of this profile, so that the new device knows this one understood.
async fn admit<X: super::session::Relays>(
    channel: &mut Channel<X>,
    greeting: &Greeting,
    item: &crate::accounts::AccountItem,
) -> Result<bool, CodeLinkEndReason> {
    let join = admission(greeting, &item.account_id_hex, item.local_signing)?;
    if join {
        channel.heard().await.map_err(reason)?;
    }
    Ok(join)
}

/// Both flows on the old device, once its user approved: the key (S2), or in a join the go (S7).
async fn source_approved<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    channel: Channel<X>,
    item: &crate::accounts::AccountItem,
    greeting: &Greeting,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    match greeting {
        Greeting::Key(hello) => source_releases(handle, run, channel, item, hello).await,
        Greeting::Join(join) => source_joins(handle, run, channel, item, &join.hello).await,
    }
}

/// A join on the old device, once its user approved: S7 with the profile's public key and this device's slot, then 6.7
/// step 4. The profile key is not read.
async fn source_joins<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    mut channel: Channel<X>,
    item: &crate::accounts::AccountItem,
    hello: &Hello,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let Some(account_pubkey) = pubkey_of(&item.account_id_hex) else {
        return Err(end(channel, CodeLinkEndReason::Failed).await);
    };
    let source_slot = {
        let runtime = handle.state::<AppRuntime>();
        own_slot(&runtime, &item.label).await.unwrap_or_default()
    };
    run.set(CodeLinkState::Linking {
        account_id_hex: item.account_id_hex.clone(),
    });
    let go = Go {
        account_pubkey,
        source_slot,
    };
    match run.guard(channel.send_go(go)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Err(interrupt) => return Err(end(channel, interrupt.into()).await),
    }
    let linked = source_link(handle, run, &mut channel, item, hello).await;
    channel.close().await;
    linked
}

/// Flow B on the old device: a code, renewed every two minutes until a new device scans it; then the handshake, the
/// rows, and after the right row and the device's authentication, the key, or in a join the go.
async fn source_shows<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    account: crate::scope::ScopeAccount,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let item = {
        let runtime = handle.state::<AppRuntime>();
        let lease = runtime.lease().map_err(|_| CodeLinkEndReason::Failed)?;
        accounts::resolve(&lease, &account.account_ref).await
    };
    let item = item.map_err(|_| CodeLinkEndReason::Failed)?;
    let knocked = loop {
        let (own, hints) = run.guard(own(handle, Some(&account))).await??;
        let shown = ShownCode::source(hints);
        let relays = run.guard(connect(&own, &[])).await??;
        let showing = run
            .guard(ShowingSource::open(relays, shown, Purpose::Link))
            .await?
            .map_err(reason)?;
        let expires_at = unix_now() + showing.deadline().remaining().as_secs();
        run.set(CodeLinkState::ShowingCode {
            code: showing.text().to_string(),
            expires_at,
        });
        match run.guard(showing.knocked()).await? {
            Ok(knocked) => break knocked,
            Err(FlowError::Session(SessionError::Timeout)) => continue,
            Err(error) => return Err(reason(error)),
        }
    };
    // The code is used up: it leaves the screen.
    run.set(CodeLinkState::Connecting);
    let (mut channel, greeting, check) = run.guard(knocked.handshake()).await?.map_err(reason)?;
    let join = match admit(&mut channel, &greeting, &item).await {
        Ok(join) => join,
        Err(why) => return Err(end(channel, why).await),
    };
    let hello = greeting.hello();
    let (rows, right) = flow_b::rows(check);
    run.links.set_rows(run.generation, right);
    run.set(CodeLinkState::PickRow {
        device_name: hello.device_name.clone(),
        platform: hello.platform.clone(),
        account_id_hex: item.account_id_hex.clone(),
        rows: rows.iter().map(emoji_of).collect(),
        join,
    });
    let picked = user(run, &mut channel, |action| match action {
        Action::Approve => Some(true),
        Action::NotMatched => Some(false),
        _ => None,
    })
    .await;
    match picked {
        Answer::User(true) => {}
        Answer::User(false) => return Err(end(channel, CodeLinkEndReason::NotMatched).await),
        Answer::Peer(Ok(_)) => return Err(end(channel, CodeLinkEndReason::Failed).await),
        // A second device scanned the code, or junk flooded it: the new device is told why (section 7).
        Answer::Peer(Err(error @ (FlowError::TwoAnswers | FlowError::WrongTags))) => {
            return Err(end(channel, reason(error)).await);
        }
        Answer::Peer(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Answer::Interrupted(interrupt) => return Err(end(channel, interrupt.into()).await),
    }
    source_approved(handle, run, channel, &item, &greeting).await
}

/// Both flows on the old device, once the user approved: the key, then the link.
async fn source_releases<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    mut channel: Channel<X>,
    item: &crate::accounts::AccountItem,
    hello: &Hello,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    run.set(CodeLinkState::Sending);
    run.links.key_reads.fetch_add(1, Ordering::Relaxed);
    let identity = match identity(handle, item).await {
        Some(identity) => identity,
        None => return Err(end(channel, CodeLinkEndReason::Failed).await),
    };
    match run.guard(channel.release(identity)).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            let ended = reason(error);
            channel.close().await;
            return Err(ended);
        }
        Err(interrupt) => return Err(end(channel, interrupt.into()).await),
    }
    run.set(CodeLinkState::Linking {
        account_id_hex: item.account_id_hex.clone(),
    });
    let linked = source_link(handle, run, &mut channel, item, hello).await;
    channel.close().await;
    linked
}

/// S2: the account, its key, its relays, name and picture, and this device's slot.
async fn identity<R: Runtime>(
    handle: &tauri::AppHandle<R>,
    item: &crate::accounts::AccountItem,
) -> Option<Identity> {
    let runtime = handle.state::<AppRuntime>();
    let lease = runtime.lease().ok()?;
    let nsec = accounts::reveal_nsec(&lease, item.label.clone())
        .await
        .ok()?;
    let keys = Keys::parse(nsec.0.as_str()).ok()?;
    drop(nsec);
    let relays = lease
        .app
        .account_relay_list_status(&item.label)
        .map(|lists| lists.nip65.relays)
        .unwrap_or_default()
        .into_iter()
        .filter(|relay| relay.len() <= u8::MAX as usize)
        .take(super::frame::MAX_RELAYS)
        .collect();
    let own_slot = own_slot(&runtime, &item.label).await.unwrap_or_default();
    Some(Identity {
        account_pubkey: keys.public_key().to_bytes(),
        secret: Zeroizing::new(keys.secret_key().to_secret_bytes()),
        relays,
        display_name: clip(
            item.display_name.as_deref().unwrap_or_default(),
            u8::MAX as usize,
        ),
        picture: clip(item.picture_url.as_deref().unwrap_or_default(), 512),
        source_slot: own_slot,
    })
}

/// What the old device found among MDK's prompts for the new device's tag.
enum Found {
    /// The prompt whose emoji and slot the tag vouches for: its id, its emoji's numbers and the slot.
    Prompt(String, [u8; 7], String),
    /// Prompts of this session that another device answered first: their ids.
    Elsewhere(Vec<String>),
}

/// 6.7 on the old device: waits for the new device's tag, finds MDK's prompt whose emoji and slot it vouches for, answers
/// with this side's tag and links that device. Never the user's comparison. When another device of the profile answered
/// the new device's request first (a prompt of this session ended so), the new device is told and asks again on the
/// same channel, up to `LINK_TRIES` times; when no prompt matches within thirty seconds (the emoji differ, no request
/// for that slot, or two requests live at once so MDK answers neither), the link ends and the new device is told.
async fn source_link<R: Runtime, X: super::session::Relays>(
    handle: &tauri::AppHandle<R>,
    run: &mut Run,
    channel: &mut Channel<X>,
    item: &crate::accounts::AccountItem,
    hello: &Hello,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    let step = MdkStep {
        runtime: handle.state::<AppRuntime>().inner(),
        account_ref: item.label.as_str(),
    };
    source_link_with(&step, run, channel, &item.account_id_hex, hello).await
}

/// `source_link` over `step`'s MDK, for the profile `account_id_hex`.
async fn source_link_with<S: LinkStep, X: super::session::Relays>(
    step: &S,
    run: &mut Run,
    channel: &mut Channel<X>,
    account_id_hex: &str,
    hello: &Hello,
) -> Result<CodeLinkState, CodeLinkEndReason> {
    // The new device's request arrives after this: a prompt asked earlier is not of this session. A minute of slack for
    // the clocks.
    let since = unix_now().saturating_sub(60);
    // Prompts an earlier try found answered elsewhere: not the request of the try that runs.
    let mut earlier: Vec<String> = Vec::new();
    let mut tries = 0;
    let (prompt_id, emoji, slot) =
        loop {
            tries += 1;
            // The new device signs in, publishes and asks: MDK's own ten minutes.
            let theirs = match run.guard(channel.next()).await? {
                Ok(Frame::LinkCheck(tag)) => tag,
                // The new device could not compare.
                Err(FlowError::Aborted(AbortReason::NotMatched)) => {
                    return Err(CodeLinkEndReason::NotVerified);
                }
                // The new device will not ask to be linked now: its setup needs its user, or MDK refused.
                Err(FlowError::Aborted(AbortReason::Failed)) => {
                    return Err(CodeLinkEndReason::LinkFailed);
                }
                Err(error @ FlowError::Aborted(_)) => return Err(reason(error)),
                _ => {
                    let _ = channel.send(&Frame::Abort(AbortReason::NotMatched)).await;
                    return Err(CodeLinkEndReason::NotVerified);
                }
            };
            let found = run
            .guard(tokio::time::timeout(limits::HANDSHAKE, async {
                loop {
                    if let Some(prompts) = step.prompts().await {
                        let mut elsewhere = Vec::new();
                        for prompt in prompts {
                            if let (app::DeviceLinkPromptState::Comparing { code }, Some(slot)) =
                                (&prompt.state, prompt.slot_id_hex.as_ref())
                                && let Some(emoji) = emoji_numbers(code)
                                && channel.verify_bind_tag(&emoji, slot.as_bytes(), &theirs)
                            {
                                return Found::Prompt(prompt.prompt_id.clone(), emoji, slot.clone());
                            }
                            if prompt.requested_at >= since
                                && answered_elsewhere(&prompt.state)
                                && !earlier.contains(&prompt.prompt_id)
                            {
                                elsewhere.push(prompt.prompt_id.clone());
                            }
                        }
                        if !elsewhere.is_empty() {
                            return Found::Elsewhere(elsewhere);
                        }
                    }
                    tokio::time::sleep(POLL).await;
                }
            }))
            .await?;
            match found {
                Ok(Found::Prompt(prompt_id, emoji, slot)) => break (prompt_id, emoji, slot),
                // Another device of the profile answered the new device's request: its emoji are not this device's. The new
                // device asks again, as often as this side counts; then both end with the same words.
                Ok(Found::Elsewhere(ids)) => {
                    let _ = channel
                        .send(&Frame::Abort(AbortReason::AnsweredElsewhere))
                        .await;
                    if tries >= LINK_TRIES {
                        return Err(CodeLinkEndReason::AnsweredElsewhere);
                    }
                    earlier.extend(ids);
                }
                // No prompt matches: the emoji differ, no request for that slot came, or two are live at once.
                Err(_) => {
                    let _ = channel.send(&Frame::Abort(AbortReason::NotMatched)).await;
                    return Err(CodeLinkEndReason::NotVerified);
                }
            }
        };
    let own = channel.bind_tag(&emoji, slot.as_bytes());
    if channel.send(&Frame::LinkCheck(own)).await.is_err() {
        let _ = channel.send(&Frame::Abort(AbortReason::NotMatched)).await;
        return Err(CodeLinkEndReason::NotVerified);
    }
    let label = device_label(hello);
    if run.guard(step.link(&prompt_id, label)).await?.is_err() {
        let _ = channel.send(&Frame::Abort(AbortReason::Failed)).await;
        return Err(CodeLinkEndReason::LinkFailed);
    }
    let done = run
        .guard(tokio::time::timeout(limits::APPROVAL, async {
            loop {
                if let Some(prompts) = step.prompts().await {
                    match prompts.iter().find(|p| p.prompt_id == prompt_id) {
                        Some(app::DeviceLinkPrompt {
                            state: app::DeviceLinkPromptState::Linked,
                            ..
                        })
                        | None => return true,
                        Some(app::DeviceLinkPrompt {
                            state: app::DeviceLinkPromptState::Ended { .. },
                            ..
                        }) => return false,
                        Some(_) => {}
                    }
                }
                tokio::time::sleep(POLL).await;
            }
        }))
        .await?;
    match done {
        Ok(true) => Ok(CodeLinkState::Linked {
            account_id_hex: account_id_hex.to_owned(),
        }),
        _ => Err(CodeLinkEndReason::LinkFailed),
    }
}

/// A prompt whose request another device of the profile answered, or whose device another device added.
fn answered_elsewhere(state: &app::DeviceLinkPromptState) -> bool {
    matches!(
        state,
        app::DeviceLinkPromptState::AddedElsewhere { .. }
            | app::DeviceLinkPromptState::Ended {
                reason: app::DeviceLinkEndReason::AnsweredElsewhere,
            }
    )
}

/// The name the new device is linked under: its own suggestion, else its platform. MDK takes 1 to 64 bytes.
fn device_label(hello: &Hello) -> String {
    let name = hello.device_name.trim();
    let name = if name.is_empty() {
        hello.platform.trim()
    } else {
        name
    };
    let name = if name.is_empty() { "Device" } else { name };
    clip(name, MAX_DEVICE_NAME_BYTES)
}

#[cfg(test)]
#[path = "link_step_tests.rs"]
mod link_step_tests;

#[cfg(test)]
mod tests {
    use super::*;

    fn emoji(numbers: &[usize]) -> Vec<app::DeviceLinkEmoji> {
        numbers
            .iter()
            .map(|n| app::DeviceLinkEmoji {
                emoji: marmot_pairing::SAS_EMOJI[*n].emoji.to_owned(),
                description: marmot_pairing::SAS_EMOJI[*n].description.to_owned(),
            })
            .collect()
    }

    #[test]
    fn mdks_seven_emoji_become_their_numbers_in_matrixs_table() {
        assert_eq!(
            emoji_numbers(&emoji(&[0, 1, 2, 30, 61, 62, 63])),
            Some([0, 1, 2, 30, 61, 62, 63])
        );
        // Six, eight, or one that is not in the table: no numbers, and the link ends unchecked.
        assert_eq!(emoji_numbers(&emoji(&[0, 1, 2, 3, 4, 5])), None);
        assert_eq!(emoji_numbers(&emoji(&[0, 1, 2, 3, 4, 5, 6, 7])), None);
        let mut strange = emoji(&[0, 1, 2, 3, 4, 5, 6]);
        strange[3].emoji = "?".into();
        assert_eq!(emoji_numbers(&strange), None);
    }

    #[test]
    fn a_device_is_linked_under_its_own_name_else_its_platform() {
        let hello = |name: &str, platform: &str| Hello {
            app_version: "1".into(),
            platform: platform.into(),
            device_name: name.into(),
        };
        assert_eq!(
            device_label(&hello(" Anna's phone ", "iOS")),
            "Anna's phone"
        );
        assert_eq!(device_label(&hello("  ", "iOS")), "iOS");
        assert_eq!(device_label(&hello("", "")), "Device");
        assert_eq!(clip("ééé", 3), "é");
    }

    #[test]
    fn the_states_show_no_code_when_formatted() {
        let state = CodeLinkState::ShowingCode {
            code: "PCL1:SECRET".into(),
            expires_at: 1,
        };
        assert!(!format!("{state:?}").contains("PCL1"));
        let changed = CodeLinkChanged { state };
        assert!(!format!("{changed:?}").contains("PCL1"));
    }

    #[test]
    fn what_each_end_tells_the_other_device_and_the_user() {
        assert_eq!(
            abort_reason(CodeLinkEndReason::Declined),
            AbortReason::Declined
        );
        assert_eq!(
            abort_reason(CodeLinkEndReason::Replaced),
            AbortReason::Cancelled
        );
        assert_eq!(
            reason(FlowError::Aborted(AbortReason::Declined)),
            CodeLinkEndReason::CancelledElsewhere
        );
        assert_eq!(
            reason(FlowError::Aborted(AbortReason::RemoteSigner)),
            CodeLinkEndReason::RemoteSigner
        );
        assert_eq!(reason(FlowError::TwoAnswers), CodeLinkEndReason::TwoAnswers);
        assert_eq!(reason(FlowError::NoAnswer), CodeLinkEndReason::NoAnswer);
        assert_eq!(reason(FlowError::WrongTags), CodeLinkEndReason::Failed);
        // Flow B: the wrong row on the old device stops the new one with the same words (section 9).
        assert_eq!(
            abort_reason(CodeLinkEndReason::NotMatched),
            AbortReason::NotMatched
        );
        assert_eq!(
            reason(FlowError::Aborted(AbortReason::NotMatched)),
            CodeLinkEndReason::NotMatched
        );
        assert_eq!(
            abort_reason(CodeLinkEndReason::TwoAnswers),
            AbortReason::TwoAnswers
        );
        assert_eq!(reason(FlowError::BadReveal), CodeLinkEndReason::Failed);
        assert_eq!(
            reason(FlowError::BadConfirmation),
            CodeLinkEndReason::Failed
        );
    }

    #[test]
    fn flow_bs_emoji_are_matrixs_with_their_names() {
        let emoji = emoji_of(&[0, 1, 63]);
        assert_eq!(emoji[0].description, "Dog");
        assert_eq!(
            emoji.iter().map(|e| e.emoji.as_str()).collect::<Vec<_>>(),
            [0, 1, 63].map(|n| marmot_pairing::SAS_EMOJI[n].emoji)
        );
    }

    #[test]
    fn the_rows_do_not_say_which_is_right() {
        let state = CodeLinkState::PickRow {
            device_name: "Anna's laptop".into(),
            platform: "macOS".into(),
            account_id_hex: "a".repeat(64),
            rows: vec![emoji_of(&[1, 2, 3]); 3],
            join: false,
        };
        let json = serde_json::to_value(&state).expect("serialise");
        let keys: Vec<&String> = json.as_object().expect("an object").keys().collect();
        assert_eq!(
            keys,
            [
                "accountIdHex",
                "deviceName",
                "join",
                "platform",
                "rows",
                "type"
            ]
        );
    }

    #[test]
    fn the_old_device_admits_a_key_request_only_with_a_key_here_and_a_join_only_for_its_own_profile()
     {
        let hello = Hello {
            app_version: "1".into(),
            platform: "iOS".into(),
            device_name: "Anna's phone".into(),
        };
        let own = Keys::generate().public_key();
        let other = Keys::generate().public_key();
        let join = |key: nostr::prelude::PublicKey| {
            Greeting::Join(Join {
                hello: hello.clone(),
                account_pubkey: key.to_bytes(),
            })
        };
        let key = Greeting::Key(hello.clone());
        let here = own.to_hex();
        // S1: the key is sent only from a device that holds it.
        assert_eq!(admission(&key, &here, true), Ok(false));
        assert_eq!(
            admission(&key, &here, false),
            Err(CodeLinkEndReason::RemoteSigner)
        );
        // S6: nothing is read from the key store, so a profile that signs with a remote signer joins as well.
        assert_eq!(admission(&join(own), &here, true), Ok(true));
        assert_eq!(admission(&join(own), &here, false), Ok(true));
        // S6 for another profile: both devices are told so.
        for local in [true, false] {
            assert_eq!(
                admission(&join(other), &here, local),
                Err(CodeLinkEndReason::OtherProfile)
            );
        }
        assert_eq!(
            abort_reason(CodeLinkEndReason::OtherProfile),
            AbortReason::OtherProfile
        );
        assert_eq!(
            reason(FlowError::Aborted(AbortReason::OtherProfile)),
            CodeLinkEndReason::OtherProfile
        );
        assert_eq!(
            reason(FlowError::Aborted(AbortReason::AnsweredElsewhere)),
            CodeLinkEndReason::AnsweredElsewhere
        );
        assert_eq!(
            reason(FlowError::OldPeer),
            CodeLinkEndReason::OtherDeviceOutdated
        );
        assert_eq!(
            abort_reason(CodeLinkEndReason::NotVerified),
            AbortReason::NotMatched
        );
    }
}
