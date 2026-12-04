// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (polls) and timeline.rs (votes)
//! Polls. Every command names the scope it is for, as those in messages.rs do. See docs/mutations.md.

use tauri::State;

use super::messages::{for_user, local, message_id};
use crate::{
    conversation::PollType,
    error::CommandError,
    ids::group_id_from_hex,
    ipc::U64Text,
    messages::{SendSummary, newest_second},
    polls::PollVotePage,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// Asks a group. 2 to 10 options, whose ids are `"0"` to `"9"`. `endsAt` is in the future, at most 30 days ahead.
/// `messageTags` are others, such as a reply's `e`: at most 32 with the poll's own, which they cannot be.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn create_poll(
    scope_id: U64Text,
    group_id_hex: String,
    question: String,
    options: Vec<String>,
    poll_type: PollType,
    ends_at: Option<u32>,
    message_tags: Vec<Vec<String>>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let newest = newest_second(&lease, &scope.account().account_ref, &group_id_hex).await;
    // It answers once it was published.
    let sent = scope.sends().started(&group_id_hex, newest, || {
        lease.runtime.create_tagged_poll(
            &scope.account().account_ref,
            &group,
            question,
            options,
            poll_type.into(),
            ends_at.map(u64::from),
            message_tags,
        )
    });
    Ok(sent.await?.into())
}

/// Votes in an open poll, or replaces what the account voted for. At least one option; only one of a `singleChoice` poll.
#[tauri::command]
#[specta::specta]
pub async fn cast_poll_vote(
    scope_id: U64Text,
    group_id_hex: String,
    poll_event_id_hex: String,
    option_ids: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let poll = message_id(poll_event_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    // A voter's newest vote counts, by its second and then by chance: a vote that replaces another one of the same second
    // lost half of the time (#1037). It answers once it was published. Others' messages do not matter to a vote.
    let sent = scope.sends().started(&group_id_hex, 0, || {
        lease
            .runtime
            .cast_poll_vote(account, &group, poll, option_ids)
    });
    Ok(sent.await?.into())
}

/// Who votes for what, 1 to 100 votes. For more, both `after` fields come from the last vote there is. Blocked people are in
/// it, since the tally counts them. Nothing for a message that is hidden, deleted or no poll.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn poll_votes(
    scope_id: U64Text,
    group_id_hex: String,
    poll_event_id_hex: String,
    after_voted_at: Option<u32>,
    after_voter_account_id_hex: Option<String>,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<PollVotePage, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let poll = message_id(poll_event_id_hex)?;
    let after = match (after_voted_at, after_voter_account_id_hex) {
        (Some(at), Some(voter)) => Some((u64::from(at), voter)),
        (None, None) => None,
        _ => {
            return Err(CommandError::Runtime {
                details: "poll vote cursor requires timestamp and voter".to_owned(),
            }
            .into());
        }
    };
    let scope = session.scope(scope_id.into())?;
    let page = local(&runtime, &scope, move |open, account| {
        open.runtime
            .poll_votes(account, &group, &poll, after, limit as usize)
    })
    .await?;
    Ok(page.into())
}

area_commands!($ polls [create_poll, cast_poll_vote, poll_votes]);
