// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens: see docs/invite-protocol.md.
//! One-time invite links: the inviter makes, lists and turns them off; the joiner's app sends the token after starting
//! the direct chat. Accepting is not a command: `invites::follow` does it and tells `inviteJoined`.

use crate::{
    Core,
    error::CommandError,
    ids::group_id_from_hex,
    invites::{self, InviteErrorCode, store::TurnOffRefusal, token::Token},
};
pub use crate::{
    invites::{Invite, InviteError},
    ipc::U64Text,
};

crate::api! { $ invites as invites_api;
    /// Makes an invite link for one person, kept on this device: `https://on.peoples.chat/<npub>#<token>`. `forName` is the
    /// inviter's own note of whom it is for; blank is none.
    async fn make_invite(core, scope_id: U64Text, for_name: Option<String>) -> Result<Invite, InviteError>;

    /// The account's invites on this device, the newest first.
    async fn invites(core, scope_id: U64Text) -> Result<Vec<Invite>, InviteError>;

    /// Turns an invite off: a token that comes later leads to a request. `inviteSpent` for a used one.
    async fn turn_off_invite(core, scope_id: U64Text, token: String) -> Result<Invite, InviteError>;

    /// The joiner's side of an invite link: after `startDirectConversation` with the link's person, sends the link's token in
    /// that chat as a hidden message. Once per chat: answers false, and sends nothing, when the account sent one there before.
    async fn send_invite_token(core, scope_id: U64Text, group_id_hex: String, token: String)
        -> Result<bool, InviteError>;
}

pub async fn make_invite(
    core: &Core,
    scope_id: U64Text,
    for_name: Option<String>,
) -> Result<Invite, InviteError> {
    let store = invites::store(core.runtime())?;
    let account = core
        .session()
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    let now = invites::now_secs();
    let record = store
        .make(&account, for_name, now)
        .map_err(|_| InviteError::of(InviteErrorCode::InvitesUnwritable))?;
    core.invite_changes().tell(&account);
    Ok(Invite::new(record, &account, now))
}

pub async fn invites(core: &Core, scope_id: U64Text) -> Result<Vec<Invite>, InviteError> {
    let store = invites::store(core.runtime())?;
    let account = core
        .session()
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    let now = invites::now_secs();
    Ok(store
        .list(&account)
        .into_iter()
        .map(|record| Invite::new(record, &account, now))
        .collect())
}

pub async fn turn_off_invite(
    core: &Core,
    scope_id: U64Text,
    token: String,
) -> Result<Invite, InviteError> {
    let store = invites::store(core.runtime())?;
    let account = core
        .session()
        .scope(scope_id.into())?
        .account()
        .account_id_hex
        .clone();
    let now = invites::now_secs();
    match store.turn_off(&account, &token, now) {
        Ok(Ok(record)) => {
            core.invite_changes().tell(&account);
            Ok(Invite::new(record, &account, now))
        }
        Ok(Err(TurnOffRefusal::Unknown)) => Err(InviteError::of(InviteErrorCode::InviteUnknown)),
        Ok(Err(TurnOffRefusal::Used)) => Err(InviteError::of(InviteErrorCode::InviteSpent)),
        Err(_) => Err(InviteError::of(InviteErrorCode::InvitesUnwritable)),
    }
}

pub async fn send_invite_token(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    token: String,
) -> Result<bool, InviteError> {
    let token = Token::parse(&token).ok_or(InviteError::of(InviteErrorCode::InviteTokenInvalid))?;
    let group_id = group_id_from_hex(&group_id_hex)?;
    let lease = core.runtime().lease_for_user().await?;
    let scope = core.session().scope(scope_id.into())?;
    let account = scope.account();
    let sent = invites::send_token(
        &lease.runtime,
        &account.account_ref,
        &account.account_id_hex,
        &group_id,
        &token,
    )
    .await
    .map_err(CommandError::from)?;
    Ok(sent)
}

#[cfg(test)]
#[path = "invites_tests.rs"]
pub(crate) mod command_tests;
