// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/draft.rs (a save's attachments). The
// numbers in the place of its revision objects are ours.
//! Drafts and the names of their revisions.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_app as app;
use serde::Deserialize;
use specta::Type;

use crate::{
    conversation::SelectedMessageDraft,
    error::CommandError,
    ipc::{U64Text, redact},
};

/// How many revisions of one conversation's draft stay known. A send that is tried again needs the revision it was made
/// with, however much was typed since.
const KEPT: usize = 1024;

/// The draft revisions an account's front end was given. MDK's revision stays in Rust; the front end has a number for it.
/// A revision has the same number wherever it was read, and MDK decides which one is current.
#[derive(Clone, Default)]
pub struct DraftRevisions(Arc<Mutex<Known<app::MessageDraftRevision>>>);

impl DraftRevisions {
    /// The draft as the front end gets it.
    pub(crate) fn selected(&self, draft: app::SelectedMessageDraft) -> SelectedMessageDraft {
        let group = draft.revision.group_id_hex().to_owned();
        SelectedMessageDraft {
            revision: U64Text(self.known().record(group, draft.revision)),
            draft: draft.draft.map(Into::into),
        }
    }

    /// The revision with this number. One that is not known counts as changed.
    pub(crate) fn get(&self, id: U64Text) -> Result<app::MessageDraftRevision, CommandError> {
        self.known()
            .get(id.0)
            .ok_or(CommandError::MessageDraftRevisionConflict)
    }

    fn known(&self) -> MutexGuard<'_, Known<app::MessageDraftRevision>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Known<Revision> {
    last: u64,
    /// By conversation, newest last.
    revisions: HashMap<String, VecDeque<(u64, Revision)>>,
}

impl<Revision> Default for Known<Revision> {
    fn default() -> Self {
        Self {
            last: 0,
            revisions: HashMap::new(),
        }
    }
}

impl<Revision: Clone + PartialEq> Known<Revision> {
    fn record(&mut self, group: String, revision: Revision) -> u64 {
        let kept = self.revisions.entry(group).or_default();
        if let Some((id, _)) = kept.iter().rev().find(|(_, known)| *known == revision) {
            return *id;
        }
        self.last += 1;
        if kept.len() == KEPT {
            kept.pop_front();
        }
        kept.push_back((self.last, revision));
        self.last
    }

    fn get(&self, id: u64) -> Option<Revision> {
        let mut known = self.revisions.values().flatten();
        known
            .find(|(known, _)| *known == id)
            .map(|(_, revision)| revision.clone())
    }
}

/// What a save does with one attachment the draft has. One it does not name stays. A save makes no new ones: their bytes
/// do not cross the boundary.
#[derive(Clone, PartialEq, Eq, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum MessageDraftAttachmentInput {
    /// Keeps it, at this place. An id the draft does not have is `InvalidMessageDraft`.
    Retained { id: String },
    /// Removes it and its file. An id the draft does not have changes nothing.
    Removed { id: String },
}
redact!(MessageDraftAttachmentInput);

impl From<MessageDraftAttachmentInput> for app::MessageDraftAttachmentInput {
    fn from(value: MessageDraftAttachmentInput) -> Self {
        match value {
            MessageDraftAttachmentInput::Retained { id } => Self::Retained(id),
            MessageDraftAttachmentInput::Removed { id } => Self::Removed(id),
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn input(value: Value) -> MessageDraftAttachmentInput {
        serde_json::from_value(value).expect("an input")
    }

    #[test]
    fn a_save_keeps_or_removes_an_attachment_and_shows_neither() {
        let retained = input(json!({ "type": "retained", "id": "PRIVATE" }));
        let removed = input(json!({ "type": "removed", "id": "PRIVATE" }));
        assert_eq!(
            format!("{retained:?} {removed:?}"),
            "MessageDraftAttachmentInput { .. } MessageDraftAttachmentInput { .. }"
        );
        use app::MessageDraftAttachmentInput as Native;
        assert!(matches!(retained.into(), Native::Retained(id) if id == "PRIVATE"));
        assert!(matches!(removed.into(), Native::Removed(id) if id == "PRIVATE"));
        let bytes = json!({ "type": "inline", "attachment": { "id": "a" } });
        assert!(serde_json::from_value::<MessageDraftAttachmentInput>(bytes).is_err());
    }

    #[test]
    fn a_revision_has_one_number_and_numbers_are_not_used_twice() {
        let mut known = Known::default();
        let first = known.record("a".to_owned(), "a1");
        let other = known.record("b".to_owned(), "b1");
        let second = known.record("a".to_owned(), "a2");
        assert_eq!((first, other, second), (1, 2, 3));
        // An older one that is read again, as by a window that was late, changes nothing.
        assert_eq!(known.record("a".to_owned(), "a1"), first);
        assert_eq!(known.get(first), Some("a1"));
        assert_eq!(known.get(second), Some("a2"));
        assert_eq!(known.get(other), Some("b1"));
        assert_eq!(known.get(4), None);
    }

    #[test]
    fn only_the_oldest_revisions_of_the_same_conversation_are_forgotten() {
        let mut known = Known::default();
        let other = known.record("b".to_owned(), KEPT + 1);
        let ids: Vec<u64> = (0..=KEPT)
            .map(|revision| known.record("a".to_owned(), revision))
            .collect();
        assert_eq!(known.get(ids[0]), None);
        assert_eq!(known.get(ids[1]), Some(1));
        assert_eq!(known.get(ids[KEPT]), Some(KEPT));
        assert_eq!(known.get(other), Some(KEPT + 1));
    }

    #[test]
    fn a_number_that_names_no_revision_is_a_conflict() {
        let refused = DraftRevisions::default().get(U64Text(1)).map(|_| ());
        assert_eq!(refused, Err(CommandError::MessageDraftRevisionConflict));
    }
}
