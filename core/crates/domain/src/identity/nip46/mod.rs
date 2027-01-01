// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/RemoteSignerStatus.kt,
// RemoteSignerAccounts.kt, AppStateRemoteSigners.kt and AppStateExternalSigners.kt (resume, login, repair);
// ui/onboarding/remotesigner/RemoteSignerPairing.kt and RemoteSignerApproval.kt (the pairing's MDK calls); and MDK
// v0.19.0's crates/marmot-uniffi/src/nip46.rs (Nip46SessionFfi and the nip46_* calls)
//! Remote signers (NIP-46): pairing one, signing in with it or pairing an account again, and the session of an account
//! that signs with one. MDK owns the sessions, their transport and their secrets; this keeps the handles of pairings
//! under way. The commands are in api/nip46.rs. See docs/remote-signer.md.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app::{AppError, Nip46Session};
use serde::{Deserialize, Serialize};
use serde_json::json;
use specta::Type;
use zeroize::Zeroizing;

use crate::{
    accounts::{self, AccountItem, Accounts, SecretText, SignedInAccount},
    error::{CommandError, Nip46Error},
    ipc::{U64Text, redact},
    runtime::{AppRuntime, OpenRuntime},
    scope::SessionState,
    subscriptions::OpenError,
};

pub mod flow;

/// The relays a connection code asks the signer to answer on; signers commonly listen on both. White Noise's.
pub const OFFER_RELAYS: [&str; 2] = ["wss://relay.nsec.app", "wss://nos.lol"];

/// How this app names itself to the signer.
pub const CLIENT_NAME: &str = "peoples.chat";

/// The grants MDK asks the signer for, and their version. Approve exactly what was reviewed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Nip46Permissions {
    pub version: u32,
    /// In MDK's order, such as `sign_event:13` or `nip44_encrypt`.
    pub grants: Vec<String>,
}

impl From<marmot_app::Nip46Permissions> for Nip46Permissions {
    fn from(value: marmot_app::Nip46Permissions) -> Self {
        Self {
            version: value.version,
            grants: value.grants,
        }
    }
}

/// Where a session is, as MDK says.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Nip46State {
    /// Idle, or stopped by `lastError`.
    Unavailable,
    /// The grants have to be reviewed and approved first.
    PermissionApproval,
    Connecting,
    Ready,
    /// The signer asked for a check in the browser.
    Approval,
    Disconnected,
    Cancelled,
    LoggedOut,
    Reconnecting,
    /// The connection code is out, and the signer has not answered yet.
    Listening,
}

impl From<marmot_app::Nip46State> for Nip46State {
    fn from(value: marmot_app::Nip46State) -> Self {
        use marmot_app::Nip46State as Native;
        match value {
            Native::Unavailable => Self::Unavailable,
            Native::PermissionApproval => Self::PermissionApproval,
            Native::Connecting => Self::Connecting,
            Native::Ready => Self::Ready,
            Native::Approval => Self::Approval,
            Native::Disconnected => Self::Disconnected,
            Native::Cancelled => Self::Cancelled,
            Native::LoggedOut => Self::LoggedOut,
            Native::Reconnecting => Self::Reconnecting,
            Native::Listening => Self::Listening,
        }
    }
}

/// The signer's request for a check in the browser.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Nip46Approval {
    pub url: String,
    /// The host of an `https` page, which is the only kind ever opened. None: refuse it and never open it.
    pub host: Option<String>,
    /// What `completeRemoteSigner…Approval` takes once the user is back.
    pub request_id: String,
}
redact!(Nip46Approval);

impl Nip46Approval {
    /// Only while MDK says that the signer waits for the check, with both its page and its request.
    fn of(status: &marmot_app::Nip46Status) -> Option<Self> {
        if status.state != marmot_app::Nip46State::Approval {
            return None;
        }
        let (url, request_id) = (status.auth_url.clone()?, status.request_id.clone()?);
        Some(Self {
            host: approval_host(&url),
            url,
            request_id,
        })
    }
}

/// The host of an https approval page, or None for any other scheme.
pub fn approval_host(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "https" {
        return None;
    }
    parsed
        .host_str()
        .filter(|host| !host.trim().is_empty())
        .map(str::to_owned)
}

/// A pairing's status. No keys, pairing links or request payloads.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Nip46Status {
    pub state: Nip46State,
    pub last_error: Option<Nip46Error>,
    pub approval: Option<Nip46Approval>,
    /// Goes up with every new connection. An approval belongs to its generation only.
    pub generation: U64Text,
}
redact!(Nip46Status);

impl From<marmot_app::Nip46Status> for Nip46Status {
    fn from(value: marmot_app::Nip46Status) -> Self {
        Self {
            approval: Nip46Approval::of(&value),
            state: value.state.into(),
            last_error: value.last_error.map(Into::into),
            generation: U64Text(value.generation),
        }
    }
}

/// How the user pairs a signer.
#[derive(Clone, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RemoteSignerMethod {
    /// A `bunker://` link from the signer, pasted or scanned.
    BunkerLink { link: String },
    /// A `nostrconnect://` code this app makes, for the signer to scan.
    ConnectionCode,
}
redact!(RemoteSignerMethod);

/// A pairing under way, before an account has its session.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSignerPairing {
    /// What the pairing commands take. Of this run of the app only.
    pub pairing_id: u32,
    /// What the user reviews. MDK records that it was shown.
    pub permissions: Nip46Permissions,
}
redact!(RemoteSignerPairing);

/// Whether `value` is a bunker link rather than a key.
pub fn is_bunker_link(value: &str) -> bool {
    value
        .trim()
        .get(..9)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("bunker://"))
}

/// What the app shows for an account that signs with a remote signer: a projection of MDK's local status.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RemoteSignerHealth {
    /// Paired and either connected or idle until the next signing request.
    Paired,
    Connecting,
    Reconnecting,
    /// The signer asked for an extra approval step in the browser.
    ApprovalNeeded,
    /// The required permission set changed; the user must review it again before signing resumes.
    PermissionReview,
    /// The signer or its relays did not answer.
    Unreachable,
    /// The signer declined the last request.
    Declined,
    /// The connection was interrupted; reconnecting or pairing again restores signing.
    Disconnected,
    /// This device's pairing was revoked or ended; pairing again restores signing.
    PairingEnded,
}

impl RemoteSignerHealth {
    /// Whether the account needs the user's help before it can sign again.
    pub fn needs_attention(self) -> bool {
        !matches!(self, Self::Paired | Self::Connecting | Self::Reconnecting)
    }

    /// Whether a pairing exists to disconnect; an ended pairing can only be paired again.
    pub fn can_disconnect(self) -> bool {
        self != Self::PairingEnded
    }

    /// An idle restored session has no error; it connects on the next signing request.
    fn of_error(error: Option<&marmot_app::Nip46Error>) -> Self {
        use marmot_app::Nip46Error as Native;
        match error {
            None => Self::Paired,
            Some(Native::Rejected) => Self::Declined,
            Some(Native::PermissionApprovalRequired) => Self::PermissionReview,
            Some(Native::LoggedOut | Native::Cancelled) => Self::PairingEnded,
            Some(Native::Disconnected | Native::Mismatch) => Self::Disconnected,
            Some(_) => Self::Unreachable,
        }
    }
}

/// What the user can do about an account's signer, in the order the settings offer it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignerAction {
    Retry,
    /// Opens the signer's page for its check.
    OpenApproval,
    /// The user is back from the page: offered once the page was opened, so a check is never confirmed unseen.
    FinishApproval,
    /// Reviews the permissions again.
    Review,
    PairAgain,
    Disconnect,
}

/// Only the way back that fits the state; a signer that works offers Disconnect alone.
fn actions(
    health: RemoteSignerHealth,
    approval: Option<&Nip46Approval>,
    can_disconnect: bool,
) -> Vec<SignerAction> {
    use SignerAction::*;
    let mut actions = match health {
        // A page that is never opened: retrying asks the signer again instead.
        RemoteSignerHealth::ApprovalNeeded if approval.is_none_or(|it| it.host.is_none()) => {
            vec![Retry]
        }
        RemoteSignerHealth::ApprovalNeeded => vec![OpenApproval, FinishApproval],
        RemoteSignerHealth::PermissionReview => vec![Review],
        RemoteSignerHealth::Unreachable
        | RemoteSignerHealth::Declined
        | RemoteSignerHealth::Disconnected => vec![Retry, PairAgain],
        RemoteSignerHealth::PairingEnded => vec![PairAgain],
        RemoteSignerHealth::Paired
        | RemoteSignerHealth::Connecting
        | RemoteSignerHealth::Reconnecting => Vec::new(),
    };
    if can_disconnect {
        actions.push(Disconnect);
    }
    actions
}

/// One account's signer status.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSignerAccountStatus {
    pub health: RemoteSignerHealth,
    pub needs_attention: bool,
    pub can_disconnect: bool,
    /// With `approvalNeeded` only.
    pub approval: Option<Nip46Approval>,
    /// What the user can do. The page leaves out `finishApproval` until it opened the approval's page.
    pub actions: Vec<SignerAction>,
    pub generation: U64Text,
}
redact!(RemoteSignerAccountStatus);

impl RemoteSignerAccountStatus {
    pub fn without_session(health: RemoteSignerHealth) -> Self {
        let can_disconnect = health.can_disconnect();
        Self {
            health,
            needs_attention: health.needs_attention(),
            can_disconnect,
            approval: None,
            actions: actions(health, None, can_disconnect),
            generation: U64Text(0),
        }
    }
}

impl From<marmot_app::Nip46Status> for RemoteSignerAccountStatus {
    fn from(status: marmot_app::Nip46Status) -> Self {
        use marmot_app::Nip46State as Native;
        let approval = Nip46Approval::of(&status);
        let health = match status.state {
            Native::Ready => RemoteSignerHealth::Paired,
            Native::Connecting | Native::Listening => RemoteSignerHealth::Connecting,
            Native::Reconnecting => RemoteSignerHealth::Reconnecting,
            Native::Approval if approval.is_some() => RemoteSignerHealth::ApprovalNeeded,
            Native::Approval => RemoteSignerHealth::Connecting,
            Native::PermissionApproval => RemoteSignerHealth::PermissionReview,
            Native::Disconnected => RemoteSignerHealth::Disconnected,
            Native::Cancelled | Native::LoggedOut => RemoteSignerHealth::PairingEnded,
            Native::Unavailable => RemoteSignerHealth::of_error(status.last_error.as_ref()),
        };
        let can_disconnect = health.can_disconnect();
        Self {
            health,
            needs_attention: health.needs_attention(),
            can_disconnect,
            actions: actions(health, approval.as_ref(), can_disconnect),
            approval,
            generation: U64Text(status.generation),
        }
    }
}

/// The pairings under way. Once an account has the session, MDK keeps it. A handle: its copies are the same pairings.
#[derive(Clone)]
pub struct RemoteSigners {
    pairings: Arc<Mutex<Pairings>>,
    /// Never changed.
    offer_relays: Vec<String>,
}

#[derive(Default)]
struct Pairings {
    next: u32,
    sessions: HashMap<u32, Nip46Session>,
}

const UNKNOWN_PAIRING: CommandError = refused(Nip46Error::Cancelled);

/// The error MDK answers for the same reason.
const fn refused(reason: Nip46Error) -> CommandError {
    CommandError::Nip46 { reason }
}

impl RemoteSigners {
    /// `offer_relays` are those a connection code names.
    pub fn new(offer_relays: Vec<String>) -> Self {
        Self {
            pairings: Arc::default(),
            offer_relays,
        }
    }

    fn pairings(&self) -> MutexGuard<'_, Pairings> {
        self.pairings.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The session of a pairing under way. One that ended or was handed to an account is `Cancelled`, as MDK says of a
    /// session that was cancelled.
    pub fn pairing(&self, pairing_id: u32) -> Result<Nip46Session, CommandError> {
        self.pairings()
            .sessions
            .get(&pairing_id)
            .cloned()
            .ok_or(UNKNOWN_PAIRING)
    }

    /// Takes the session out, for an account to own it. It is never cancelled from here after that.
    fn hand_over(&self, pairing_id: u32) -> Result<Nip46Session, CommandError> {
        self.pairings()
            .sessions
            .remove(&pairing_id)
            .ok_or(UNKNOWN_PAIRING)
    }

    /// Starts a pairing: an MDK session that waits for the user to approve its grants. Nothing is sent yet.
    pub async fn start(
        &self,
        open: &OpenRuntime,
        method: RemoteSignerMethod,
    ) -> Result<RemoteSignerPairing, CommandError> {
        let config = match method {
            RemoteSignerMethod::BunkerLink { link } => {
                let link = Zeroizing::new(link);
                if !is_bunker_link(&link) {
                    return Err(refused(Nip46Error::Invalid));
                }
                Zeroizing::new(json!({ "uri": link.trim(), "name": CLIENT_NAME }).to_string())
            }
            RemoteSignerMethod::ConnectionCode => Zeroizing::new(
                json!({ "relays": self.offer_relays, "name": CLIENT_NAME }).to_string(),
            ),
        };
        let runtime = open.runtime.clone();
        let session = accounts::blocking(move || Ok(runtime.nip46_new(&config)?)).await?;
        let permissions = session.review_permissions().into();
        let mut pairings = self.pairings();
        pairings.next = pairings.next.wrapping_add(1);
        let pairing_id = pairings.next;
        if let Some(replaced) = pairings.sessions.insert(pairing_id, session) {
            replaced.cancel();
        }
        Ok(RemoteSignerPairing {
            pairing_id,
            permissions,
        })
    }

    /// Ends a pairing and forgets it. One that is not known any more is ended already.
    pub fn cancel(&self, pairing_id: u32) {
        if let Some(session) = self.pairings().sessions.remove(&pairing_id) {
            session.cancel();
        }
    }

    /// Signs in with the account of a pairing whose signer was verified (`connect` answered), and makes that account the
    /// active one. MDK saves the session for the account, and sets the account up as it does for a key.
    pub async fn sign_in(
        &self,
        runtime: &AppRuntime,
        session_state: &SessionState,
        accounts: &Accounts,
        pairing_id: u32,
    ) -> Result<SignedInAccount, OpenError> {
        let _change = accounts.change().await;
        let request = session_state.request();
        let lease = runtime.lease_for_user().await?;
        // MDK refuses any other, and the pairing stays for a retry.
        if self.pairing(pairing_id)?.status().state != marmot_app::Nip46State::Ready {
            return Err(refused(Nip46Error::Unavailable).into());
        }
        let session = self.hand_over(pairing_id)?;
        let setup = accounts::setup_request(&lease, None);
        let account = lease
            .runtime
            .nip46_login(
                session,
                setup.default_relays,
                setup.bootstrap_relays,
                setup.inbox_relays,
            )
            .await?;
        let entered = accounts
            .enter(&lease, session_state, request, &account.account_id_hex)
            .await?;
        Ok(entered)
    }

    /// Gives an account that signs with a remote signer the session of a new pairing with that signer. The old pairing
    /// is removed first, as MDK asks; the account and its history stay. A signer for another account is `mismatch`,
    /// and changes nothing.
    pub async fn pair_again(
        &self,
        open: &OpenRuntime,
        accounts: &Accounts,
        pairing_id: u32,
        account_ref: &str,
    ) -> Result<(), CommandError> {
        let _change = accounts.change().await;
        let account = remote_signer_account(open, account_ref).await?;
        let session = self.pairing(pairing_id)?;
        let user = session.public_key()?.to_hex();
        if !user.eq_ignore_ascii_case(&account.account_id_hex) {
            return Err(refused(Nip46Error::Mismatch));
        }
        let session = self.hand_over(pairing_id)?;
        // A failed removal leaves the old pairing attached, and the new one is not used.
        open.runtime.nip46_remove(&account.label).await?;
        open.runtime.nip46_register(&account.label, session).await?;
        Ok(())
    }
}

/// The account, if it signs with a remote signer. There is no other external signer in this app.
async fn remote_signer_account(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<AccountItem, CommandError> {
    let account = accounts::resolve(open, account_ref).await?;
    if account.external_signing {
        Ok(account)
    } else {
        Err(refused(Nip46Error::Unavailable))
    }
}

/// What resuming one account's MDK-owned session found.
pub enum Resumed {
    Session(Nip46Session),
    /// MDK has no session for it: the pairing was ended, by a disconnect or a sign-out.
    Absent,
    /// The session could not be read back.
    Unresolved,
}

/// Reads the account's session back, from MDK's memory or else from its storage. Contacts nobody.
pub async fn resume(open: &OpenRuntime, account: &AccountItem) -> Resumed {
    match open.runtime.nip46_resume(&account.label).await {
        Ok(session) => Resumed::Session(session),
        Err(AppError::Nip46(marmot_app::Nip46Error::Unavailable)) => Resumed::Absent,
        Err(_) => Resumed::Unresolved,
    }
}

/// The account's session, or why there is none.
async fn session_of(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<Result<Nip46Session, RemoteSignerAccountStatus>, CommandError> {
    let account = remote_signer_account(open, account_ref).await?;
    Ok(match resume(open, &account).await {
        Resumed::Session(session) => Ok(session),
        Resumed::Absent => Err(RemoteSignerAccountStatus::without_session(
            RemoteSignerHealth::PairingEnded,
        )),
        Resumed::Unresolved => Err(RemoteSignerAccountStatus::without_session(
            RemoteSignerHealth::Unreachable,
        )),
    })
}

/// The status of an account's signer; None when the account does not sign with one.
pub async fn account_status(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<Option<RemoteSignerAccountStatus>, CommandError> {
    let account = accounts::resolve(open, account_ref).await?;
    if !account.external_signing {
        return Ok(None);
    }
    Ok(Some(match session_of(open, account_ref).await? {
        Ok(session) => session.status().into(),
        Err(status) => status,
    }))
}

/// Connects the account's signer again. The status says how that went; only a missing account fails.
pub async fn reconnect(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<RemoteSignerAccountStatus, CommandError> {
    match session_of(open, account_ref).await? {
        Ok(session) => {
            // The status carries the outcome.
            let _ = session.connect_async().await;
            Ok(session.status().into())
        }
        Err(status) => Ok(status),
    }
}

/// Records the grant set the user is about to review again, for an account whose grants changed.
pub async fn review_permissions(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<Nip46Permissions, CommandError> {
    let session = session_of(open, account_ref)
        .await?
        .map_err(|_| refused(Nip46Error::Unavailable))?;
    Ok(session.review_permissions().into())
}

/// Approves exactly the reviewed grant set, then reconnects so that signing resumes.
pub async fn approve_permissions(
    open: &OpenRuntime,
    account_ref: &str,
    permissions: Nip46Permissions,
) -> Result<RemoteSignerAccountStatus, CommandError> {
    let session = session_of(open, account_ref)
        .await?
        .map_err(|_| refused(Nip46Error::Unavailable))?;
    approve(&session, permissions).await?;
    session.connect_async().await?;
    Ok(session.status().into())
}

/// MDK writes the approval to the session's storage.
pub async fn approve(
    session: &Nip46Session,
    permissions: Nip46Permissions,
) -> Result<(), CommandError> {
    let session = session.clone();
    accounts::blocking(move || {
        Ok(session.approve_permissions(permissions.version, permissions.grants)?)
    })
    .await
}

/// The user is back from the signer's page. The request still waits for the signer's own answer; a stale one is ignored.
pub async fn complete_approval(
    open: &OpenRuntime,
    account_ref: &str,
    request_id: &str,
) -> Result<RemoteSignerAccountStatus, CommandError> {
    match session_of(open, account_ref).await? {
        Ok(session) => {
            let _ = session.complete_auth(request_id);
            Ok(session.status().into())
        }
        Err(status) => Ok(status),
    }
}

/// Ends this device's pairing without removing the account: MDK asks the signer to forget this device, and erases the
/// local connection key either way. Signing stays paused until the user pairs again.
pub async fn disconnect(
    open: &OpenRuntime,
    account_ref: &str,
) -> Result<RemoteSignerAccountStatus, CommandError> {
    if let Ok(session) = session_of(open, account_ref).await? {
        // MDK erased the pairing whether or not the signer heard of it.
        let _ = accounts::blocking(move || Ok(session.logout()?)).await;
    }
    Ok(RemoteSignerAccountStatus::without_session(
        RemoteSignerHealth::PairingEnded,
    ))
}

/// Removes the account's pairing here, without asking the signer and without removing the account or its history.
pub async fn remove(open: &OpenRuntime, account_ref: &str) -> Result<(), CommandError> {
    let account = remote_signer_account(open, account_ref).await?;
    Ok(open.runtime.nip46_remove(&account.label).await?)
}

/// The connection code to show, once the grants were approved. MDK listens for the signer before it answers.
pub async fn offer(session: &Nip46Session) -> Result<SecretText, CommandError> {
    let offer = session.pairing_offer().await?;
    Ok(SecretText::new(offer))
}

#[cfg(test)]
mod tests;
