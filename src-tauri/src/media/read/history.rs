// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/attachment_history.rs. The numbers in the
// place of its cursor and version objects are ours.
//! The attachments of a chat, the newest first, in pages.

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app as app;
use serde::Serialize;
use specta::Type;

use crate::{
    conversation::MediaAttachmentOutcome,
    ipc::{U64Text, redact},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentCategory {
    Image,
    Video,
    Audio,
    File,
    Rejected,
}

impl From<app::AttachmentCategory> for AttachmentCategory {
    fn from(value: app::AttachmentCategory) -> Self {
        match value {
            app::AttachmentCategory::Image => Self::Image,
            app::AttachmentCategory::Video => Self::Video,
            app::AttachmentCategory::Audio => Self::Audio,
            app::AttachmentCategory::File => Self::File,
            app::AttachmentCategory::Rejected => Self::Rejected,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentRole {
    Shared,
    /// A custom emoji's picture: not for a gallery.
    InlineEmoji,
}

impl From<app::AttachmentRole> for AttachmentRole {
    fn from(value: app::AttachmentRole) -> Self {
        match value {
            app::AttachmentRole::Shared => Self::Shared,
            app::AttachmentRole::InlineEmoji => Self::InlineEmoji,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentEntry {
    pub message_id_hex: String,
    pub source_message_id_hex: String,
    pub sender: String,
    #[specta(type = u32)]
    pub timeline_at: u64,
    #[specta(type = u32)]
    pub received_at: u64,
    /// Null for old messages. The reference's epoch is no answer then.
    pub source_epoch: Option<U64Text>,
    pub category: AttachmentCategory,
    pub role: AttachmentRole,
    /// With its place among all of the message's.
    pub attachment: MediaAttachmentOutcome,
}
redact!(AttachmentEntry);

impl From<app::AttachmentEntry> for AttachmentEntry {
    fn from(value: app::AttachmentEntry) -> Self {
        Self {
            message_id_hex: value.message_id_hex,
            source_message_id_hex: value.source_message_id_hex,
            sender: value.sender,
            timeline_at: value.timeline_at,
            received_at: value.received_at,
            source_epoch: value.source_epoch.map(U64Text),
            category: value.category.into(),
            role: value.role.into(),
            attachment: value.attachment.into(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum AttachmentPageRead {
    Page {
        /// Can be empty while there is more.
        entries: Vec<AttachmentEntry>,
        /// Keep the first page's, to ask later what changed.
        version: U64Text,
        next_cursor: Option<U64Text>,
        has_more: bool,
    },
    /// Something is gone or in another place: drop what was loaded, and start from the newest.
    RestartRequired,
    /// The cursor is of another chat or of an earlier run of the runtime, or too old: start from the newest.
    CursorMismatch,
    /// 1 to 100.
    InvalidLimit,
}
redact!(AttachmentPageRead);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentHistoryChange {
    Unchanged,
    /// What is loaded is still right, and can be paged on. Keep the version until it is loaded anew.
    Additions,
    /// Drop what was loaded.
    RestartRequired,
}

/// What a chat's attachments are now.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentHistoryVersion {
    pub version: U64Text,
    /// Since the version asked about.
    pub change: Option<AttachmentHistoryChange>,
}

/// How many cursors, and how many versions, stay known.
const KEPT: usize = 256;

/// The cursors and versions the front end has numbers for. MDK's own stay in Rust, and mean nothing to another runtime.
#[derive(Default)]
pub(crate) struct HistoryHandles(Mutex<Handles>);

#[derive(Default)]
struct Handles {
    last: u64,
    cursors: Kept<app::AttachmentHistoryCursor>,
    versions: Kept<app::AttachmentHistoryVersion>,
}

impl HistoryHandles {
    fn handles(&self) -> MutexGuard<'_, Handles> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The cursor with this number, given in this generation of the runtime.
    pub(crate) fn cursor(
        &self,
        generation: u32,
        id: U64Text,
    ) -> Option<app::AttachmentHistoryCursor> {
        let cursor = self.handles().cursors.get(generation, id.0)?;
        Some(app::AttachmentHistoryCursor::clone(&cursor))
    }

    pub(crate) fn page(
        &self,
        generation: u32,
        read: app::AttachmentPageRead,
    ) -> AttachmentPageRead {
        let page = match read {
            app::AttachmentPageRead::Page(page) => page,
            app::AttachmentPageRead::RestartRequired => return AttachmentPageRead::RestartRequired,
            app::AttachmentPageRead::CursorMismatch => return AttachmentPageRead::CursorMismatch,
            app::AttachmentPageRead::InvalidLimit => return AttachmentPageRead::InvalidLimit,
        };
        let mut handles = self.handles();
        let version = handles.next();
        handles.versions.keep(generation, version, page.version);
        let next_cursor = page.next_cursor.map(|cursor| {
            let id = handles.next();
            handles.cursors.keep(generation, id, cursor);
            U64Text(id)
        });
        AttachmentPageRead::Page {
            entries: page.entries.into_iter().map(Into::into).collect(),
            version: U64Text(version),
            has_more: next_cursor.is_some(),
            next_cursor,
        }
    }

    /// What changed since a version. One that is no longer known says that everything may have.
    pub(crate) fn version(
        &self,
        generation: u32,
        current: app::AttachmentHistoryVersion,
        since: Option<U64Text>,
    ) -> AttachmentHistoryVersion {
        let mut handles = self.handles();
        let change = since.map(|since| match handles.versions.get(generation, since.0) {
            None => AttachmentHistoryChange::RestartRequired,
            Some(previous) if current.requires_restart_since(&previous) => {
                AttachmentHistoryChange::RestartRequired
            }
            Some(previous) if current == *previous => AttachmentHistoryChange::Unchanged,
            Some(_) => AttachmentHistoryChange::Additions,
        });
        let version = match (change, since) {
            (Some(AttachmentHistoryChange::Unchanged), Some(since)) => since,
            _ => {
                let id = handles.next();
                handles.versions.keep(generation, id, current);
                U64Text(id)
            }
        };
        AttachmentHistoryVersion { version, change }
    }
}

impl Handles {
    fn next(&mut self) -> u64 {
        self.last += 1;
        self.last
    }
}

/// The longest unused first.
struct Kept<T>(VecDeque<(u32, u64, Arc<T>)>);

impl<T> Default for Kept<T> {
    fn default() -> Self {
        Self(VecDeque::new())
    }
}

impl<T> Kept<T> {
    fn keep(&mut self, generation: u32, id: u64, value: T) {
        self.0.retain(|(known, ..)| *known == generation);
        if self.0.len() == KEPT {
            self.0.pop_front();
        }
        self.0.push_back((generation, id, Arc::new(value)));
    }

    fn get(&mut self, generation: u32, id: u64) -> Option<Arc<T>> {
        let place = self
            .0
            .iter()
            .position(|(of, known, _)| *of == generation && *known == id)?;
        let entry = self.0.remove(place)?;
        let value = entry.2.clone();
        self.0.push_back(entry);
        Some(value)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn an_entry_keeps_its_place_its_role_and_its_category() {
        for (role, category, names) in [
            (
                app::AttachmentRole::Shared,
                app::AttachmentCategory::Image,
                ("shared", "image"),
            ),
            (
                app::AttachmentRole::InlineEmoji,
                app::AttachmentCategory::Video,
                ("inlineEmoji", "video"),
            ),
            (
                app::AttachmentRole::Shared,
                app::AttachmentCategory::Audio,
                ("shared", "audio"),
            ),
            (
                app::AttachmentRole::Shared,
                app::AttachmentCategory::File,
                ("shared", "file"),
            ),
            (
                app::AttachmentRole::Shared,
                app::AttachmentCategory::Rejected,
                ("shared", "rejected"),
            ),
        ] {
            let entry = AttachmentEntry::from(app::AttachmentEntry {
                message_id_hex: "PRIVATE".into(),
                source_message_id_hex: "PRIVATE".into(),
                sender: "PRIVATE".into(),
                timeline_at: 1,
                received_at: 2,
                source_epoch: Some(u64::MAX),
                category,
                role,
                attachment: app::MediaAttachmentOutcome::Rejected {
                    attachment_index: 7,
                    rejection: app::MediaAttachmentRejection {
                        kind: app::MediaAttachmentRejectionKind::UnsupportedFormat,
                        detail: "unsupported".into(),
                    },
                },
            });
            assert_eq!(format!("{entry:?}"), "AttachmentEntry { .. }");
            let wire = serde_json::to_value(entry).expect("serialise");
            assert_eq!(
                (&wire["role"], &wire["category"]),
                (&json!(names.0), &json!(names.1))
            );
            assert_eq!(wire["attachment"]["attachmentIndex"], 7);
            assert_eq!(wire["sourceEpoch"], u64::MAX.to_string());
        }
    }

    #[test]
    fn a_page_that_cannot_be_read_says_why() {
        let handles = HistoryHandles::default();
        for (read, name) in [
            (app::AttachmentPageRead::RestartRequired, "restartRequired"),
            (app::AttachmentPageRead::CursorMismatch, "cursorMismatch"),
            (app::AttachmentPageRead::InvalidLimit, "invalidLimit"),
        ] {
            assert_eq!(
                serde_json::to_value(handles.page(1, read)).expect("serialise"),
                json!({ "type": name })
            );
        }
    }

    #[test]
    fn numbers_are_kept_for_one_runtime_and_the_unused_go_first() {
        let mut kept = Kept::default();
        for id in 0..KEPT as u64 {
            kept.keep(1, id, id);
        }
        assert_eq!(kept.get(1, 0).as_deref(), Some(&0));
        kept.keep(1, 999, 999);
        assert_eq!(kept.get(1, 1), None, "the longest unused one went");
        assert!(kept.get(1, 0).is_some() && kept.get(1, 999).is_some());
        assert_eq!(kept.get(2, 0), None, "another runtime's");
        kept.keep(2, 1_000, 1_000);
        assert_eq!(kept.0.len(), 1);
    }
}
