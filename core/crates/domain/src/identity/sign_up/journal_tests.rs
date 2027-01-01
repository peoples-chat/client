// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/SignUpDraftStoreTests.swift
//! The journal and its file (`journal.rs`).

use super::journal::{
    JournalError, JournalStore, MAX_LENGTH, Memory, SignUpAccount, SignUpInvite, SignUpJournal,
    SignUpStage, recovered_account,
};

fn submitted() -> SignUpJournal {
    SignUpJournal {
        display_name: "Alice".to_owned(),
        baseline_account_ids: Some(Vec::new()),
        stage: SignUpStage::Creating,
        ..SignUpJournal::new(None)
    }
}

fn account(id: &str, signed_out: bool) -> SignUpAccount {
    SignUpAccount {
        account_ref: id.to_owned(),
        account_id_hex: id.to_owned(),
        signed_out,
    }
}

#[test]
fn only_a_submitted_form_or_one_with_an_invite_is_kept() {
    let memory = Memory::default();
    let store = JournalStore::in_memory(memory.clone());
    let filled = SignUpJournal {
        display_name: "Alice".to_owned(),
        ..SignUpJournal::new(None)
    };
    assert!(!filled.is_kept());
    store.save(&filled).expect("nothing to write");
    assert!(memory.text().is_none());
    let invited = SignUpJournal::new(Some(SignUpInvite {
        npub: "npub1a".to_owned(),
        token: "t".to_owned(),
    }));
    assert!(invited.is_kept() && !invited.requires_recovery());
    assert!(submitted().requires_recovery());
}

#[test]
fn a_journal_is_written_to_its_file_and_read_back_without_an_older_revision() {
    let folder = tempfile::tempdir().expect("a folder");
    let store = JournalStore::in_folder(folder.path());
    let mut journal = submitted();
    journal.revision = 2;
    store.save(&journal).expect("written");
    let older = SignUpJournal {
        revision: 1,
        display_name: "Old".to_owned(),
        ..journal.clone()
    };
    store.save(&older).expect("ignored");
    let read = JournalStore::in_folder(folder.path()).load().expect("read");
    assert!(read == Some(journal.clone()));
    store.clear(&journal.id).expect("cleared");
    // A cleared journal is not written again.
    journal.revision = 3;
    store.save(&journal).expect("ignored");
    assert!(
        JournalStore::in_folder(folder.path())
            .load()
            .expect("read")
            .is_none()
    );
}

#[test]
fn one_that_cannot_be_read_is_an_error_and_stays_until_it_is_discarded() {
    let memory = Memory::default();
    let store = JournalStore::in_memory(memory.clone());
    for text in [
        "{",
        r#"{"version":2}"#,
        r#"{"version":1,"id":"j","stage":"elsewhere"}"#,
    ] {
        memory.set_text(Some(text));
        assert_eq!(store.load().err(), Some(JournalError::Unreadable));
        assert_eq!(memory.text().as_deref(), Some(text));
    }
    memory.set_text(Some(&format!(
        r#"{{"padding":"{}"}}"#,
        "x".repeat(MAX_LENGTH)
    )));
    assert_eq!(store.load().err(), Some(JournalError::Unreadable));
    store.discard_unrestorable().expect("discarded");
    assert!(memory.text().is_none());
}

#[test]
fn a_refused_write_is_known() {
    let memory = Memory::default();
    let store = JournalStore::in_memory(memory.clone());
    memory.refuse(true);
    assert_eq!(store.save(&submitted()), Err(JournalError::WriteFailed));
}

#[test]
fn the_web_view_s_journal_is_taken_over_unless_there_is_one_here() {
    let memory = Memory::default();
    let store = JournalStore::in_memory(memory.clone());
    let old = serde_json::to_string(&submitted()).expect("json");
    assert!(store.import(&old));
    assert_eq!(memory.text().as_deref(), Some(old.as_str()));
    assert!(store.import(r#"{"version":1}"#));
    assert_eq!(memory.text().as_deref(), Some(old.as_str()));
    memory.set_text(None);
    memory.refuse(true);
    assert!(!store.import(&old));
}

#[test]
fn the_account_of_a_journal_is_the_one_it_names_or_none_that_came_after_it() {
    let mut journal = submitted();
    let before = account("a", false);
    assert_eq!(
        recovered_account(&journal, std::slice::from_ref(&before)),
        Err(JournalError::AmbiguousAccount)
    );
    journal.baseline_account_ids = Some(vec!["a".to_owned()]);
    assert_eq!(
        recovered_account(&journal, &[before.clone(), account("b", true)]),
        Ok(None)
    );
    journal.account_id_hex = Some("b".to_owned());
    assert_eq!(
        recovered_account(&journal, &[before.clone(), account("b", false)]),
        Ok(Some(account("b", false)))
    );
    assert_eq!(
        recovered_account(&journal, std::slice::from_ref(&before)),
        Err(JournalError::AccountUnavailable)
    );
    journal.stage = SignUpStage::Resetting;
    assert_eq!(recovered_account(&journal, &[before]), Ok(None));
}

#[test]
fn the_first_profile_is_the_name_and_a_published_one_matches_the_uploaded_photo() {
    let mut journal = SignUpJournal {
        display_name: "  Ada \n Lovelace ".to_owned(),
        ..SignUpJournal::new(None)
    };
    let first = journal.initial_profile().expect("a name");
    assert_eq!(first.name.as_deref(), Some("Ada Lovelace"));
    assert_eq!(first.picture, None);
    assert!(journal.matches_published_profile(&first));
    journal.uploaded_photo_url = Some("https://example.com/a.jpg".to_owned());
    assert!(!journal.matches_published_profile(&first));
    journal.display_name = " ".to_owned();
    assert!(journal.initial_profile().is_none());
}
