// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens (docs/invite-protocol.md, sections 5 and 6).
//! The inviter's side: a request whose other person sent one of this device's open tokens is accepted by the app. The
//! joiner's side: the token message after the direct chat is started. Nothing here logs a token.

use std::time::Duration;

use cgka_traits::GroupId;
use marmot_app::{AppError, AppMessageQuery, MarmotAppRuntime};

use super::{
    InviteJoined,
    store::{InviteStore, Refusal},
    token::{self, Token},
};

/// What decides whether a chat is a request a token may accept (section 6, rules 1 to 3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RequestFacts {
    pub my_account_id_hex: String,
    /// `pending_confirmation`, not archived, not disbanded, the account still a member.
    pub pending: bool,
    pub member_ids_hex: Vec<String>,
    pub welcomer_account_id_hex: Option<String>,
    /// The token message's sender.
    pub sender_hex: String,
    /// Whether the account blocks the sender.
    pub sender_blocked: bool,
}

/// Why the chat is no request a token accepts, if it is not.
pub fn request_refusal(facts: &RequestFacts) -> Option<Refusal> {
    if !facts.pending || facts.sender_blocked {
        return Some(Refusal::NotARequest);
    }
    let me = &facts.my_account_id_hex;
    let others: Vec<&String> = facts
        .member_ids_hex
        .iter()
        .filter(|member| !member.eq_ignore_ascii_case(me))
        .collect();
    let mine = facts.member_ids_hex.len() - others.len();
    if facts.member_ids_hex.len() != 2 || mine != 1 {
        return Some(Refusal::InAGroup);
    }
    let other = others[0];
    let sent_the_welcome = facts
        .welcomer_account_id_hex
        .as_deref()
        .is_some_and(|welcomer| welcomer.eq_ignore_ascii_case(other));
    if !facts.sender_hex.eq_ignore_ascii_case(other) || !sent_the_welcome {
        return Some(Refusal::NotTheOtherPerson);
    }
    None
}

/// The first token message of the chat that is not the account's own, as (sender, content, Unix seconds). Only that one
/// counts: a second token in the same chat changes nothing.
fn first_token_message(
    runtime: &MarmotAppRuntime,
    account_ref: &str,
    my_account_id_hex: &str,
    group_id_hex: &str,
) -> Result<Option<(String, String, u64)>, AppError> {
    let query = AppMessageQuery {
        group_id_hex: Some(group_id_hex.to_owned()),
        kinds: Some(vec![token::KIND]),
        limit: None,
    };
    let messages = runtime.messages_with_query(account_ref, query)?;
    Ok(messages
        .into_iter()
        .filter(|message| {
            !message.invalidated && !message.sender.eq_ignore_ascii_case(my_account_id_hex)
        })
        .min_by_key(|message| (message.recorded_at, message.insert_order))
        .map(|message| (message.sender, message.plaintext, message.recorded_at)))
}

/// What became of a chat's token.
#[derive(Debug, PartialEq, Eq)]
pub enum Checked {
    /// Accepted now.
    Joined(InviteJoined),
    /// The chat stays a request (or was no request).
    Refused(Refusal),
    /// It has no token message of the other person.
    NoToken,
    /// The token is spent on this chat, but accepting failed: the next start tries again.
    AcceptFailed,
}

/// Checks one chat of the account, and accepts it when its other person's first token message holds (section 6). Then,
/// in this order: the record becomes `used` in the file, the chat is accepted. A `used` record of this chat and joiner
/// whose chat is still a request is accepted again, so that an acceptance cut short is finished at the next start.
pub async fn check_chat(
    runtime: &MarmotAppRuntime,
    store: &InviteStore,
    account_ref: &str,
    account_id_hex: &str,
    group_id: &GroupId,
) -> Checked {
    let group_id_hex = hex::encode(group_id.as_slice());
    let Ok(Some((sender, content, sent_at))) =
        first_token_message(runtime, account_ref, account_id_hex, &group_id_hex)
    else {
        return Checked::NoToken;
    };
    let Ok(snapshot) = runtime
        .group_conversation_snapshot(account_ref, group_id)
        .await
    else {
        return Checked::Refused(Refusal::NotARequest);
    };
    let group = &snapshot.group;
    let facts = RequestFacts {
        my_account_id_hex: account_id_hex.to_owned(),
        pending: group.pending_confirmation
            && !group.archived
            && !group.disbanded
            && matches!(group.self_membership, marmot_app::SelfMembership::Member),
        member_ids_hex: snapshot
            .members
            .iter()
            .map(|member| member.member_id_hex.clone())
            .collect(),
        welcomer_account_id_hex: group.welcomer_account_id_hex.clone(),
        sender_blocked: runtime
            .is_user_blocked(account_ref, &sender)
            .unwrap_or(true),
        sender_hex: sender,
    };
    if let Some(refusal) = request_refusal(&facts) {
        return Checked::Refused(refusal);
    }
    let Some(token) = token::read_content(&content) else {
        return Checked::Refused(Refusal::Unknown);
    };
    let claimed = store.claim(
        account_id_hex,
        token.as_str(),
        &facts.sender_hex,
        &group_id_hex,
        sent_at,
    );
    let record = match claimed {
        Ok(Ok(record)) => record,
        Ok(Err(refusal)) => return Checked::Refused(refusal),
        // The file could not be written: nothing is spent, and the chat stays a request until the next start.
        Err(_) => return Checked::AcceptFailed,
    };
    if accept(runtime, account_ref, group_id).await.is_err() {
        return Checked::AcceptFailed;
    }
    Checked::Joined(InviteJoined {
        account_id_hex: account_id_hex.to_ascii_lowercase(),
        group_id_hex,
        joiner_account_id_hex: facts.sender_hex.to_ascii_lowercase(),
        for_name: record.for_name,
    })
}

/// How long accepting is tried again while MDK's worker of the account is busy, as it is for a few seconds after a start.
const BUSY_RETRY: Duration = Duration::from_millis(500);
const BUSY_TRIES: u32 = 40;

async fn accept(
    runtime: &MarmotAppRuntime,
    account_ref: &str,
    group_id: &GroupId,
) -> Result<(), AppError> {
    let mut tries = 1;
    loop {
        match runtime.accept_group_invite(account_ref, group_id).await {
            Err(AppError::AccountWorkerBusy) if tries < BUSY_TRIES => {
                tries += 1;
                tokio::time::sleep(BUSY_RETRY).await;
            }
            answer => return answer.map(drop),
        }
    }
}

/// Checks every request of every account of the runtime: for the tokens that came while the app was closed.
pub async fn check_all(runtime: &MarmotAppRuntime, store: &InviteStore) -> Vec<InviteJoined> {
    let mut joined = Vec::new();
    let Ok(accounts) = runtime.accounts().managed_accounts() else {
        return joined;
    };
    for account in accounts {
        let Ok(rows) = runtime.chat_list(&account.label, false) else {
            continue;
        };
        for row in rows.into_iter().filter(|row| row.pending_confirmation) {
            let Ok(group_id) = crate::ids::group_id_from_hex(&row.group_id_hex) else {
                continue;
            };
            let checked = check_chat(
                runtime,
                store,
                &account.label,
                &account.account_id_hex,
                &group_id,
            )
            .await;
            if let Checked::Joined(one) = checked {
                joined.push(one);
            }
        }
    }
    joined
}

/// The joiner's side, after the direct chat is started or found: sends the token message once per chat (section 5). A
/// chat that has a token message of the account's already gets nothing. Answers whether it was sent now.
pub async fn send_token(
    runtime: &MarmotAppRuntime,
    account_ref: &str,
    account_id_hex: &str,
    group_id: &GroupId,
    token: &Token,
) -> Result<bool, AppError> {
    let query = AppMessageQuery {
        group_id_hex: Some(hex::encode(group_id.as_slice())),
        kinds: Some(vec![token::KIND]),
        limit: None,
    };
    let sent_before = runtime
        .messages_with_query(account_ref, query)?
        .iter()
        .any(|message| message.sender.eq_ignore_ascii_case(account_id_hex));
    if sent_before {
        return Ok(false);
    }
    runtime
        .send_custom_event(
            account_ref,
            group_id,
            token::KIND,
            Vec::new(),
            token::content(token),
        )
        .await?;
    Ok(true)
}

#[cfg(test)]
#[path = "accept_tests.rs"]
mod tests;
