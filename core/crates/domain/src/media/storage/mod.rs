// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/attachment_storage.rs. The cursors are ours:
// its objects stay in the host's hands, here they are data.
//! What the space attachments take is on the wire. The commands are in api/storage.rs. See docs/storage.md.

use marmot_app as app;
use pc_media::kinds::MediaAttachmentKind;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{ipc::redact, media::read::AttachmentLocalTarget, mutations::count, safety::mirror};

/// Moving attachments from the database, where they used to be, into files.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentMigrationState {
    NotNeeded,
    Running,
    /// There is no room for the next one.
    Paused,
    Complete,
    /// The database is being made smaller. Other calls of the account wait, and the figures are from before.
    Compacting,
}

/// Sizes are in bytes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentStorageUsage {
    /// Files. One that several attachments share counts once.
    #[specta(type = u32)]
    pub media_bytes: u64,
    /// Attachments that are still in the database.
    #[specta(type = u32)]
    pub legacy_bytes: u64,
    pub attachment_count: u32,
    #[specta(type = u32)]
    pub database_bytes: u64,
    #[specta(type = u32)]
    pub database_free_bytes: u64,
    pub migration: AttachmentMigrationState,
    /// While `running` what is left to move; while `paused` how much room is missing; else 0.
    #[specta(type = u32)]
    pub migration_bytes: u64,
    /// Pictures of people and groups. They can be cleared, and come again when needed.
    #[specta(type = u32)]
    pub cache_bytes: u64,
    #[specta(type = u32)]
    pub draft_bytes: u64,
}

impl From<app::AttachmentStorageUsage> for AttachmentStorageUsage {
    fn from(value: app::AttachmentStorageUsage) -> Self {
        use AttachmentMigrationState as State;
        use app::AttachmentMigrationState as Native;
        let (migration, migration_bytes) = match value.migration {
            Native::NotNeeded => (State::NotNeeded, 0),
            Native::Running { remaining_bytes } => (State::Running, remaining_bytes),
            Native::Paused { needed_bytes } => (State::Paused, needed_bytes),
            Native::Complete => (State::Complete, 0),
            Native::Compacting => (State::Compacting, 0),
        };
        Self {
            media_bytes: value.media_bytes,
            legacy_bytes: value.legacy_bytes,
            attachment_count: count(value.attachment_count),
            database_bytes: value.database_bytes,
            database_free_bytes: value.database_free_bytes,
            migration,
            migration_bytes,
            cache_bytes: value.cache_bytes,
            draft_bytes: value.draft_bytes,
        }
    }
}

/// How long attachments stay on this device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentKeepMedia {
    /// Until they are removed.
    Forever,
    /// 365 days.
    OneYear,
    /// 183 days.
    SixMonths,
    ThirtyDays,
}

impl From<app::AttachmentKeepMedia> for AttachmentKeepMedia {
    fn from(value: app::AttachmentKeepMedia) -> Self {
        use app::AttachmentKeepMedia as Native;
        match value {
            Native::Forever => Self::Forever,
            Native::OneYear => Self::OneYear,
            Native::SixMonths => Self::SixMonths,
            Native::ThirtyDays => Self::ThirtyDays,
        }
    }
}

impl From<AttachmentKeepMedia> for app::AttachmentKeepMedia {
    fn from(value: AttachmentKeepMedia) -> Self {
        match value {
            AttachmentKeepMedia::Forever => Self::Forever,
            AttachmentKeepMedia::OneYear => Self::OneYear,
            AttachmentKeepMedia::SixMonths => Self::SixMonths,
            AttachmentKeepMedia::ThirtyDays => Self::ThirtyDays,
        }
    }
}

/// Where the next page of chats starts.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatStorageCursor {
    #[specta(type = u32)]
    pub bytes: u64,
    pub group_id_hex: String,
}
redact!(ChatStorageCursor);

impl From<ChatStorageCursor> for app::ChatUsageCursor {
    fn from(value: ChatStorageCursor) -> Self {
        app::ChatAttachmentUsage {
            group_id_hex: value.group_id_hex,
            bytes: value.bytes,
            attachment_count: 0,
        }
        .cursor()
    }
}

/// What attachments take in one chat. A file counts once in each chat that has it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatAttachmentUsage {
    pub group_id_hex: String,
    #[specta(type = u32)]
    pub bytes: u64,
    pub attachment_count: u32,
}
redact!(ChatAttachmentUsage);

/// Chats, the largest first. The last page can be empty.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ChatStoragePage {
    pub chats: Vec<ChatAttachmentUsage>,
    pub next_cursor: Option<ChatStorageCursor>,
}
redact!(ChatStoragePage);

impl ChatStoragePage {
    /// A page that is full can have one after it.
    pub fn new(chats: Vec<app::ChatAttachmentUsage>, limit: u32) -> Self {
        let full = chats.len() == limit as usize;
        let last = chats.last().filter(|_| full);
        Self {
            next_cursor: last.map(|chat| ChatStorageCursor {
                bytes: chat.bytes,
                group_id_hex: chat.group_id_hex.clone(),
            }),
            chats: chats
                .into_iter()
                .map(|chat| ChatAttachmentUsage {
                    group_id_hex: chat.group_id_hex,
                    bytes: chat.bytes,
                    attachment_count: count(chat.attachment_count),
                })
                .collect(),
        }
    }
}

/// Where the next page of attachments starts.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetainedAttachmentsCursor {
    #[specta(type = u32)]
    pub byte_count: u64,
    pub group_id_hex: String,
    pub message_id_hex: String,
    pub attachment_index: u32,
}
redact!(RetainedAttachmentsCursor);

impl From<RetainedAttachmentsCursor> for app::RetainedSizeCursor {
    fn from(value: RetainedAttachmentsCursor) -> Self {
        storage_sqlite::RetainedAttachmentEntry {
            group_id_hex: value.group_id_hex,
            message_id_hex: value.message_id_hex,
            source_message_id_hex: String::new(),
            attachment_index: value.attachment_index,
            byte_count: value.byte_count,
            slot_json: String::new(),
            received_at: 0,
        }
        .cursor()
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetainedAttachmentSummary {
    pub group_id_hex: String,
    pub target: AttachmentLocalTarget,
    #[specta(type = u32)]
    pub byte_count: u64,
    /// Empty, as the name, when the message does not say it in a form that can be read.
    pub media_type: String,
    pub file_name: String,
    #[specta(type = u32)]
    pub received_at: u64,
    /// What it is, by its type and its name.
    pub kind: MediaAttachmentKind,
}
redact!(RetainedAttachmentSummary);

impl From<app::RetainedAttachmentSummary> for RetainedAttachmentSummary {
    fn from(value: app::RetainedAttachmentSummary) -> Self {
        Self {
            kind: MediaAttachmentKind::classify(&value.media_type, Some(&value.file_name)),
            group_id_hex: value.group_id_hex,
            target: AttachmentLocalTarget {
                message_id_hex: value.target.message_id_hex,
                source_message_id_hex: value.target.source_message_id_hex,
                attachment_index: value.target.attachment_index,
            },
            byte_count: value.byte_count,
            media_type: value.media_type,
            file_name: value.file_name,
            received_at: value.received_at,
        }
    }
}

/// Attachments, the largest first. The last page can be empty.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RetainedAttachmentsPage {
    pub attachments: Vec<RetainedAttachmentSummary>,
    pub next_cursor: Option<RetainedAttachmentsCursor>,
}
redact!(RetainedAttachmentsPage);

impl RetainedAttachmentsPage {
    pub fn new(attachments: Vec<app::RetainedAttachmentSummary>, limit: u32) -> Self {
        let full = attachments.len() == limit as usize;
        let last = attachments.last().filter(|_| full);
        Self {
            next_cursor: last.map(|entry| RetainedAttachmentsCursor {
                byte_count: entry.byte_count,
                group_id_hex: entry.group_id_hex.clone(),
                message_id_hex: entry.target.message_id_hex.clone(),
                attachment_index: entry.target.attachment_index,
            }),
            attachments: attachments.into_iter().map(Into::into).collect(),
        }
    }
}

mirror! {
    /// Why an attachment went from this device.
    AttachmentBodyRemovalState from app::AttachmentBodyRemovalState {
        CleanedBySetting,
        Removed,
        CompletedUnretained,
        Unavailable,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentBodyRemoval {
    pub group_id_hex: String,
    pub message_id_hex: String,
    pub source_message_id_hex: String,
    pub attachment_index: u32,
    pub state: AttachmentBodyRemovalState,
}
redact!(AttachmentBodyRemoval);

impl From<app::AttachmentBodyRemoval> for AttachmentBodyRemoval {
    fn from(value: app::AttachmentBodyRemoval) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            message_id_hex: value.message_id_hex,
            source_message_id_hex: value.source_message_id_hex,
            attachment_index: value.attachment_index,
            state: value.state.into(),
        }
    }
}

/// What went, for whatever keeps pictures made from attachments. With `resetRequired` that has to be gone through as a whole
/// before `nextCursor` is kept.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentBodyRemovalPage {
    pub removals: Vec<AttachmentBodyRemoval>,
    pub next_cursor: String,
    pub reset_required: bool,
    pub has_more: bool,
}
redact!(AttachmentBodyRemovalPage);

impl From<app::AttachmentBodyRemovalPage> for AttachmentBodyRemovalPage {
    fn from(value: app::AttachmentBodyRemovalPage) -> Self {
        Self {
            removals: value.removals.into_iter().map(Into::into).collect(),
            next_cursor: value.next_cursor,
            reset_required: value.reset_required,
            has_more: value.has_more,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn wire(value: impl Serialize) -> Value {
        serde_json::to_value(value).expect("serialise")
    }

    fn chat(group: &str, bytes: u64) -> app::ChatAttachmentUsage {
        app::ChatAttachmentUsage {
            group_id_hex: group.into(),
            bytes,
            attachment_count: 1,
        }
    }

    #[test]
    fn a_page_of_chats_goes_on_only_when_it_is_full() {
        let full = ChatStoragePage::new(vec![chat("aa", 9), chat("bb", 4)], 2);
        assert_eq!(full.chats.len(), 2);
        let cursor = full.next_cursor.expect("a cursor");
        assert_eq!(wire(&cursor), json!({ "bytes": 4, "groupIdHex": "bb" }));
        assert_eq!(app::ChatUsageCursor::from(cursor), chat("bb", 4).cursor());
        let short = ChatStoragePage::new(vec![chat("cc", 1)], 2);
        assert!(short.next_cursor.is_none());
    }

    #[test]
    fn a_page_of_attachments_has_mdks_cursor() {
        let entry = storage_sqlite::RetainedAttachmentEntry {
            group_id_hex: "aa".into(),
            message_id_hex: "bb".into(),
            source_message_id_hex: "cc".into(),
            attachment_index: 3,
            byte_count: 79,
            slot_json: "[]".into(),
            received_at: 83,
        };
        let cursor = entry.cursor();
        let summary = app::RetainedAttachmentSummary {
            group_id_hex: "aa".into(),
            target: app::AttachmentLocalTarget {
                message_id_hex: "bb".into(),
                source_message_id_hex: "cc".into(),
                attachment_index: 3,
            },
            byte_count: 79,
            media_type: "image/png".into(),
            file_name: "PRIVATE".into(),
            received_at: 83,
            cursor: cursor.clone(),
        };
        let page = RetainedAttachmentsPage::new(vec![summary.clone()], 1);
        assert_eq!(
            wire(&page),
            json!({
                "attachments": [{
                    "groupIdHex": "aa",
                    "target": { "messageIdHex": "bb", "sourceMessageIdHex": "cc", "attachmentIndex": 3 },
                    "byteCount": 79,
                    "mediaType": "image/png",
                    "fileName": "PRIVATE",
                    "receivedAt": 83,
                    "kind": "image",
                }],
                "nextCursor": {
                    "byteCount": 79,
                    "groupIdHex": "aa",
                    "messageIdHex": "bb",
                    "attachmentIndex": 3,
                },
            })
        );
        assert!(!format!("{page:?} {:?}", page.attachments[0]).contains("PRIVATE"));
        let sent: RetainedAttachmentsCursor =
            serde_json::from_value(wire(&page)["nextCursor"].clone()).expect("a cursor");
        assert_eq!(app::RetainedSizeCursor::from(sent), cursor);
        let short = RetainedAttachmentsPage::new(vec![summary], 2);
        assert!(short.next_cursor.is_none());
    }

    #[test]
    fn the_migration_has_a_byte_count_only_where_it_means_one() {
        use app::AttachmentMigrationState as Native;
        for (native, name, bytes) in [
            (Native::NotNeeded, "notNeeded", 0),
            (Native::Running { remaining_bytes: 7 }, "running", 7),
            (Native::Paused { needed_bytes: 9 }, "paused", 9),
            (Native::Complete, "complete", 0),
            (Native::Compacting, "compacting", 0),
        ] {
            let usage = wire(AttachmentStorageUsage::from(app::AttachmentStorageUsage {
                migration: native,
                media_bytes: 5_000_000_000,
                ..Default::default()
            }));
            assert_eq!(usage["migration"], name);
            assert_eq!(usage["migrationBytes"], bytes);
            // More than fits in 32 bits.
            assert_eq!(usage["mediaBytes"], 5_000_000_000_u64);
        }
    }

    #[test]
    fn every_keep_media_choice_keeps_its_length() {
        use app::AttachmentKeepMedia as Native;
        for (native, name) in [
            (Native::Forever, "forever"),
            (Native::OneYear, "oneYear"),
            (Native::SixMonths, "sixMonths"),
            (Native::ThirtyDays, "thirtyDays"),
        ] {
            let choice = AttachmentKeepMedia::from(native);
            assert_eq!(wire(choice), name);
            assert_eq!(Native::from(choice), native);
        }
    }

    #[test]
    fn removals_are_passed_on_and_not_in_debug_output() {
        use app::AttachmentBodyRemovalState as Native;
        for (state, name) in [
            (Native::CleanedBySetting, "cleanedBySetting"),
            (Native::Removed, "removed"),
            (Native::CompletedUnretained, "completedUnretained"),
            (Native::Unavailable, "unavailable"),
        ] {
            let page = AttachmentBodyRemovalPage::from(app::AttachmentBodyRemovalPage {
                removals: vec![app::AttachmentBodyRemoval {
                    group_id_hex: "PRIVATE".into(),
                    message_id_hex: "PRIVATE".into(),
                    source_message_id_hex: "PRIVATE".into(),
                    attachment_index: 19,
                    state,
                }],
                next_cursor: "PRIVATE".into(),
                reset_required: false,
                has_more: true,
            });
            let sent = wire(&page);
            assert_eq!(sent["removals"][0]["state"], name);
            assert_eq!(sent["removals"][0]["attachmentIndex"], 19);
            assert_eq!(sent["hasMore"], true);
            assert!(!format!("{page:?} {:?}", page.removals[0]).contains("PRIVATE"));
        }
    }
}
