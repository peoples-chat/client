// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (polls) and timeline.rs (votes)
//! Polls. Every command names the scope it is for, as those in messages.rs do. See docs/mutations.md.

use std::sync::Arc;

use super::messages::{for_user, local, message_id, reply_tags};
use crate::{
    Core,
    conversation::timeline_record,
    ids::group_id_from_hex,
    messages::newest_second,
    polls::{
        choice, draft,
        votes::{self, VotesChanges, VotesCommands},
    },
    subscriptions::{Opening, SubscriptionId},
};
pub use crate::{
    api::Sink,
    conversation::PollType,
    error::CommandError,
    ipc::U64Text,
    messages::SendSummary,
    polls::{
        PollVotePage,
        votes::{PollVotes, VoteGroup, Voter},
    },
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ polls as polls_api;
    /// Asks a group, as the user wrote it: the question and the options lose their controls and the spaces around them,
    /// and an option left blank does not count. What is wrong is `PollRefused`, and nothing is sent: a question, 2 to
    /// 10 options, at most 1024 and 256 bytes, no two options that differ only in capitals or accents (`limits` has
    /// the numbers). The options' ids are `"0"` to `"9"`. It closes `lastsSeconds` from now, at most 30 days; never
    /// when that is null. It answers `replyTo` when that names a message.
    async fn create_poll(core, scope_id: U64Text, group_id_hex: String, question: String, options: Vec<String>,
        poll_type: PollType, lasts_seconds: Option<u32>, reply_to: Option<String>) -> Result<SendSummary, OpenError>;

    /// Votes in an open poll, or replaces what the account voted for. At least one option; only one of a `singleChoice` poll.
    async fn cast_poll_vote(core, scope_id: U64Text, group_id_hex: String, poll_event_id_hex: String,
        option_ids: Vec<String>) -> Result<SendSummary, OpenError>;

    /// A press on an option of an open poll: in a poll of one choice the account votes for it, in one of several it takes
    /// it in or out of its vote, from what the poll shows with the account's votes on their way. Nothing when nothing would
    /// be chosen then, or the message is no poll the account can vote in. The vote shows on the window's row as
    /// `pendingSelection` until MDK's row has it, and goes when MDK refuses it.
    async fn vote_in_poll(core, scope_id: U64Text, group_id_hex: String, poll_event_id_hex: String, option_id: String)
        -> Result<(), OpenError>;

    /// Who votes for what, 1 to 100 votes. For more, both `after` fields come from the last vote there is. Blocked people are in
    /// it, since the tally counts them. Nothing for a message that is hidden, deleted or no poll.
    async fn poll_votes(core, scope_id: U64Text, group_id_hex: String, poll_event_id_hex: String,
        after_voted_at: Option<u32>, after_voter_account_id_hex: Option<String>, limit: u32)
        -> Result<PollVotePage, OpenError>;

    /// Who voted for what in a poll, as the votes sheet shows it: every option and who chose it, with who the account
    /// blocked marked, a page of 50 at a time. Read again from the start, as many as there were, when MDK says the chat
    /// changed and when the runtime runs again. `poll` is null once the poll is deleted or is none.
    async fn open_poll_votes(core, scope_id: U64Text, group_id_hex: String, poll_event_id_hex: String,
        channel: Sink<PollVotes>) -> Result<OpenedSubscription<PollVotes>, OpenError>;

    /// The next page of an open votes sheet, or, after a read failed, that read again. Nothing while there is no more.
    fn more_poll_votes(core, sub_id: U64Text) -> Result<(), CommandError>;
}

pub async fn open_poll_votes(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    poll_event_id_hex: String,
    channel: Sink<PollVotes>,
) -> Result<OpenedSubscription<PollVotes>, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let poll = message_id(poll_event_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let (first, commands, shown, changes, asked) = votes::opened();
    tokio::spawn(votes::keep(
        core.weak(),
        Arc::downgrade(&scope),
        chat,
        poll,
        shown,
        asked,
    ));
    core.registry().open(
        ticket,
        Opening {
            source: VotesChanges(changes),
            snapshot: first,
            commands,
            convert: |votes| votes,
            sink: channel,
        },
    )
}

pub fn more_poll_votes(core: &Core, sub_id: U64Text) -> Result<(), CommandError> {
    let handle = core
        .registry()
        .handle::<VotesCommands, PollVotes>(SubscriptionId::from(sub_id))
        .ok_or(CommandError::Runtime {
            details: "the votes are not open".to_owned(),
        })?;
    handle.commands().more();
    Ok(())
}

#[allow(clippy::too_many_arguments)] // as many as the front end gives
pub async fn create_poll(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    question: String,
    options: Vec<String>,
    poll_type: PollType,
    lasts_seconds: Option<u32>,
    reply_to: Option<String>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let message_tags = reply_tags(reply_to)?;
    let (question, options) =
        draft::checked(&question, &options).map_err(|issue| CommandError::PollRefused { issue })?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    let ends_at = lasts_seconds.map(|seconds| now + u64::from(seconds));
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let newest = newest_second(&lease, &scope.account().account_ref, &group_id_hex).await;
    // It answers once it was published.
    let sent = scope.sends().started(&group_id_hex, newest, || {
        lease.runtime.create_tagged_poll(
            &scope.account().account_ref,
            &group,
            question,
            options,
            poll_type.into(),
            ends_at,
            message_tags,
        )
    });
    Ok(sent.await?.into())
}

pub async fn vote_in_poll(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    poll_event_id_hex: String,
    option_id: String,
) -> Result<(), OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let poll = message_id(poll_event_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let own = scope.account().account_id_hex.clone();
    let row = {
        let (chat, poll) = (chat.clone(), poll.clone());
        local(core.runtime(), &scope, move |open, account| {
            open.runtime.timeline_message(account, &chat, &poll)
        })
        .await?
    };
    let Some(record) = row.map(|row| timeline_record(&row, Some(&own))) else {
        return Ok(());
    };
    let Some(projection) = record.poll.filter(|_| record.actions.vote) else {
        return Ok(());
    };
    let pending = scope.outbox().pending();
    let current = pending
        .vote_of(&poll)
        .unwrap_or_else(|| projection.local_selection.clone());
    let Some(selection) = choice::toggled(&current, &option_id, &projection) else {
        return Ok(());
    };
    let number = pending.begin_vote(&chat, &poll, selection.clone());
    let sent = cast_poll_vote(core, scope_id, group_id_hex, poll.clone(), selection).await;
    pending.end_vote(&chat, &poll, number, sent.is_err());
    sent.map(drop)
}

pub async fn cast_poll_vote(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    poll_event_id_hex: String,
    option_ids: Vec<String>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let poll = message_id(poll_event_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn poll_votes(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    poll_event_id_hex: String,
    after_voted_at: Option<u32>,
    after_voter_account_id_hex: Option<String>,
    limit: u32,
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
    let scope = core.session().scope(scope_id.into())?;
    let page = local(core.runtime(), &scope, move |open, account| {
        open.runtime
            .poll_votes(account, &group, &poll, after, limit as usize)
    })
    .await?;
    Ok(page.into())
}
