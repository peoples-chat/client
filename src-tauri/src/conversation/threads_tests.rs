// SPDX-License-Identifier: AGPL-3.0-only
// After the rules of White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (send_thread_message) and
// crates/marmot-app/src/messages (NIP-22 placement), with whitenoise-linux/tests/app/thread_send_test.odin.
//! Thread messages over a real runtime and a relay in this process, never a public one.

use super::*;
use crate::{commands::threads::*, messages::SendSummary};

type Sent = Result<SendSummary, OpenError>;

impl Kit {
    async fn thread(&self, parent: &str, text: &str, tags: Vec<Vec<String>>) -> Sent {
        send_thread_message(
            self.id(),
            self.group_hex().to_uppercase(),
            parent.to_owned(),
            text.to_owned(),
            tags,
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    /// Follows the window until it has a row with this text.
    async fn row_with(&self, messages: &mut Messages, screen: &mut Screen, text: &str) -> Value {
        loop {
            let found = screen
                .rows
                .values()
                .find(|row| row["timeline"]["plaintext"] == text);
            if let Some(row) = found {
                return row.clone();
            }
            self.next(messages, screen).await;
        }
    }
}

fn sent_one(answer: Sent) -> String {
    let summary = answer.expect("sent");
    assert_eq!(summary.message_ids.len(), 1);
    summary.message_ids[0].clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_message_names_its_root_and_parent_at_any_depth() {
    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let root = screen.order().last().expect("a message").clone();

    let first = sent_one(
        kit.thread(&root.to_uppercase(), "first answer", Vec::new())
            .await,
    );
    let row = kit
        .row_with(&mut messages, &mut screen, "first answer")
        .await;
    assert_eq!(row["timeline"]["messageIdHex"], first);
    assert_eq!(row["timeline"]["kind"], 1111);
    assert_eq!(
        row["timeline"]["thread"],
        json!({ "rootMessageIdHex": root, "parentMessageIdHex": root })
    );

    // A thread in the thread: its root stays the first one's.
    let nested = sent_one(kit.thread(&first, "nested answer", Vec::new()).await);
    let row = kit
        .row_with(&mut messages, &mut screen, "nested answer")
        .await;
    assert_eq!(row["timeline"]["messageIdHex"], nested);
    assert_eq!(
        row["timeline"]["thread"],
        json!({ "rootMessageIdHex": root, "parentMessageIdHex": first })
    );
    // What a screen without threads quotes: the parent.
    assert_eq!(row["timeline"]["replyToMessageIdHex"], first);
    assert_eq!(row["timeline"]["replyPreview"]["messageIdHex"], first);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_thread_needs_a_parent_that_is_here_and_its_tags_are_mdks() {
    let kit = Kit::new(1).await;
    let (_, _messages, screen) = kit.open_live(latest(), 50).await;
    let root = screen.order().last().expect("a message").clone();

    for bad in ["", " ", "zz", "abcd"] {
        assert_eq!(
            code(kit.thread(bad, "text", Vec::new()).await),
            "InvalidHex"
        );
    }
    // Original message unavailable: nothing is sent.
    let missing = "00".repeat(32);
    let refused = kit.thread(&missing, "text", Vec::new()).await;
    assert_eq!(
        serde_json::to_value(refused.expect_err("refused")).expect("serialise"),
        json!({
            "code": "Runtime",
            "details": "invalid app message payload: thread parent is unavailable",
        })
    );
    // The thread's own tags are MDK's to make.
    for name in ["E", "K", "P", "e", "k"] {
        let tags = vec![vec![name.to_owned(), root.clone()]];
        assert_eq!(
            code(kit.thread(&root, "text", tags).await),
            "Runtime",
            "{name}"
        );
    }
    // Others go with it.
    let emoji = vec![vec![
        "emoji".to_owned(),
        "wave".to_owned(),
        "https://example.invalid/wave.png".to_owned(),
    ]];
    sent_one(kit.thread(&root, "hi :wave:", emoji).await);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_closed_scope_sends_nothing_in_a_thread() {
    let kit = Kit::new(1).await;
    let (_, _messages, screen) = kit.open_live(latest(), 50).await;
    let root = screen.order().last().expect("a message").clone();
    kit.app.state::<SessionState>().deactivate().await;
    assert_eq!(
        code(kit.thread(&root, "text", Vec::new()).await),
        "scopeClosed"
    );
    kit.owner.shut_down().await;
}
