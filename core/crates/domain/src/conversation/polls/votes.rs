// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/PollVotesViewModel.swift
//! Who voted for what in one poll, as the votes sheet shows it: a page at a time, read again from the start when the chat
//! changes, by option, with who the account blocked marked. One read at a time: what is asked meanwhile comes after.

use std::{collections::BTreeSet, future::Future, sync::Weak};

use marmot_app as app;
use serde::Serialize;
use specta::Type;
use tokio::sync::{mpsc, watch};

use super::{PollVote, PollVotePage};
use crate::{
    api::messages::local,
    conversation::{PollOptionResult, PollProjection, follow::ChatChanges},
    door::WeakCore,
    ipc::redact,
    scope::AccountScope,
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// Votes asked for at once. MDK takes 1 to 100.
pub const PAGE: usize = 50;
/// A read from the start reads no more pages than this, however many there were.
pub const MAX_REFRESH_PAGES: usize = 20;

/// Somebody who voted for an option.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Voter {
    pub account_id_hex: String,
    #[specta(type = u32)]
    pub voted_at: u64,
    /// The account blocked them. They stay: the tally counts them.
    pub blocked: bool,
}
redact!(Voter);

/// An option and who voted for it, in MDK's order. Who chose several is under each.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoteGroup {
    pub option: PollOptionResult,
    pub voters: Vec<Voter>,
}
redact!(VoteGroup);

/// What the sheet shows.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PollVotes {
    /// None until it was read, and once it is gone.
    pub poll: Option<PollProjection>,
    /// The poll was deleted, or is none.
    pub gone: bool,
    /// Every option, also those nobody chose.
    pub groups: Vec<VoteGroup>,
    /// How many of those who voted were read.
    pub voters: u32,
    pub has_more_after: bool,
    pub loading: bool,
    /// The last read failed: what was read before stays, and `morePollVotes` tries it again.
    pub failed: bool,
    /// A first page came: no votes means that there are none.
    pub has_loaded: bool,
}
redact!(PollVotes);

type Cursor = (u64, String);

/// A read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Operation {
    First,
    Next(Cursor),
    /// The same votes again, and at least a page.
    Refresh,
}

/// The votes read, and where the next page starts.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct Votes {
    pub votes: Vec<PollVote>,
    pub cursor: Option<Cursor>,
    pub has_more_after: bool,
    pub has_loaded: bool,
}

/// One page, or as many as it takes to have `target` votes, each voter once.
pub async fn read_pages<F, Fut>(
    mut page: F,
    after: Option<Cursor>,
    target: usize,
) -> Result<Votes, OpenError>
where
    F: FnMut(Option<Cursor>, usize) -> Fut,
    Fut: Future<Output = Result<PollVotePage, OpenError>>,
{
    let mut read = Votes {
        cursor: after,
        has_loaded: true,
        ..Votes::default()
    };
    for _ in 0..MAX_REFRESH_PAGES {
        let next = page(read.cursor.clone(), PAGE).await?;
        if let Some(last) = next.votes.last() {
            read.cursor = Some((last.voted_at, last.voter_account_id_hex.clone()));
        }
        // After an empty page the next one would be the same.
        read.has_more_after = next.has_more_after && !next.votes.is_empty();
        for vote in next.votes {
            if !read
                .votes
                .iter()
                .any(|known| known.voter_account_id_hex == vote.voter_account_id_hex)
            {
                read.votes.push(vote);
            }
        }
        if !read.has_more_after || read.votes.len() >= target {
            break;
        }
    }
    Ok(read)
}

impl Votes {
    /// What there is after `operation` read `read`.
    pub fn after(&self, operation: &Operation, read: Self) -> Self {
        let Operation::Next(_) = operation else {
            return read;
        };
        let mut votes = self.votes.clone();
        for vote in read.votes {
            if !votes
                .iter()
                .any(|known| known.voter_account_id_hex == vote.voter_account_id_hex)
            {
                votes.push(vote);
            }
        }
        Self {
            votes,
            cursor: read.cursor.or_else(|| self.cursor.clone()),
            has_more_after: read.has_more_after,
            has_loaded: true,
        }
    }

    /// What to read for `operation`: from where, and how many to have.
    pub fn target(&self, operation: &Operation) -> (Option<Cursor>, usize) {
        match operation {
            Operation::First => (None, 1),
            Operation::Next(cursor) => (Some(cursor.clone()), 1),
            Operation::Refresh => (None, self.votes.len().max(PAGE)),
        }
    }
}

/// Every option of `poll` and who voted for it.
pub fn groups(
    poll: &PollProjection,
    votes: &[PollVote],
    blocked: &BTreeSet<String>,
) -> Vec<VoteGroup> {
    poll.options
        .iter()
        .map(|option| VoteGroup {
            option: option.clone(),
            voters: votes
                .iter()
                .filter(|vote| vote.option_ids.contains(&option.id))
                .map(|vote| Voter {
                    account_id_hex: vote.voter_account_id_hex.clone(),
                    voted_at: vote.voted_at,
                    blocked: blocked.contains(&vote.voter_account_id_hex.to_lowercase()),
                })
                .collect(),
        })
        .collect()
}

/// What the poll is known to be.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Known {
    /// Not read yet.
    Nothing,
    Poll(PollProjection),
    Gone,
}

/// What the sheet shows of what was read.
pub fn shown(
    poll: &Known,
    votes: &Votes,
    blocked: &BTreeSet<String>,
    loading: bool,
    failed: bool,
) -> PollVotes {
    let poll = match poll {
        Known::Gone => {
            return PollVotes {
                poll: None,
                gone: true,
                groups: Vec::new(),
                voters: 0,
                has_more_after: false,
                loading: false,
                failed: false,
                has_loaded: true,
            };
        }
        Known::Nothing => None,
        Known::Poll(poll) => Some(poll.clone()),
    };
    PollVotes {
        groups: poll
            .as_ref()
            .map_or_else(Vec::new, |poll| groups(poll, &votes.votes, blocked)),
        poll,
        gone: false,
        voters: u32::try_from(votes.votes.len()).unwrap_or(u32::MAX),
        has_more_after: votes.has_more_after,
        loading,
        failed,
        has_loaded: votes.has_loaded,
    }
}

/// What a sheet follows: the latest.
pub struct VotesChanges(pub watch::Receiver<PollVotes>);

impl SubscriptionSource for VotesChanges {
    type Item = PollVotes;
    // Only the latest counts.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<PollVotes> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

/// A sheet's commands: the next page, or what failed again.
#[derive(Clone)]
pub struct VotesCommands(mpsc::UnboundedSender<()>);

impl VotesCommands {
    pub fn more(&self) {
        // The keeper is gone with the sheet.
        let _ = self.0.send(());
    }
}

/// The first state of a sheet, its commands, and what the keeper takes.
pub fn opened() -> (
    PollVotes,
    VotesCommands,
    watch::Sender<PollVotes>,
    watch::Receiver<PollVotes>,
    mpsc::UnboundedReceiver<()>,
) {
    let first = PollVotes {
        poll: None,
        gone: false,
        groups: Vec::new(),
        voters: 0,
        has_more_after: false,
        loading: true,
        failed: false,
        has_loaded: false,
    };
    let (shown, changes) = watch::channel(first.clone());
    let (more, asked) = mpsc::unbounded_channel();
    (first, VotesCommands(more), shown, changes, asked)
}

/// Reads who voted in the poll `id` of `chat` (lowercase hex) for `scope`, and again whenever it may have changed, until
/// nobody follows `shown` or the scope is gone.
pub(crate) async fn keep(
    core: WeakCore,
    scope: Weak<AccountScope>,
    chat: String,
    id: String,
    shown: watch::Sender<PollVotes>,
    mut asked: mpsc::UnboundedReceiver<()>,
) {
    let Some(mut changes) = scope
        .upgrade()
        .and_then(|scope| ChatChanges::new(core.clone(), &scope, chat.clone()))
    else {
        return;
    };
    let mut votes = Votes::default();
    let mut poll = Known::Nothing;
    let mut blocked = BTreeSet::new();
    let mut failed: Option<Operation>;
    let mut operation = Operation::First;
    loop {
        changes.listen();
        shown.send_modify(|shown| shown.loading = true);
        let Some(read) = read(&core, &scope, &chat, &id, &votes, &operation).await else {
            return;
        };
        failed = None;
        match read {
            Ok(Read { poll: None, .. }) => {
                poll = Known::Gone;
                votes = Votes::default();
            }
            Ok(Read {
                poll: Some(now),
                blocked: list,
                votes: read,
            }) => {
                poll = Known::Poll(now);
                blocked = list;
                match read {
                    Ok(read) => votes = votes.after(&operation, read),
                    Err(_) => failed = Some(operation.clone()),
                }
            }
            Err(_) => failed = Some(operation.clone()),
        }
        shown.send_replace(self::shown(
            &poll,
            &votes,
            &blocked,
            false,
            failed.is_some(),
        ));
        operation = loop {
            tokio::select! {
                () = shown.closed() => return,
                () = changes.changed() => break if votes.has_loaded { Operation::Refresh } else { Operation::First },
                more = asked.recv() => {
                    if more.is_none() {
                        return;
                    }
                    if let Some(again) = failed.clone() {
                        break again;
                    }
                    if let (true, Some(cursor)) = (votes.has_more_after, votes.cursor.clone()) {
                        break Operation::Next(cursor);
                    }
                }
            }
        };
    }
}

/// What one read found.
struct Read {
    /// None when it is gone.
    poll: Option<PollProjection>,
    blocked: BTreeSet<String>,
    /// What failed here leaves the poll as it was read.
    votes: Result<Votes, OpenError>,
}

/// The poll, who the account blocked, and the votes `operation` reads. None once the core or the scope is gone.
async fn read(
    core: &WeakCore,
    scope: &Weak<AccountScope>,
    chat: &str,
    id: &str,
    votes: &Votes,
    operation: &Operation,
) -> Option<Result<Read, OpenError>> {
    let (core, scope) = (core.get()?, scope.upgrade()?);
    let (group, message) = (chat.to_owned(), id.to_owned());
    let row = local(core.runtime(), &scope, move |open, account| {
        let row = open.runtime.timeline_message(account, &group, &message)?;
        let blocked = open.runtime.get_blocked_users(account)?;
        Ok((row, blocked))
    })
    .await;
    let (row, blocked) = match row {
        Ok(read) => read,
        Err(error) => return Some(Err(error)),
    };
    let blocked: BTreeSet<String> = blocked
        .into_iter()
        .map(|user| user.public_key.to_lowercase())
        .collect();
    let Some(poll) = row
        .filter(|row| !row.deleted)
        .and_then(|row: app::TimelineMessageRecord| row.poll)
        .map(PollProjection::from)
    else {
        return Some(Ok(Read {
            poll: None,
            blocked,
            votes: Ok(Votes::default()),
        }));
    };
    let (after, target) = votes.target(operation);
    let (runtime, scope) = (core.runtime().clone(), scope.clone());
    let read = read_pages(
        |after, limit| {
            let (runtime, scope) = (runtime.clone(), scope.clone());
            let (group, message) = (chat.to_owned(), id.to_owned());
            async move {
                let page = local(&runtime, &scope, move |open, account| {
                    open.runtime
                        .poll_votes(account, &group, &message, after, limit)
                })
                .await?;
                Ok(PollVotePage::from(page))
            }
        },
        after,
        target,
    )
    .await;
    Some(Ok(Read {
        poll: Some(poll),
        blocked,
        votes: read,
    }))
}

#[cfg(test)]
#[path = "votes_tests.rs"]
mod tests;
