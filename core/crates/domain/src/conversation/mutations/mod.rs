// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/timeline.rs (reactions, edits, pages) and
// message.rs (retention).
//! What edits, deletions, reactions and disappearing messages are on the wire. The commands are in api/mutations.rs.
//! See docs/mutations.md.

pub mod pending;
pub mod press;
pub mod reactors;
pub mod sweep;

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{
    conversation::{TimelineMessageRecord, timeline_record, withheld::Withheld},
    ipc::redact,
};

pub fn count(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

/// Who reacted with what. A person has one for each emoji, the latest.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineUserReaction {
    pub reaction_message_id_hex: String,
    pub target_message_id_hex: String,
    pub sender: String,
    pub emoji: String,
    #[specta(type = u32)]
    pub reacted_at: u64,
}
redact!(TimelineUserReaction);

impl From<app::TimelineUserReaction> for TimelineUserReaction {
    fn from(value: app::TimelineUserReaction) -> Self {
        Self {
            reaction_message_id_hex: value.reaction_message_id_hex,
            target_message_id_hex: value.target_message_id_hex,
            sender: value.sender,
            emoji: value.emoji,
            reacted_at: value.reacted_at,
        }
    }
}

/// A page of messages, oldest first. The flags speak of what is stored here.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelinePage {
    /// Without what the account does not see (`conversation/withheld.rs`): a page can be empty while there is more.
    pub messages: Vec<TimelineMessageRecord>,
    pub has_more_before: bool,
    pub has_more_after: bool,
    /// The oldest message that was read, also when it is not among `messages`: the page before this one ends there.
    pub oldest: Option<TimelinePosition>,
}
redact!(TimelinePage);

/// A message's place in its chat, as a page's `before` and `beforeMessageId` take it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelinePosition {
    #[specta(type = u32)]
    pub timeline_at: u64,
    pub message_id_hex: String,
}

impl TimelinePage {
    /// MDK's page without what `withheld` says the account does not see, as `own` reads it.
    pub fn withholding(value: app::TimelinePage, withheld: &Withheld, own: &str) -> Self {
        Self {
            oldest: value.messages.first().map(|oldest| TimelinePosition {
                timeline_at: oldest.timeline_at,
                message_id_hex: oldest.message_id_hex.clone(),
            }),
            messages: value
                .messages
                .iter()
                .filter(|row| !withheld.hides(&row.group_id_hex, &row.message_id_hex, &row.sender))
                .map(|row| timeline_record(row, Some(own)))
                .collect(),
            has_more_before: value.has_more_before,
            has_more_after: value.has_more_after,
        }
    }
}

/// What a secure deletion removed here.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SecureDeleteExpiredResult {
    pub pruned_messages: u32,
    pub secrets_deleted: u32,
    /// The encrypted files of what was removed, for whatever keeps decrypted ones.
    pub media_ciphertext_sha256: Vec<String>,
    /// Not yet wiped from the database's log. The next secure deletion in the group does that.
    pub erasure_pending: bool,
}
redact!(SecureDeleteExpiredResult);

impl From<app::SecureDeleteExpiredResult> for SecureDeleteExpiredResult {
    fn from(value: app::SecureDeleteExpiredResult) -> Self {
        Self {
            pruned_messages: count(value.pruned_messages),
            secrets_deleted: count(value.secrets_deleted),
            media_ciphertext_sha256: value.media_ciphertext_sha256,
            erasure_pending: value.erasure_pending,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RetentionSweepStatus {
    NoExpiredMessages,
    Pruned,
    /// Something expired within the last seconds. Clocks differ, so it waits.
    DeferredClockSkew,
    /// Something that expired is unread.
    DeferredUnread,
    Failed,
}

impl From<app::RetentionSweepStatus> for RetentionSweepStatus {
    fn from(value: app::RetentionSweepStatus) -> Self {
        use app::RetentionSweepStatus as Native;
        match value {
            Native::NoExpiredMessages => Self::NoExpiredMessages,
            Native::Pruned => Self::Pruned,
            Native::DeferredClockSkew => Self::DeferredClockSkew,
            Native::DeferredUnread => Self::DeferredUnread,
            Native::Failed => Self::Failed,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetentionSweepGroupOutcome {
    pub group_id_hex: String,
    pub status: RetentionSweepStatus,
    pub pruned_messages: u32,
    pub secrets_deleted: u32,
    pub media_ciphertext_sha256: Vec<String>,
    /// What kind of failure, without private data.
    pub failure_kind: Option<String>,
}
redact!(RetentionSweepGroupOutcome);

impl From<app::RetentionSweepGroupOutcome> for RetentionSweepGroupOutcome {
    fn from(value: app::RetentionSweepGroupOutcome) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            status: value.status.into(),
            pruned_messages: count(value.pruned_messages),
            secrets_deleted: count(value.secrets_deleted),
            media_ciphertext_sha256: value.media_ciphertext_sha256,
            failure_kind: value.failure_kind,
        }
    }
}

/// One version of a message that was edited.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEditVersion {
    pub message_id_hex: String,
    #[specta(type = u32)]
    pub edited_at: u64,
    pub plaintext: String,
}
redact!(TimelineEditVersion);

impl From<app::TimelineEditVersion> for TimelineEditVersion {
    fn from(value: app::TimelineEditVersion) -> Self {
        Self {
            message_id_hex: value.message_id_hex,
            edited_at: value.edited_at,
            plaintext: value.plaintext,
        }
    }
}

/// Versions, oldest first. The first page has the latest ones; the next one comes before its first version.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEditHistoryPage {
    pub versions: Vec<TimelineEditVersion>,
    pub has_more_before: bool,
}
redact!(TimelineEditHistoryPage);

impl From<app::TimelineEditHistoryPage> for TimelineEditHistoryPage {
    fn from(value: app::TimelineEditHistoryPage) -> Self {
        Self {
            versions: value.versions.into_iter().map(Into::into).collect(),
            has_more_before: value.has_more_before,
        }
    }
}

/// The groups with a timer. One without is not in it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
pub struct RetentionSweepReport {
    pub groups: Vec<RetentionSweepGroupOutcome>,
}
redact!(RetentionSweepReport);

impl From<app::RetentionSweepReport> for RetentionSweepReport {
    fn from(value: app::RetentionSweepReport) -> Self {
        Self {
            groups: value.groups.into_iter().map(Into::into).collect(),
        }
    }
}
