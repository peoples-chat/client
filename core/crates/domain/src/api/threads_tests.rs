// SPDX-License-Identifier: AGPL-3.0-only
// After the rules of White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (send_thread_message) and
// crates/marmot-app/src/messages (NIP-22 placement), with whitenoise-linux/tests/app/thread_send_test.odin.
//! Thread messages over a real runtime and a relay in this process, never a public one.

use super::*;
use crate::{api::threads::*, messages::SendSummary};

type Sent = Result<SendSummary, OpenError>;

impl Kit {
    async fn thread(&self, parent: &str, text: &str, tags: Vec<Vec<String>>) -> Sent {
        send_thread_message(
            self.core(),
            self.id(),
            self.group_hex().to_uppercase(),
            parent.to_owned(),
            text.to_owned(),
            tags,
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

    /// Follows the window until the row `id` has `count` answers.
    async fn replies(&self, messages: &mut Messages, screen: &mut Screen, id: &str, count: u32) {
        while screen.rows.get(id).map(|row| &row["replies"]) != Some(&json!(count)) {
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
    // It is in the thread of a message the window has, which counts it, and quotes nothing there.
    assert_eq!(row["threaded"], true);
    assert_eq!(row["timeline"]["quotesInThread"], false);
    kit.replies(&mut messages, &mut screen, &root, 1).await;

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
    // The answers of a message are those whose parent it is.
    kit.replies(&mut messages, &mut screen, &first, 1).await;
    assert_eq!(screen.rows[&root]["replies"], 1);
    assert_eq!(screen.rows[&nested]["replies"], 0);

    // One that names its parent in a `q` tag quotes it in the thread too.
    let quoting = vec![vec!["q".to_owned(), first.clone()]];
    sent_one(kit.thread(&first, "quoting answer", quoting).await);
    let row = kit
        .row_with(&mut messages, &mut screen, "quoting answer")
        .await;
    assert_eq!(row["timeline"]["quotesInThread"], true);
    kit.replies(&mut messages, &mut screen, &first, 2).await;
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
    kit.core.session().deactivate().await;
    assert_eq!(
        code(kit.thread(&root, "text", Vec::new()).await),
        "scopeClosed"
    );
    kit.owner.shut_down().await;
}

impl Kit {
    /// A text composer of the group, and its first state.
    async fn text_composer(&self, purpose: Value) -> (U64Text, Value) {
        let (sender, _) = mpsc::unbounded_channel();
        let opened = crate::api::messages::open_text_composer(
            self.core(),
            self.id(),
            self.group_hex(),
            serde_json::from_value(purpose).expect("a purpose"),
            Box::new(Sent(sender)),
        )
        .await
        .expect("open");
        let first = serde_json::to_value(&opened.snapshot).expect("serialise");
        (opened.sub_id, first)
    }

    fn write(&self, composer: U64Text, sequence: u64, edit: Value) {
        crate::api::messages::edit_text_composer(
            self.core(),
            composer,
            U64Text(sequence),
            serde_json::from_value(edit).expect("an edit"),
        )
        .expect("taken");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_text_composer_answers_in_a_thread_and_edits_an_own_message() {
    use crate::api::messages::send_text_composer;

    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let root = screen.order().last().expect("a message").clone();

    // An answer goes to the message the composer answers.
    let (answer, first) = kit.text_composer(json!({ "type": "thread" })).await;
    assert_eq!(
        (first["text"].clone(), first["original"].clone()),
        (json!(""), Value::Null)
    );
    kit.write(answer, 1, json!({ "type": "text", "text": "  an answer " }));
    kit.write(
        answer,
        2,
        json!({ "type": "reply", "messageIdHex": root.to_uppercase() }),
    );
    assert!(
        send_text_composer(kit.core(), answer, U64Text(3))
            .await
            .expect("sent")
    );
    let row = kit.row_with(&mut messages, &mut screen, "an answer").await;
    assert_eq!(row["timeline"]["thread"]["parentMessageIdHex"], json!(root));
    let answered = row["timeline"]["messageIdHex"]
        .as_str()
        .expect("an id")
        .to_owned();

    // An own message is edited with its text as it is shown; a thread message is no chat message to edit.
    let (_, gone) = kit
        .text_composer(json!({ "type": "edit", "messageIdHex": answered }))
        .await;
    assert_eq!(
        (gone["missing"].clone(), gone["canSend"].clone()),
        (json!(true), json!(false))
    );
    kit.send("to change").await;
    let row = kit.row_with(&mut messages, &mut screen, "to change").await;
    let id = row["timeline"]["messageIdHex"]
        .as_str()
        .expect("an id")
        .to_owned();
    let (edit, first) = kit
        .text_composer(json!({ "type": "edit", "messageIdHex": id }))
        .await;
    assert_eq!(
        (
            first["text"].clone(),
            first["original"].clone(),
            first["canSend"].clone()
        ),
        (json!("to change"), json!("to change"), json!(false))
    );
    assert!(
        !send_text_composer(kit.core(), edit, U64Text(1))
            .await
            .expect("nothing to save")
    );
    kit.write(edit, 2, json!({ "type": "text", "text": "changed" }));
    assert!(
        send_text_composer(kit.core(), edit, U64Text(3))
            .await
            .expect("saved")
    );
    while screen.rows[&id]["timeline"]["plaintext"] != "changed" {
        kit.next(&mut messages, &mut screen).await;
    }
    kit.owner.shut_down().await;
}
