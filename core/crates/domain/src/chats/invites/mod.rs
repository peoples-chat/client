// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens: this area follows docs/invite-protocol.md. Its file is kept as
// core/crates/domain/src/notify/preferences.rs keeps its own, and MDK's events are followed as groups/lifecycle/events.rs does.
//! One-time invite links (`https://on.peoples.chat/<npub>#<token>`): made, listed and turned off by the inviter, carried
//! by the joiner's app as a hidden message of kind 9910, and honoured by the inviter's app, which accepts the request by
//! itself. The commands are in api/invites.rs. Nothing here logs a token or a full link.

pub mod accept;
pub mod store;
pub mod token;

use nostr::prelude::{PublicKey, ToBech32};
use serde::{Deserialize, Serialize};
use specta::Type;

pub use accept::{Checked, check_all, check_chat, send_token};
pub use store::{InviteRecord, InviteStore, LIFETIME_SECS, RecordState, Refusal};
pub use token::{KIND, is_token_message};

use crate::{chats::list::EpochMs, ipc::redact, runtime::AppRuntime, subscriptions::OpenError};

/// Where an invite stands, as the inviter's list shows it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum InviteState {
    /// Can still be used.
    Open,
    /// Somebody joined with it.
    Used,
    /// Turned off by the inviter.
    Off,
    /// Not used within 7 days of being made.
    Expired,
}

/// One of the account's invites on this device, the newest first in `invites`.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Invite {
    /// What `turnOffInvite` takes.
    pub token: String,
    /// `https://on.peoples.chat/<npub>#<token>`, to share again while it is open.
    pub link: String,
    /// The inviter's own note of whom it is for.
    pub for_name: Option<String>,
    pub made_at_ms: EpochMs,
    /// 7 days after it was made.
    pub expires_at_ms: EpochMs,
    pub state: InviteState,
    /// Who joined with it, once used.
    pub used_by_account_id_hex: Option<String>,
    /// The chat it opened, once used.
    pub group_id_hex: Option<String>,
}
redact!(Invite);

impl Invite {
    /// The record as the account `account_id_hex` sees it at `now` (Unix seconds).
    pub fn new(record: InviteRecord, account_id_hex: &str, now: u64) -> Self {
        let expired = record.expired_at(now);
        let (state, used_by, group) = match record.state {
            RecordState::Used {
                by_account_id_hex,
                group_id_hex,
                ..
            } => (
                InviteState::Used,
                Some(by_account_id_hex),
                Some(group_id_hex),
            ),
            RecordState::Off { .. } => (InviteState::Off, None, None),
            RecordState::Open if expired => (InviteState::Expired, None, None),
            RecordState::Open => (InviteState::Open, None, None),
        };
        let ms = |secs: u64| EpochMs(i64::try_from(secs.saturating_mul(1000)).unwrap_or(i64::MAX));
        Self {
            link: token::link(&npub(account_id_hex), &record.token),
            token: record.token,
            for_name: record.for_name,
            made_at_ms: ms(record.made_at),
            expires_at_ms: ms(record.made_at.saturating_add(LIFETIME_SECS)),
            state,
            used_by_account_id_hex: used_by,
            group_id_hex: group,
        }
    }
}

/// The account's `npub`, or its hex when it is no key (it always is one).
pub fn npub(account_id_hex: &str) -> String {
    PublicKey::from_hex(account_id_hex.trim())
        .ok()
        .and_then(|key| key.to_bech32().ok())
        .unwrap_or_else(|| account_id_hex.to_owned())
}

/// Somebody joined with one of the account's invite links: the app accepted their request, and `groupIdHex` is now a
/// chat on both sides.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InviteJoined {
    pub account_id_hex: String,
    pub group_id_hex: String,
    pub joiner_account_id_hex: String,
    /// The inviter's note of whom the invite was for, when there is one.
    pub for_name: Option<String>,
}
redact!(InviteJoined);

/// An account's invites changed on this device: one was made, turned off or used. Its id in hex. What shows the card
/// about people reads them again (`chats/list/first_days.rs`).
#[derive(Clone)]
pub struct InviteChanges(tokio::sync::broadcast::Sender<String>);

impl Default for InviteChanges {
    fn default() -> Self {
        Self(tokio::sync::broadcast::channel(16).0)
    }
}

impl InviteChanges {
    pub fn tell(&self, account_id_hex: &str) {
        // Nothing follows them: nobody to tell.
        let _ = self.0.send(account_id_hex.to_owned());
    }

    pub fn follow(&self) -> tokio::sync::broadcast::Receiver<String> {
        self.0.subscribe()
    }
}

/// Why an invite command did nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum InviteErrorCode {
    /// No invite of the account has that token.
    InviteUnknown,
    /// The invite was used: it cannot be turned off.
    InviteSpent,
    /// Not a token: 22 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `-` and `_`.
    InviteTokenInvalid,
    /// The file could not be written. Nothing changed.
    InvitesUnwritable,
    /// The app has no folder to keep them in.
    InvitesUnavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
pub struct InviteFailure {
    pub code: InviteErrorCode,
}

/// What an invite command fails with. Carries no token.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(untagged)]
pub enum InviteError {
    Invite(InviteFailure),
    Open(OpenError),
}

impl InviteError {
    pub const fn of(code: InviteErrorCode) -> Self {
        Self::Invite(InviteFailure { code })
    }
}

impl<E: Into<OpenError>> From<E> for InviteError {
    fn from(error: E) -> Self {
        Self::Open(error.into())
    }
}

/// The invites in the folder the runtime opens. Without one (no data directory) `invitesUnavailable`.
pub fn store(runtime: &AppRuntime) -> Result<InviteStore, InviteError> {
    runtime
        .host()
        .app_data()
        .map(InviteStore::in_folder)
        .ok_or(InviteError::of(InviteErrorCode::InvitesUnavailable))
}

/// Unix seconds now.
pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Follows every runtime the app opens, one after the other: each time one opens, every request of every account is
/// checked for a token that came while the app was closed; then each token message is checked as it arrives.
pub async fn follow(runtime: AppRuntime, joined: impl Fn(InviteJoined)) {
    let Some(store) = runtime.host().app_data().map(InviteStore::in_folder) else {
        return;
    };
    let mut states = runtime.subscribe();
    loop {
        states.borrow_and_update();
        // Subscribed before the requests are read, so that no token falls between. The lease is not held while
        // waiting: the runtime could not be suspended.
        let events = match runtime.lease() {
            Ok(lease) => {
                let events = lease.runtime.subscribe_events();
                for one in check_all(&lease.runtime, &store).await {
                    joined(one);
                }
                Some(events)
            }
            Err(_) => None,
        };
        if let Some(mut events) = events {
            while let Some(event) = events.recv().await {
                let marmot_app::MarmotAppEvent::MessageReceived(received) = event else {
                    continue;
                };
                if !is_token_message(received.message.kind) {
                    continue;
                }
                let Ok(lease) = runtime.lease() else {
                    continue;
                };
                let checked = check_chat(
                    &lease.runtime,
                    &store,
                    &received.account_label,
                    &received.account_id_hex,
                    &received.message.group_id,
                )
                .await;
                if let Checked::Joined(one) = checked {
                    joined(one);
                }
            }
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}
