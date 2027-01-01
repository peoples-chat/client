// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerPairing.kt, RemoteSignerApproval.kt, RemoteSignerFailure.kt and RemoteSignerPermissionReview.kt (the
// groups and the grants)
//! One pairing with a remote signer at a time (O-8): choose how, review MDK's exact grants, pair, check the account, and
//! sign in with it or give the pairing to the account paired again. An attempt that was replaced or left changes nothing.
//! The page follows it (`openRemoteSignerFlow`) and sends what the user does (`sendRemoteSignerFlow`); the link's text,
//! the clipboard and the opening of a check's page stay the page's.

use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::watch;

use super::{
    Nip46Permissions, Nip46State, Nip46Status, RemoteSignerMethod, RemoteSignerPairing,
    is_bunker_link,
};
use crate::{
    accounts::SecretText,
    error::{CommandError, Nip46Error},
    ipc::{U64Text, redact},
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// As White Noise's APPROVAL_POLL_MS: how often the status is read for a browser check while the pairing connects.
pub const APPROVAL_POLL: Duration = Duration::from_millis(500);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PairingMethod {
    BunkerLink,
    ConnectionCode,
}

/// The groups of the review, in the order they are shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GrantGroup {
    Messages,
    Profile,
    Access,
    Backup,
    Other,
}

/// What a grant this build knows lets the signer do, for the page to word.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GrantKind {
    Seal,
    GroupProof,
    KeyPackage,
    Encrypt,
    Decrypt,
    Profile,
    Follows,
    MuteList,
    RelayList,
    InboxRelays,
    RelayAuth,
    Upload,
    Push,
    Backup,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    /// As MDK names it, such as `sign_event:13`.
    pub id: String,
    /// None for a grant this build does not know: it is shown as it is.
    pub kind: Option<GrantKind>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GrantGroupView {
    pub group: GrantGroup,
    pub grants: Vec<Grant>,
}

const KNOWN: [(&str, GrantGroup, GrantKind); 15] = [
    ("sign_event:13", GrantGroup::Messages, GrantKind::Seal),
    (
        "sign_event:450",
        GrantGroup::Messages,
        GrantKind::GroupProof,
    ),
    (
        "sign_event:30443",
        GrantGroup::Messages,
        GrantKind::KeyPackage,
    ),
    ("nip44_encrypt", GrantGroup::Messages, GrantKind::Encrypt),
    ("nip44_decrypt", GrantGroup::Messages, GrantKind::Decrypt),
    ("sign_event:0", GrantGroup::Profile, GrantKind::Profile),
    ("sign_event:3", GrantGroup::Profile, GrantKind::Follows),
    ("sign_event:10000", GrantGroup::Profile, GrantKind::MuteList),
    (
        "sign_event:10002",
        GrantGroup::Profile,
        GrantKind::RelayList,
    ),
    (
        "sign_event:10050",
        GrantGroup::Profile,
        GrantKind::InboxRelays,
    ),
    ("sign_event:22242", GrantGroup::Access, GrantKind::RelayAuth),
    ("sign_event:24242", GrantGroup::Access, GrantKind::Upload),
    ("sign_event:451", GrantGroup::Access, GrantKind::Push),
    ("sign_event:30078", GrantGroup::Backup, GrantKind::Backup),
    ("sign_event:5", GrantGroup::Backup, GrantKind::Delete),
];

const GROUPS: [GrantGroup; 5] = [
    GrantGroup::Messages,
    GrantGroup::Profile,
    GrantGroup::Access,
    GrantGroup::Backup,
    GrantGroup::Other,
];

/// The grants to review, by group. Approve exactly `permissions`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Nip46Review {
    pub permissions: Nip46Permissions,
    pub groups: Vec<GrantGroupView>,
}

impl Nip46Review {
    pub fn of(permissions: Nip46Permissions) -> Self {
        Self {
            groups: grants_by_group(&permissions.grants),
            permissions,
        }
    }
}

/// Every grant in MDK's order, by group, the groups in their order. A grant not known is kept under Other, never dropped.
pub fn grants_by_group(grants: &[String]) -> Vec<GrantGroupView> {
    let placed: Vec<(GrantGroup, Grant)> = grants
        .iter()
        .map(|id| {
            let known = KNOWN.iter().find(|(known, ..)| known == id);
            let grant = Grant {
                id: id.clone(),
                kind: known.map(|(.., kind)| *kind),
            };
            (
                known.map_or(GrantGroup::Other, |(_, group, _)| *group),
                grant,
            )
        })
        .collect();
    GROUPS
        .into_iter()
        .filter_map(|group| {
            let grants: Vec<Grant> = placed
                .iter()
                .filter(|(placed, _)| *placed == group)
                .map(|(_, grant)| grant.clone())
                .collect();
            (!grants.is_empty()).then_some(GrantGroupView { group, grants })
        })
        .collect()
}

/// Why a pairing stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PairingFailure {
    Declined,
    TimedOut,
    Unreachable,
    NotSaved,
    SignInFailed,
    Unlinked,
    WrongAccount,
    Unsupported,
    Ended,
    PermissionsChanged,
}

impl PairingFailure {
    /// These cannot be tried again with the same pairing: the user starts over.
    pub fn starts_over(self) -> bool {
        matches!(
            self,
            Self::Unlinked | Self::WrongAccount | Self::Unsupported | Self::Ended
        )
    }

    /// As White Noise's RemoteSignerFailure. None: the user cancelled, and the flow steps back.
    pub fn of(error: &OpenError) -> Option<Self> {
        let OpenError::Command(error) = error else {
            return Some(Self::SignInFailed);
        };
        Some(match error {
            CommandError::Nip46 { reason } => match reason {
                Nip46Error::Cancelled => return None,
                Nip46Error::Rejected => Self::Declined,
                Nip46Error::Timeout => Self::TimedOut,
                Nip46Error::Storage => Self::NotSaved,
                Nip46Error::Mismatch => Self::WrongAccount,
                Nip46Error::Unsupported | Nip46Error::Invalid | Nip46Error::ProxyConfig => {
                    Self::Unsupported
                }
                Nip46Error::LoggedOut => Self::Ended,
                Nip46Error::PermissionApprovalRequired => Self::PermissionsChanged,
                Nip46Error::Unavailable
                | Nip46Error::RelayPublish
                | Nip46Error::Busy
                | Nip46Error::Disconnected
                | Nip46Error::RequestNotFound => Self::Unreachable,
            },
            CommandError::AccountUnlinked { .. } => Self::Unlinked,
            CommandError::ExternalSignerRejected => Self::Declined,
            CommandError::ExternalSignerMismatch => Self::WrongAccount,
            _ => Self::SignInFailed,
        })
    }
}

/// What is wrong with the link, under its field.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PairingLinkError {
    /// It is not a `bunker://` link.
    NotBunkerLink,
    /// MDK could not use it.
    Invalid,
}

/// The account the pairing signed in with, or the one paired again.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PairedAccount {
    pub account_ref: String,
    pub account_id_hex: String,
}
redact!(PairedAccount);

/// One screen of the flow. The secret is in `waiting`'s offer only.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PairingStep {
    Choose,
    EnterLink,
    Review {
        review: Nip46Review,
    },
    Connecting,
    /// The connection code is on screen while MDK listens for the signer.
    Waiting {
        offer: SecretText,
    },
    Approval {
        url: String,
        host: String,
        request_id: String,
    },
    SigningIn,
    Done {
        account: PairedAccount,
    },
    Failed {
        failure: PairingFailure,
        starts_over: bool,
    },
}
redact!(PairingStep);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PairingView {
    pub version: U64Text,
    pub step: PairingStep,
    pub method: Option<PairingMethod>,
    pub link_error: Option<PairingLinkError>,
    /// Changes when the link's field is emptied: going back from it, or when the signer has to give a new link.
    pub link_field: U64Text,
}
redact!(PairingView);

/// What the user does.
#[derive(Clone, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PairingCommand {
    /// A connection code starts at once; a bunker link asks for its link.
    Choose { method: PairingMethod },
    /// The link in its field.
    SubmitLink { link: String },
    /// The link's field was edited: what was wrong with it is not any more.
    LinkEdited,
    /// Approves exactly the reviewed grants, then pairs.
    Approve,
    /// Tries again on the same pairing, or starts over where it cannot work.
    Retry,
    /// The user is back from the signer's page; the signer's own answer still completes the request.
    ApprovalFinished,
    /// One screen back, ending a pairing under way. Not handled: the page closes the flow.
    Back,
}
redact!(PairingCommand);

#[derive(Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PairingAnswer {
    /// For `back`: false when there is nothing to go back to, and the page closes the flow.
    pub handled: bool,
    pub view: PairingView,
}
redact!(PairingAnswer);

/// What the flow takes from the rest of the core: `PairingCore` in api/nip46.rs, a script in the tests.
#[async_trait]
pub trait PairingSteps: Send + Sync + 'static {
    async fn start(&self, method: RemoteSignerMethod) -> Result<RemoteSignerPairing, OpenError>;
    async fn approve(
        &self,
        pairing_id: u32,
        permissions: Nip46Permissions,
    ) -> Result<(), OpenError>;
    async fn offer(&self, pairing_id: u32) -> Result<SecretText, OpenError>;
    /// Waits for the signer, and answers its account.
    async fn connect(&self, pairing_id: u32) -> Result<String, OpenError>;
    async fn status(&self, pairing_id: u32) -> Result<Nip46Status, OpenError>;
    async fn complete_approval(&self, pairing_id: u32, request_id: String);
    fn cancel(&self, pairing_id: u32);
    /// Signs in with the pairing's account, or gives the pairing to `repair`, the account paired again.
    async fn finish(
        &self,
        pairing_id: u32,
        repair: Option<&PairedAccount>,
    ) -> Result<PairedAccount, OpenError>;
}

struct State {
    /// Which flow this is; a page that closes an earlier one changes nothing.
    flow: u64,
    step: PairingStep,
    method: Option<PairingMethod>,
    link_error: Option<PairingLinkError>,
    link_field: u64,
    pairing: Option<u32>,
    permissions: Option<Nip46Permissions>,
    /// Every attempt has its own, across flows; a replaced one changes nothing.
    attempt: u64,
    /// Where a cleared or finished browser check returns to.
    resume: PairingStep,
    acknowledged: Option<String>,
    /// What the last pairing was opened with, for a retry.
    last_open: Option<RemoteSignerMethod>,
    /// The account that pairs again; a signer for another one is refused.
    repair: Option<PairedAccount>,
    closed: bool,
    version: u64,
}

impl State {
    fn busy(&self) -> bool {
        self.step == PairingStep::SigningIn
    }

    fn view(&self) -> PairingView {
        PairingView {
            version: U64Text(self.version),
            step: self.step.clone(),
            method: self.method,
            link_error: self.link_error,
            link_field: U64Text(self.link_field),
        }
    }

    /// Ends the pairing under way, and every attempt on it.
    fn discard(&mut self, steps: &impl PairingSteps) {
        self.attempt += 1;
        if let Some(id) = self.pairing.take() {
            steps.cancel(id);
        }
    }
}

/// The flow. The core has one; opening it again begins a new one.
pub struct PairingFlow {
    state: Mutex<State>,
    changes: watch::Sender<PairingView>,
}

impl Default for PairingFlow {
    fn default() -> Self {
        let state = State {
            flow: 0,
            step: PairingStep::Choose,
            method: None,
            link_error: None,
            link_field: 0,
            pairing: None,
            permissions: None,
            attempt: 0,
            resume: PairingStep::Connecting,
            acknowledged: None,
            last_open: None,
            repair: None,
            closed: true,
            version: 0,
        };
        let (changes, _) = watch::channel(state.view());
        Self {
            state: Mutex::new(state),
            changes,
        }
    }
}

impl PairingFlow {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> T {
        let mut state = self.lock();
        let answer = change(&mut state);
        state.version += 1;
        let view = state.view();
        drop(state);
        self.changes.send_replace(view);
        answer
    }

    /// A change by the attempt `token`, unless it was replaced. False: it was.
    fn change_for(&self, token: u64, change: impl FnOnce(&mut State)) -> bool {
        if self.lock().attempt != token {
            return false;
        }
        self.change(|state| {
            let current = state.attempt == token;
            if current {
                change(state);
            }
            current
        })
    }

    fn current<T>(&self, token: u64, read: impl FnOnce(&State) -> T) -> Option<T> {
        let state = self.lock();
        (state.attempt == token).then(|| read(&state))
    }

    pub fn view(&self) -> PairingView {
        self.lock().view()
    }

    pub fn follow(&self) -> (PairingView, watch::Receiver<PairingView>) {
        let changes = self.changes.subscribe();
        let view = changes.borrow().clone();
        (view, changes)
    }

    /// Begins a new flow and answers which one it is, ending the one before and its pairing. A sign-in under way
    /// finishes on its own. `link`, from the key field, goes straight to its review.
    pub fn begin<S: PairingSteps>(
        self: &Arc<Self>,
        steps: &Arc<S>,
        repair: Option<PairedAccount>,
        link: Option<String>,
    ) -> u64 {
        let flow = self.change(|state| {
            if state.busy() {
                state.attempt += 1;
                state.pairing = None;
            } else {
                state.discard(steps.as_ref());
            }
            state.flow += 1;
            state.step = PairingStep::Choose;
            state.method = link.as_ref().map(|_| PairingMethod::BunkerLink);
            state.link_error = None;
            state.link_field += 1;
            state.permissions = None;
            state.resume = PairingStep::Connecting;
            state.acknowledged = None;
            state.last_open = None;
            state.repair = repair;
            state.closed = false;
            state.flow
        });
        if let Some(link) = link {
            // The key field sends only what the core called a bunker link, and it is read again when the pairing starts.
            self.open(
                steps,
                RemoteSignerMethod::BunkerLink {
                    link: link.trim().to_owned(),
                },
            );
        }
        flow
    }

    /// The page left flow `flow`. A sign-in under way finishes on its own.
    pub fn close(&self, steps: &impl PairingSteps, flow: u64) {
        {
            let state = self.lock();
            if state.flow != flow || state.closed {
                return;
            }
        }
        self.change(|state| {
            if state.flow != flow {
                return;
            }
            state.closed = true;
            state.last_open = None;
            if !state.busy() {
                state.discard(steps);
            }
        });
    }

    pub async fn send<S: PairingSteps>(
        self: &Arc<Self>,
        steps: &Arc<S>,
        command: PairingCommand,
    ) -> PairingAnswer {
        let handled = match command {
            PairingCommand::Choose { method } => {
                self.choose(steps, method);
                true
            }
            PairingCommand::SubmitLink { link } => {
                self.submit_link(steps, &link);
                true
            }
            PairingCommand::LinkEdited => {
                let wrong = self.lock().link_error.is_some();
                if wrong {
                    self.change(|state| state.link_error = None);
                }
                true
            }
            PairingCommand::Approve => {
                self.approve(steps);
                true
            }
            PairingCommand::Retry => {
                self.retry(steps);
                true
            }
            PairingCommand::ApprovalFinished => {
                self.approval_finished(steps.as_ref()).await;
                true
            }
            PairingCommand::Back => self.back(steps.as_ref()),
        };
        PairingAnswer {
            handled,
            view: self.view(),
        }
    }

    fn choose<S: PairingSteps>(self: &Arc<Self>, steps: &Arc<S>, method: PairingMethod) {
        let open = self.change(|state| {
            if state.closed || state.step != PairingStep::Choose {
                return false;
            }
            state.method = Some(method);
            state.link_error = None;
            if method == PairingMethod::BunkerLink {
                state.step = PairingStep::EnterLink;
            }
            method == PairingMethod::ConnectionCode
        });
        if open {
            self.open(steps, RemoteSignerMethod::ConnectionCode);
        }
    }

    fn submit_link<S: PairingSteps>(self: &Arc<Self>, steps: &Arc<S>, link: &str) {
        let open = self.change(|state| {
            if state.step != PairingStep::EnterLink {
                return false;
            }
            let bunker = is_bunker_link(link);
            state.link_error = (!bunker).then_some(PairingLinkError::NotBunkerLink);
            bunker
        });
        if open {
            self.open(
                steps,
                RemoteSignerMethod::BunkerLink {
                    link: link.trim().to_owned(),
                },
            );
        }
    }

    /// Starts a pairing: its grants are reviewed next.
    fn open<S: PairingSteps>(self: &Arc<Self>, steps: &Arc<S>, method: RemoteSignerMethod) {
        let token = self.change(|state| {
            state.discard(steps.as_ref());
            state.last_open = Some(method.clone());
            state.step = PairingStep::Connecting;
            state.attempt
        });
        let (flow, steps) = (Arc::clone(self), Arc::clone(steps));
        tokio::spawn(async move {
            let link = matches!(method, RemoteSignerMethod::BunkerLink { .. });
            let started = steps.start(method).await.ok();
            let mut kept = false;
            flow.change_for(token, |state| match &started {
                _ if state.closed => {}
                Some(started) => {
                    kept = true;
                    state.pairing = Some(started.pairing_id);
                    state.permissions = Some(started.permissions.clone());
                    state.step = review(started.permissions.clone());
                }
                None if link => {
                    state.link_error = Some(PairingLinkError::Invalid);
                    state.step = PairingStep::EnterLink;
                }
                None => state.step = failed(PairingFailure::Unreachable),
            });
            if let (false, Some(started)) = (kept, started) {
                steps.cancel(started.pairing_id);
            }
        });
    }

    fn approve<S: PairingSteps>(self: &Arc<Self>, steps: &Arc<S>) {
        let reviewed = match &self.lock().step {
            PairingStep::Review { review } => review.permissions.clone(),
            _ => return,
        };
        self.launch(steps, move |flow, steps, id, token| async move {
            steps.approve(id, reviewed).await?;
            flow.pair(&steps, id, token).await
        });
    }

    fn retry<S: PairingSteps>(self: &Arc<Self>, steps: &Arc<S>) {
        let (failure, pairing, last_open) = {
            let state = self.lock();
            let PairingStep::Failed { failure, .. } = state.step else {
                return;
            };
            (failure, state.pairing, state.last_open.clone())
        };
        match (pairing, last_open) {
            _ if failure.starts_over() => {
                self.back(steps.as_ref());
            }
            // A bunker link's secret is spent once it connected: the signer has to give a new one.
            (None, Some(RemoteSignerMethod::BunkerLink { .. })) => self.change(|state| {
                state.link_field += 1;
                state.step = PairingStep::EnterLink;
            }),
            (None, Some(method)) => self.open(steps, method),
            (None, None) => {
                self.back(steps.as_ref());
            }
            (Some(_), _) => self.launch(steps, |flow, steps, id, token| async move {
                flow.pair(&steps, id, token).await
            }),
        }
    }

    async fn approval_finished(&self, steps: &impl PairingSteps) {
        let done = self.change(|state| {
            let PairingStep::Approval { request_id, .. } = &state.step else {
                return None;
            };
            let request_id = request_id.clone();
            state.acknowledged = Some(request_id.clone());
            state.step = state.resume.clone();
            state.pairing.map(|id| (id, request_id))
        });
        if let Some((id, request_id)) = done {
            steps.complete_approval(id, request_id).await;
        }
    }

    /// One screen back, ending a pairing under way. False: the page closes the flow.
    fn back(&self, steps: &impl PairingSteps) -> bool {
        self.change(|state| {
            if state.busy() {
                return true;
            }
            if matches!(state.step, PairingStep::Choose | PairingStep::Done { .. }) {
                return false;
            }
            let from_link = state.step == PairingStep::EnterLink;
            if from_link {
                state.link_field += 1;
            } else {
                state.discard(steps);
            }
            let link_path = state.method == Some(PairingMethod::BunkerLink) && !from_link;
            state.step = if link_path {
                PairingStep::EnterLink
            } else {
                PairingStep::Choose
            };
            true
        })
    }

    /// Runs `block` as a new attempt on the pairing under way; its failure is shown unless it was replaced.
    fn launch<S, F, Fut>(self: &Arc<Self>, steps: &Arc<S>, block: F)
    where
        S: PairingSteps,
        F: FnOnce(Arc<Self>, Arc<S>, u32, u64) -> Fut + Send + 'static,
        Fut: Future<Output = Result<(), OpenError>> + Send + 'static,
    {
        let (id, token) = {
            let mut state = self.lock();
            let Some(id) = state.pairing else { return };
            state.attempt += 1;
            (id, state.attempt)
        };
        let (flow, steps) = (Arc::clone(self), Arc::clone(steps));
        tokio::spawn(async move {
            let Err(error) = block(Arc::clone(&flow), Arc::clone(&steps), id, token).await else {
                return;
            };
            let failure = PairingFailure::of(&error);
            flow.change_for(token, |state| {
                match (failure, state.pairing, &state.permissions) {
                    (None, ..) => {
                        // Cancelled: the flow steps back.
                        state.discard(steps.as_ref());
                        state.step = PairingStep::Choose;
                    }
                    (Some(PairingFailure::PermissionsChanged), Some(_), Some(permissions)) => {
                        state.step = review(permissions.clone());
                    }
                    (Some(failure), ..) => state.step = failed(failure),
                }
            });
        });
    }

    /// Pairs, checks the account, then hands the pairing over. A replaced attempt stops at its next check.
    async fn pair<S: PairingSteps>(
        self: Arc<Self>,
        steps: &Arc<S>,
        id: u32,
        token: u64,
    ) -> Result<(), OpenError> {
        let code = self.lock().method == Some(PairingMethod::ConnectionCode);
        let resume = if code {
            self.change_for(token, |state| state.step = PairingStep::Connecting);
            PairingStep::Waiting {
                offer: steps.offer(id).await?,
            }
        } else {
            PairingStep::Connecting
        };
        self.change_for(token, |state| {
            state.resume = resume.clone();
            state.step = resume;
        });
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(Arc::clone(&self).watch(Arc::clone(steps), id, token, stopped));
        let connected = steps.connect(id).await;
        stop.send_replace(true);
        let account_id_hex = connected?;
        let Some(repair) = self.current(token, |state| state.repair.clone()) else {
            return Ok(());
        };
        if repair
            .as_ref()
            .is_some_and(|repair| !repair.account_id_hex.eq_ignore_ascii_case(&account_id_hex))
        {
            self.change_for(token, |state| {
                state.step = failed(PairingFailure::WrongAccount)
            });
            return Ok(());
        }
        // From here the account may own the pairing: it is never cancelled by the flow.
        let handed = self.change_for(token, |state| {
            state.step = PairingStep::SigningIn;
            state.pairing = None;
        });
        if !handed {
            return Ok(());
        }
        let account = match steps.finish(id, repair.as_ref()).await {
            Ok(account) => account,
            Err(error) => {
                // Nobody took it: it ends here.
                steps.cancel(id);
                return Err(error);
            }
        };
        self.change_for(token, |state| {
            state.last_open = None;
            state.step = PairingStep::Done { account };
        });
        Ok(())
    }

    /// Reads the status for a browser check while the pairing connects.
    async fn watch<S: PairingSteps>(
        self: Arc<Self>,
        steps: Arc<S>,
        id: u32,
        token: u64,
        stopped: watch::Receiver<bool>,
    ) {
        let current = || {
            !*stopped.borrow()
                && self
                    .current(token, |state| {
                        !state.closed && !matches!(state.step, PairingStep::Failed { .. })
                    })
                    .unwrap_or(false)
        };
        while current() {
            let status = steps.status(id).await.ok();
            if !current() {
                return;
            }
            let approval = status
                .as_ref()
                .filter(|status| status.state == Nip46State::Approval)
                .and_then(|status| status.approval.clone());
            match approval {
                Some(approval) if approval.host.is_none() => {
                    // A page that is not https is never opened.
                    self.change_for(token, |state| {
                        state.step = failed(PairingFailure::Unsupported);
                        state.discard(steps.as_ref());
                    });
                    return;
                }
                Some(approval) => {
                    self.change_for(token, |state| {
                        let shown = matches!(&state.step, PairingStep::Approval { request_id, url, .. }
                            if *request_id == approval.request_id && *url == approval.url);
                        if state.acknowledged.as_deref() != Some(approval.request_id.as_str()) && !shown {
                            state.step = PairingStep::Approval {
                                host: approval.host.clone().unwrap_or_default(),
                                url: approval.url,
                                request_id: approval.request_id,
                            };
                        }
                    });
                }
                None if status.is_some() => {
                    let checking = self.current(token, |state| {
                        matches!(state.step, PairingStep::Approval { .. })
                    });
                    if checking == Some(true) {
                        self.change_for(token, |state| state.step = state.resume.clone());
                    }
                }
                None => {}
            }
            tokio::time::sleep(APPROVAL_POLL).await;
        }
    }
}

fn review(permissions: Nip46Permissions) -> PairingStep {
    PairingStep::Review {
        review: Nip46Review::of(permissions),
    }
}

fn failed(failure: PairingFailure) -> PairingStep {
    PairingStep::Failed {
        failure,
        starts_over: failure.starts_over(),
    }
}

/// Follows the flow for the page. When the page lets it go, its flow is closed.
pub struct PairingChanges {
    changes: watch::Receiver<PairingView>,
    closing: Option<Box<dyn FnOnce() + Send>>,
}

impl PairingChanges {
    pub fn new(
        changes: watch::Receiver<PairingView>,
        closing: impl FnOnce() + Send + 'static,
    ) -> Self {
        Self {
            changes,
            closing: Some(Box::new(closing)),
        }
    }
}

impl Drop for PairingChanges {
    fn drop(&mut self) {
        if let Some(closing) = self.closing.take() {
            closing();
        }
    }
}

impl SubscriptionSource for PairingChanges {
    type Item = PairingView;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<PairingView> {
        match self.changes.changed().await {
            Ok(()) => Received::Item(self.changes.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

#[cfg(test)]
#[path = "flow_tests.rs"]
mod tests;
