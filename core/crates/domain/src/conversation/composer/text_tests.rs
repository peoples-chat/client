// SPDX-License-Identifier: AGPL-3.0-only
// The cases of the page's tests of the thread composer and of editing (src/features/conversation/threads/model.test.ts,
// src/features/conversation/actions/useEditing.ts's tests in Conversation.test.tsx) before they moved.
//! A text composer over a target in memory.

use std::{collections::VecDeque, time::Duration};

use nostr::prelude::{Keys, ToBech32};

use super::*;
use crate::error::CommandError;

#[derive(Default)]
struct Store {
    original: Option<String>,
    sent: Vec<String>,
    refusing: VecDeque<OpenError>,
    /// How long a send takes.
    slow: Duration,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Store>>);

impl Fake {
    fn with(&self) -> MutexGuard<'_, Store> {
        self.0.lock().expect("store")
    }
}

impl TextTarget for Fake {
    async fn original(&self) -> Result<Option<String>, OpenError> {
        Ok(self.with().original.clone())
    }

    async fn send(&self, text: String, parent: Option<String>) -> Result<(), OpenError> {
        assert_eq!(
            parent.is_some(),
            self.with().original.is_none(),
            "an answer goes to its parent"
        );
        let slow = self.with().slow;
        tokio::time::sleep(slow).await;
        let mut store = self.with();
        if let Some(error) = store.refusing.pop_front() {
            return Err(error);
        }
        store.sent.push(text);
        Ok(())
    }
}

fn ana() -> MentionMember {
    MentionMember {
        account_id_hex: "aa".repeat(32),
        npub: Keys::generate().public_key().to_bech32().expect("npub"),
        display_name: "Ana".to_owned(),
    }
}

fn text(text: &str) -> ComposerEdit {
    ComposerEdit::Text {
        text: text.to_owned(),
    }
}

fn refused() -> OpenError {
    OpenError::Command(CommandError::Runtime {
        details: "thread parent is unavailable".to_owned(),
    })
}

async fn thread(fake: &Fake) -> Arc<TextComposer<Fake>> {
    let composer = TextComposer::new(fake.clone(), false);
    composer.load().await;
    composer.set_members(Some(vec![ana()]));
    composer.edit(
        1,
        ComposerEdit::Reply {
            message_id_hex: Some("AB".repeat(32)),
        },
    );
    composer
}

async fn edit(fake: &Fake, original: &str) -> Arc<TextComposer<Fake>> {
    fake.with().original = Some(original.to_owned());
    let composer = TextComposer::new(fake.clone(), true);
    composer.load().await;
    composer
}

#[tokio::test(start_paused = true)]
async fn an_answer_is_sent_with_its_mentions_and_the_composer_is_empty() {
    let fake = Fake::default();
    let composer = thread(&fake).await;
    let ana = ana();
    composer.set_members(Some(vec![ana.clone()]));
    composer.edit(2, text("  hi @An"));
    composer.edit(
        3,
        ComposerEdit::Mention {
            account_id_hex: ana.account_id_hex.clone(),
        },
    );
    let shown = composer.follow().borrow().clone();
    assert_eq!(shown.text, "  hi @Ana ");
    assert!(shown.can_send);
    assert!(composer.send(4).await.expect("sent"));
    assert_eq!(fake.with().sent, vec![format!("hi @{}", ana.npub)]);
    let after = composer.follow().borrow().clone();
    assert_eq!(
        (after.text.as_str(), after.sending, after.can_send),
        ("", false, false)
    );
    // Nothing written: nothing is sent.
    assert!(!composer.send(5).await.expect("nothing"));
    composer.edit(6, text("   "));
    assert!(!composer.send(7).await.expect("nothing"));
    // Nothing to answer: nothing is sent.
    composer.edit(8, text("more"));
    composer.edit(
        9,
        ComposerEdit::Reply {
            message_id_hex: None,
        },
    );
    assert!(!composer.send(10).await.expect("nothing"));
    assert_eq!(fake.with().sent.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_refused_answer_comes_back_unless_something_was_written_since() {
    let fake = Fake::default();
    fake.with().slow = Duration::from_millis(100);
    let composer = thread(&fake).await;
    composer.edit(2, text("first"));
    fake.with().refusing.push_back(refused());
    let sending = composer.send(3);
    tokio::pin!(sending);
    // At once empty, and sending.
    tokio::select! {
        _ = &mut sending => panic!("it waits"),
        () = tokio::time::sleep(Duration::from_millis(10)) => {}
    }
    let meanwhile = composer.follow().borrow().clone();
    assert_eq!((meanwhile.text.as_str(), meanwhile.sending), ("", true));
    assert!(sending.await.is_err());
    let back = composer.follow().borrow().clone();
    assert_eq!((back.text.as_str(), back.sending), ("first", false));

    composer.edit(4, text("first"));
    fake.with().refusing.push_back(refused());
    let sending = composer.send(5);
    tokio::pin!(sending);
    tokio::select! {
        _ = &mut sending => panic!("it waits"),
        () = tokio::time::sleep(Duration::from_millis(10)) => {}
    }
    composer.edit(6, text("second"));
    assert!(sending.await.is_err());
    assert_eq!(composer.follow().borrow().text, "second");
}

#[tokio::test(start_paused = true)]
async fn too_long_is_refused_and_nothing_changes() {
    let fake = Fake::default();
    let composer = thread(&fake).await;
    let long = "a".repeat(crate::conversation::outgoing::MAX_MESSAGE_LENGTH + 1);
    composer.edit(2, text(&long));
    assert_eq!(composer.follow().borrow().overage, Some(1));
    let error = composer.send(3).await.expect_err("too long");
    assert!(matches!(
        error,
        OpenError::Command(CommandError::MessageTooLong { .. })
    ));
    assert_eq!(composer.follow().borrow().text, long);
    assert!(fake.with().sent.is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_edit_shows_the_message_with_names_and_saves_a_change() {
    let fake = Fake::default();
    let ana = ana();
    let stored = format!("hi @{}", ana.npub);
    let composer = edit(&fake, &stored).await;
    // Before the members are known, a key stays a key.
    assert_eq!(composer.follow().borrow().text, stored);
    composer.set_members(Some(vec![ana.clone()]));
    let shown = composer.follow().borrow().clone();
    assert_eq!(shown.text, "hi @Ana");
    assert_eq!(shown.original.as_deref(), Some("hi @Ana"));
    // Unchanged, or changed back: nothing to save.
    assert!(!shown.can_send);
    assert!(!composer.send(1).await.expect("nothing"));
    composer.edit(2, text("hi @Ana!"));
    composer.edit(3, text("hi @Ana "));
    assert!(
        !composer.follow().borrow().can_send,
        "the same text, trimmed"
    );
    composer.edit(4, text("hi @Ana, again"));
    assert!(composer.follow().borrow().can_send);
    assert!(composer.send(5).await.expect("saved"));
    assert_eq!(fake.with().sent, vec![format!("hi @{}, again", ana.npub)]);
    // The text stays; the page closes it.
    let after = composer.follow().borrow().clone();
    assert_eq!(
        (after.text.as_str(), after.can_send),
        ("hi @Ana, again", false)
    );
}

#[tokio::test(start_paused = true)]
async fn an_edit_takes_no_change_while_it_is_saved_and_keeps_its_text_when_refused() {
    let fake = Fake::default();
    fake.with().slow = Duration::from_millis(100);
    let composer = edit(&fake, "before").await;
    composer.edit(1, text("after"));
    fake.with().refusing.push_back(refused());
    let saving = composer.send(2);
    tokio::pin!(saving);
    tokio::select! {
        _ = &mut saving => panic!("it waits"),
        () = tokio::time::sleep(Duration::from_millis(10)) => {}
    }
    assert!(composer.follow().borrow().sending);
    composer.edit(3, text("changed meanwhile"));
    assert!(saving.await.is_err());
    let after = composer.follow().borrow().clone();
    assert_eq!(
        (after.text.as_str(), after.sending, after.can_send),
        ("after", false, true)
    );
}

#[tokio::test(start_paused = true)]
async fn a_change_before_the_message_is_read_is_kept_and_a_missing_message_is_said() {
    let fake = Fake::default();
    fake.with().original = Some("stored".to_owned());
    let composer = TextComposer::new(fake.clone(), true);
    composer.edit(1, text("typed"));
    composer.load().await;
    let shown = composer.follow().borrow().clone();
    assert_eq!(
        (shown.text.as_str(), shown.original.as_deref()),
        ("typed", Some("stored"))
    );

    let gone = Fake::default();
    let composer = TextComposer::new(gone.clone(), true);
    composer.load().await;
    let shown = composer.follow().borrow().clone();
    assert!(shown.missing);
    composer.edit(1, text("anything"));
    assert!(!composer.follow().borrow().can_send);
    assert!(!composer.send(2).await.expect("nothing"));
}

#[tokio::test(start_paused = true)]
async fn an_older_change_is_not_taken() {
    let fake = Fake::default();
    let composer = thread(&fake).await;
    composer.edit(6, text("newer"));
    composer.edit(5, text("older"));
    let shown = composer.follow().borrow().clone();
    assert_eq!((shown.text.as_str(), shown.sequence), ("newer", U64Text(6)));
}
