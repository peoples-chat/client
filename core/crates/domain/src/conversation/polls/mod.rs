// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/timeline.rs (poll types and votes)
//! What polls are on the wire, beside a message's `poll`. The commands are in api/polls.rs. See docs/mutations.md.

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{conversation::PollType, ipc::redact};

pub mod choice;
pub mod clock;
pub mod draft;
pub mod votes;

impl From<PollType> for app::PollType {
    fn from(value: PollType) -> Self {
        match value {
            PollType::SingleChoice => Self::SingleChoice,
            PollType::MultipleChoice => Self::MultipleChoice,
        }
    }
}

/// What a person votes for: their latest valid answer, as the poll's tally counts it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PollVote {
    pub voter_account_id_hex: String,
    pub option_ids: Vec<String>,
    #[specta(type = u32)]
    pub voted_at: u64,
}
redact!(PollVote);

impl From<app::PollVote> for PollVote {
    fn from(value: app::PollVote) -> Self {
        Self {
            voter_account_id_hex: value.voter,
            option_ids: value.option_ids,
            voted_at: value.voted_at,
        }
    }
}

/// Votes in order of `votedAt` and then the voter. The next page comes after the last vote.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PollVotePage {
    pub votes: Vec<PollVote>,
    pub has_more_after: bool,
}
redact!(PollVotePage);

impl From<app::PollVotePage> for PollVotePage {
    fn from(value: app::PollVotePage) -> Self {
        Self {
            votes: value.votes.into_iter().map(Into::into).collect(),
            has_more_after: value.has_more_after,
        }
    }
}
