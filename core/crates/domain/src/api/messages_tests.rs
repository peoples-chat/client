// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/commands/conversation_window.rs (drafts)
// and draft.rs, and the rules of crates/marmot-app/src/{local_submissions,drafts}.rs and messages/intents.rs.
//! Sends, drafts and read state over a real runtime and a relay in this process.

use std::collections::BTreeSet;

use marmot_app::{MessageDraftAttachment, MessageDraftAttachmentInput as NativeInput};

use super::*;
use crate::{
    api::messages::*,
    conversation::SelectedMessageDraft,
    messages::{LocalSendAcceptance, LocalSendStatus},
    runtime::RuntimePhase,
};

type Sent = Result<LocalSendAcceptance, OpenError>;

/// What a command about a draft answered, as the front end sees it.
type Draft = Result<SelectedMessageDraft, OpenError>;

impl Kit {
    fn scope_id(&self) -> U64Text {
        self.scope.id().wire()
    }

    async fn send_text(&self, text: &str, tags: Vec<Vec<String>>, token: &str) -> Sent {
        crate::api::messages::send_text_with_client_token(
            self.core(),
            self.scope_id(),
            self.group_hex().to_uppercase(),
            text.to_owned(),
            tags,
            token.to_owned(),
        )
        .await
    }

    /// A text through the outbox, as the composer sends it, named by its token.
    async fn send_outgoing(
        &self,
        reply_to: Option<&str>,
        text: &str,
        token: &str,
    ) -> Result<Value, OpenError> {
        crate::api::media_write::send_outgoing_text(
            self.core(),
            self.scope_id(),
            self.group_hex(),
            text.to_owned(),
            reply_to.map(str::to_owned),
            format!("out-{token}"),
            token.to_owned(),
        )
        .await
        .map(|sent| serde_json::to_value(sent).expect("serialise"))
    }

    async fn edit(&self, original: &str, content: &str, token: &str) -> Sent {
        edit_local_message_with_client_token(
            self.core(),
            self.scope_id(),
            self.group_hex(),
            original.to_owned(),
            content.to_owned(),
            Vec::new(),
            token.to_owned(),
        )
        .await
    }

    async fn status(&self, token: &str) -> Result<Option<LocalSendStatus>, OpenError> {
        local_send_status(
            self.core(),
            self.scope_id(),
            self.group_hex(),
            token.to_owned(),
        )
        .await
    }

    async fn discard(&self, id: &str) -> Result<Value, OpenError> {
        discard_failed_send(
            self.core(),
            self.scope_id(),
            self.group_hex(),
            id.to_owned(),
        )
        .await
        .map(|result| serde_json::to_value(result).expect("serialise"))
    }

    async fn retry_send(&self, id: &str) -> Value {
        let outcome = retry_failed_send(
            self.core(),
            self.scope_id(),
            self.group_hex(),
            id.to_owned(),
        )
        .await
        .expect("an answer");
        serde_json::to_value(outcome).expect("serialise")
    }

    async fn draft_of(&self, group: String) -> Draft {
        selected_message_draft(self.core(), self.scope_id(), group).await
    }

    async fn draft(&self) -> SelectedMessageDraft {
        self.draft_of(self.group_hex()).await.expect("the draft")
    }

    async fn save(
        &self,
        revision: U64Text,
        content: &str,
        reply: Option<&str>,
        attachments: Value,
    ) -> Draft {
        save_message_draft_inputs_if_revision(
            self.core(),
            self.scope_id(),
            revision,
            content.to_owned(),
            reply.map(str::to_owned),
            serde_json::from_value(attachments).expect("attachments"),
        )
        .await
    }

    async fn clear(&self, revision: U64Text) -> Draft {
        clear_message_draft_if_revision(self.core(), self.scope_id(), revision).await
    }

    pub(super) async fn mark_read(&self, group: String, id: &str) -> Result<Value, OpenError> {
        mark_timeline_message_read(self.core(), self.scope_id(), group, id.to_owned())
            .await
            .map(|row| serde_json::to_value(row).expect("serialise"))
    }

    /// Another account of this runtime, and a group it invited the first one to.
    pub(super) async fn invited(&self) -> (String, GroupId) {
        let lease = self.owner.lease().expect("lease");
        let account = &self.scope.account().account_id_hex;
        let relays = vec![TransportEndpoint(self._relay.url().to_owned())];
        let peer = lease
            .runtime
            .create_identity(AccountSetupRequest {
                default_relays: relays.clone(),
                bootstrap_relays: relays.clone(),
                inbox_relays: relays,
                publish_missing_relay_lists: true,
                publish_initial_key_package: true,
                ..Default::default()
            })
            .await
            .expect("create a second account")
            .account
            .account_id_hex;
        use marmot_app::AccountSetupReadiness::NetworkReady;
        for id in [account, &peer] {
            until(|| {
                let readiness = lease.runtime.account_setup_readiness(id);
                readiness.expect("readiness") == NetworkReady
            })
            .await;
        }
        let members = [account.clone()];
        let group = lease
            .runtime
            .create_group(&peer, "Two accounts", &members, None)
            .await
            .expect("create a group")
            .operation
            .expect("the group");
        let group_hex = hex::encode(group.as_slice());
        until(|| {
            let row = lease.runtime.chat_list_row(account, &group_hex);
            row.expect("read the row").is_some()
        })
        .await;
        (peer, group)
    }

    /// Follows the window until a row passes.
    async fn until_row(
        &self,
        messages: &mut Messages,
        screen: &mut Screen,
        id: &str,
        passes: impl Fn(&Value) -> bool,
    ) -> Value {
        loop {
            if let Some(row) = screen.rows.get(id).filter(|row| passes(row)) {
                return row.clone();
            }
            self.next(messages, screen).await;
        }
    }
}

async fn until(done: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(60), async {
        while !done() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("in time");
}

fn tag(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

fn delivered(row: &Value) -> bool {
    !row["timeline"]["sourceMessageIdHex"].is_null()
}

fn contents(draft: &SelectedMessageDraft) -> Option<&str> {
    draft.draft.as_ref().map(|draft| draft.content.as_str())
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_is_known_by_its_token_and_the_same_one_is_sent_once() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let before = screen.order().len();
    let sent = kit.send_text("hello", vec![], "token").await.expect("sent");
    assert_eq!(sent.client_token, "token");
    let id = sent.message_id_hex.clone();

    // The same call again, as after an answer that was lost.
    let again = kit.send_text("hello", vec![], "token").await;
    assert_eq!(again.expect("sent").message_id_hex, id);
    for (text, tags) in [
        ("other", vec![]),
        ("hello", vec![tag(&["effect", "party"])]),
    ] {
        let changed = kit.send_text(text, tags, "token").await;
        assert_eq!(code(changed), "Runtime", "the token is another message's");
    }

    let row = kit
        .until_row(&mut messages, &mut screen, &id, delivered)
        .await;
    assert_eq!(row["timeline"]["clientToken"], "token");
    assert_eq!(row["timeline"]["plaintext"], "hello");
    assert_eq!(row["timeline"]["direction"], "sent");
    assert_eq!(screen.order().len(), before + 1);

    let completed = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            let status = kit.status("token").await.expect("a status");
            let status = serde_json::to_value(status).expect("serialise");
            if status["type"] == "completed" {
                return status;
            }
            assert!(status["type"] == "queued" || status["type"] == "engineOwned");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    });
    let status = completed.await.expect("completed in time");
    assert!(status["summary"]["acceptDisposition"].is_string());
    assert!(kit.status("unknown").await.expect("a status").is_none());
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_sends_are_refused_and_show_nothing() {
    let kit = Kit::new(1).await;
    let shown = kit.open_live(latest(), 50).await.2.order();
    for token in [String::new(), "x".repeat(129)] {
        let refused = kit.send_text("text", vec![], &token).await;
        assert_eq!(code(refused), "Runtime", "a token has 1 to 128 bytes");
    }
    let many = vec![tag(&["effect"]); 65];
    let long = vec![tag(&["t", &"x".repeat(16 * 1024)])];
    let imeta = vec![tag(&["imeta", "url https://example.com"])];
    for tags in [many, long, imeta, vec![vec![]], vec![tag(&["q"])]] {
        assert_eq!(code(kit.send_text("text", tags, "a").await), "Runtime");
    }
    let target = shown.last().expect("a message").clone();
    let blank = kit.send_outgoing(Some(&target), " ", "a").await;
    assert_eq!(code(blank), "InvalidMessageDraft");
    for bad in ["zz", "abcd"] {
        let refused = kit.send_outgoing(Some(bad), "text", "a").await;
        assert_eq!(code(refused), "InvalidHex");
    }
    for bad in ["", " ", "zz", "abcd"] {
        assert_eq!(code(kit.discard(bad).await), "InvalidHex");
        let refused = kit.mark_read(kit.group_hex(), bad).await;
        assert_eq!(code(refused), "InvalidHex");
    }
    for (original, content, token) in [
        ("unknown", "text", "a"),
        ("a", "text", "a"),
        ("", "text", "a"),
    ] {
        assert_eq!(code(kit.edit(original, content, token).await), "Runtime");
    }
    // A token that was refused is still free.
    assert!(kit.status("a").await.expect("a status").is_none());
    assert_eq!(kit.open_live(latest(), 50).await.2.order(), shown);
    kit.send_text("text", vec![], &"x".repeat(128))
        .await
        .expect("the longest token");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn mdk_tags_the_people_mentioned_and_the_message_answered() {
    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let target = screen.order().last().expect("a message").clone();
    let person = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    let npub = "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d";
    let lease = kit.owner.lease().expect("lease");
    let tags_of = |id: &str| {
        let query = marmot_app::AppMessageQuery {
            group_id_hex: Some(kit.group_hex()),
            ..Default::default()
        };
        let account = &kit.scope.account().account_ref;
        let all = lease.runtime.messages_with_query(account, query);
        let mut all = all.expect("read").into_iter();
        all.find(|message| message.message_id_hex == id)
            .expect("the message")
            .tags
    };

    let text = format!("hi @{npub}, and nostr:{npub}");
    let emoji = vec![tag(&["emoji", "party", "https://example.com/party.png"])];
    let sent = kit
        .send_text(&text, emoji.clone(), "mention")
        .await
        .expect("sent");
    let row = kit
        .until_row(&mut messages, &mut screen, &sent.message_id_hex, delivered)
        .await;
    assert_eq!(row["references"]["mentions"], json!([person]));
    assert_eq!(
        row["timeline"]["tags"],
        json!([{ "values": ["emoji", "party", "https://example.com/party.png"] }])
    );
    let expected = [emoji[0].clone(), tag(&["p", person])];
    assert_eq!(tags_of(&sent.message_id_hex), expected);

    // An answer, as the composer sends it through the outbox: MDK makes its `e` and `q` tags.
    let upper = target.to_uppercase();
    kit.send_outgoing(Some(&upper), &text, "reply")
        .await
        .expect("sent");
    let answered = |screen: &Screen| {
        screen
            .rows
            .values()
            .find(|row| row["timeline"]["clientToken"] == "reply" && delivered(row))
            .cloned()
    };
    let row = loop {
        if let Some(row) = answered(&screen) {
            break row;
        }
        kit.next(&mut messages, &mut screen).await;
    };
    assert_eq!(row["timeline"]["replyToMessageIdHex"], target);
    assert_eq!(row["timeline"]["replyPreview"]["messageIdHex"], target);
    assert_eq!(row["references"]["mentions"], json!([person]));
    let answer = row["timeline"]["messageIdHex"].as_str().expect("an id");
    let expected = [
        tag(&["e", &target]),
        tag(&["q", &target]),
        tag(&["p", person]),
    ];
    assert_eq!(tags_of(answer), expected);
    drop(lease);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_is_edited_by_its_token() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let sent = kit.send_text("first", vec![], "send").await.expect("sent");
    let edit = kit.edit("send", "second", "edit").await.expect("edited");
    assert_eq!(edit.client_token, "edit");
    let again = kit.edit("send", "second", "edit").await.expect("the same");
    assert_eq!(again.message_id_hex, edit.message_id_hex);
    let id = sent.message_id_hex;
    let row = kit
        .until_row(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["plaintext"] == "second"
        })
        .await;
    assert!(!row["timeline"]["edit"].is_null());
    let empty = kit.edit("send", "  ", "empty").await;
    assert_eq!(code(empty), "Runtime", "an edit needs text");
    let of_edit = kit.edit("edit", "third", "of-edit").await;
    assert_eq!(code(of_edit), "Runtime", "an edit is no message");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_draft_is_saved_and_cleared_by_its_revision() {
    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 2).await;
    let reply = screen.order()[0].clone();
    let empty = kit.draft().await;
    assert!(empty.draft.is_none());
    assert_eq!(
        json!(empty.revision),
        screen.state["draft"]["revision"],
        "the window has the same number for it"
    );

    let upper = reply.to_uppercase();
    let saved = kit.save(empty.revision, "unsent", Some(&upper), json!([]));
    let saved = saved.await.expect("saved");
    assert_eq!(contents(&saved), Some("unsent"));
    let stored = saved.draft.as_ref().expect("a draft");
    assert_eq!(stored.reply_to_message_id_hex.as_deref(), Some(&*reply));
    assert_eq!(stored.group_id_hex, kit.group_hex());
    assert_eq!(kit.draft().await.revision, saved.revision);
    while screen.state["draft"]["draft"].is_null() {
        kit.next(&mut messages, &mut screen).await;
    }
    assert_eq!(screen.state["draft"]["draft"]["content"], "unsent");
    assert_eq!(screen.state["draft"]["revision"], json!(saved.revision));

    // Whoever did not see the latest draft does not overwrite it, not even with the same text.
    for stale in [
        kit.save(empty.revision, "unsent", None, json!([])).await,
        kit.clear(empty.revision).await,
        kit.save(U64Text(99), "unsent", None, json!([])).await,
        kit.clear(U64Text(99)).await,
    ] {
        assert_eq!(code(stale), "MessageDraftRevisionConflict");
    }
    assert_eq!(kit.draft().await, saved);

    let next = kit.save(saved.revision, "more", Some(" "), json!([])).await;
    let next = next.expect("saved");
    assert!(
        next.draft
            .as_ref()
            .expect("a draft")
            .reply_to_message_id_hex
            .is_none()
    );
    let bad = kit
        .save(next.revision, "more", Some("abcd"), json!([]))
        .await;
    assert_eq!(code(bad), "InvalidHex");

    let cleared = kit.clear(next.revision).await.expect("cleared");
    assert!(cleared.draft.is_none());
    assert_ne!(cleared.revision, empty.revision, "another empty draft");
    let stale = kit.save(empty.revision, "late", None, json!([])).await;
    assert_eq!(code(stale), "MessageDraftRevisionConflict");
    kit.save(cleared.revision, "new", None, json!([]))
        .await
        .expect("saved after it was cleared");

    for bad in ["zz", ""] {
        assert_eq!(code(kit.draft_of(bad.to_owned()).await), "InvalidHex");
    }
    assert_eq!(code(kit.draft_of("abcd".to_owned()).await), "UnknownGroup");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn saving_a_draft_keeps_what_it_does_not_name_and_removes_what_it_says() {
    let kit = Kit::new(0).await;
    let attachment = |id: &str| {
        NativeInput::Inline(MessageDraftAttachment {
            id: id.to_owned(),
            file_name: format!("{id}.txt"),
            media_type: "text/plain".to_owned(),
            plaintext: b"bytes".to_vec(),
            dim: None,
            thumbhash: None,
            duration_seconds: None,
            waveform_samples: Vec::new(),
        })
    };
    let empty = kit.draft().await;
    let lease = kit.owner.lease().expect("lease");
    lease
        .app
        .save_message_draft_inputs_if_revision(
            &kit.scope.account().account_ref,
            &kit.scope.drafts().get(empty.revision).expect("known"),
            "with files",
            None,
            vec![attachment("a"), attachment("b")],
        )
        .expect("save the files");
    drop(lease);
    let ids = |draft: &SelectedMessageDraft| -> Vec<String> {
        let all = draft
            .draft
            .iter()
            .flat_map(|draft| &draft.media_attachments);
        all.map(|attachment| attachment.id.clone()).collect()
    };

    let draft = kit.draft().await;
    assert_eq!(ids(&draft), ["a", "b"]);
    let draft = kit.save(draft.revision, "text only", None, json!([])).await;
    let draft = draft.expect("saved");
    assert_eq!(ids(&draft), ["a", "b"]);
    let order = json!([{ "type": "retained", "id": "b" }]);
    let draft = kit.save(draft.revision, "text only", None, order).await;
    let draft = draft.expect("saved");
    assert_eq!(ids(&draft), ["b", "a"], "what is named comes first");

    let unknown = json!([{ "type": "retained", "id": "c" }]);
    let twice = json!([{ "type": "retained", "id": "a" }, { "type": "removed", "id": "a" }]);
    let blank = json!([{ "type": "removed", "id": " " }]);
    for bad in [unknown, twice, blank] {
        let refused = kit.save(draft.revision, "text", None, bad).await;
        assert_eq!(code(refused), "InvalidMessageDraft");
    }
    let removal = json!([{ "type": "removed", "id": "a" }, { "type": "removed", "id": "c" }]);
    let draft = kit.save(draft.revision, "text only", None, removal).await;
    let draft = draft.expect("saved");
    assert_eq!(ids(&draft), ["b"]);
    assert_eq!(contents(&draft), Some("text only"));
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_that_did_not_fail_is_not_discarded() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let sent = kit
        .send_text("delivered", vec![], "ok")
        .await
        .expect("sent");
    kit.until_row(&mut messages, &mut screen, &sent.message_id_hex, delivered)
        .await;
    for id in [sent.message_id_hex.clone(), "00".repeat(32)] {
        let result = kit.discard(&id).await.expect("an answer");
        assert_eq!(result["outcome"], "notFailedSend");
        assert_eq!(result["mediaCiphertextSha256"], json!([]));
    }
    assert!(screen.order().contains(&sent.message_id_hex));
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_that_relays_refuse_fails_and_is_discarded() {
    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let before = screen.order();
    kit._relay.refuse_group_events(true);
    let sent = kit
        .send_text("refused", vec![], "refused")
        .await
        .expect("sent");
    let id = sent.message_id_hex.clone();
    let row = kit
        .until_row(&mut messages, &mut screen, &id, |row| {
            !row["timeline"]["invalidationStatus"].is_null()
        })
        .await;
    assert_eq!(
        row["timeline"]["invalidationStatus"],
        "local_publish_failed"
    );
    assert_eq!(row["timeline"]["sourceMessageIdHex"], Value::Null);
    assert_eq!(row["timeline"]["clientToken"], "refused");

    // The engine took it before the relay refused it, and MDK notes no more than that.
    let status = kit.status("refused").await.expect("a status");
    assert_eq!(
        serde_json::to_value(status).expect("serialise"),
        json!({ "type": "engineOwned" })
    );
    kit._relay.refuse_group_events(false);
    let again = kit.send_text("refused", vec![], "refused").await;
    assert_eq!(again.expect("the first answer").message_id_hex, id);
    let other = kit.send_text("after", vec![], "after").await.expect("sent");
    kit.until_row(&mut messages, &mut screen, &other.message_id_hex, delivered)
        .await;
    assert_eq!(
        screen.rows[&id]["timeline"]["invalidationStatus"], "local_publish_failed",
        "the same token sent nothing"
    );

    let result = kit.discard(&id.to_uppercase()).await.expect("an answer");
    assert_eq!(result["outcome"], "discarded");
    assert_eq!(result["mediaCiphertextSha256"], json!([]));
    while screen.rows.contains_key(&id) {
        kit.next(&mut messages, &mut screen).await;
    }
    // Messages of the same second are in no certain order.
    let expected: BTreeSet<_> = before.into_iter().chain([other.message_id_hex]).collect();
    assert_eq!(
        screen.order().into_iter().collect::<BTreeSet<_>>(),
        expected
    );
    let result = kit.discard(&id).await.expect("an answer");
    assert_eq!(result["outcome"], "notFailedSend");

    // Its token went with it, so the same call is a new send.
    assert!(kit.status("refused").await.expect("a status").is_none());
    let new = kit
        .send_text("refused", vec![], "refused")
        .await
        .expect("sent");
    kit.until_row(&mut messages, &mut screen, &new.message_id_hex, delivered)
        .await;
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_that_relays_refused_shows_as_sending_while_it_is_tried_again() {
    let kit = Kit::new(1).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    kit._relay.refuse_group_events(true);
    let sent = kit.send_text("again", vec![], "again").await.expect("sent");
    let id = sent.message_id_hex.clone();
    kit.until_row(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["delivery"] == "failed"
    })
    .await;
    assert_eq!(screen.rows[&id]["timeline"]["actions"]["retry"], true);

    let (outcome, ()) = tokio::join!(kit.retry_send(&id), async {
        let row = kit
            .until_row(&mut messages, &mut screen, &id, |row| {
                row["timeline"]["delivery"] == "sending"
            })
            .await;
        assert_eq!(row["timeline"]["actions"]["retry"], false);
        assert_eq!(row["timeline"]["actions"]["delete"], "own");
        // A second press while it is tried does nothing.
        assert_eq!(kit.retry_send(&id).await, json!({ "outcome": "unchanged" }));
        kit._relay.refuse_group_events(false);
    });
    // MDK 0.24's convergence publishes what the group owes, not a message relays refused: as White Noise's retry, this
    // one is still not sent, and shows as its row says again.
    assert_eq!(outcome, json!({ "outcome": "failed", "error": null }));
    kit.until_row(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["delivery"] == "failed"
    })
    .await;

    // One that is not there is not tried.
    assert_eq!(
        kit.retry_send(&"00".repeat(32)).await,
        json!({ "outcome": "gone" })
    );
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_was_seen_is_read_and_nothing_goes_back() {
    let kit = Kit::new(0).await;
    let (peer, group) = kit.invited().await;
    let lease = kit.owner.lease().expect("lease");
    let account = kit.scope.account().account_id_hex.clone();
    let group_hex = hex::encode(group.as_slice());
    tokio::time::timeout(Duration::from_secs(60), async {
        use marmot_app::AppError::AccountWorkerBusy;
        while let Err(error) = lease.runtime.accept_group_invite(&account, &group).await {
            assert!(matches!(error, AccountWorkerBusy));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("accepted in time");
    lease
        .runtime
        .initialize_chat_read_state(&account, &group_hex)
        .expect("a start");
    for text in ["one", "two", "three"] {
        // Messages have their time in seconds.
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        let sent = lease
            .runtime
            .send_message(&peer, &group, text.as_bytes().to_vec());
        sent.await.expect("send");
    }
    until(|| {
        let row = lease.runtime.chat_list_row(&account, &group_hex);
        row.expect("read").is_some_and(|row| row.unread_count == 3)
    })
    .await;
    let query = marmot_app::AppMessageQuery {
        group_id_hex: Some(group_hex.clone()),
        kinds: Some(vec![9]),
        limit: None,
    };
    let received = lease.runtime.messages_with_query(&account, query);
    let received = received.expect("read the messages");
    let id_of = |text: &str| {
        let message = received.iter().find(|message| message.plaintext == text);
        message.expect("received").message_id_hex.clone()
    };

    let upper = group_hex.to_uppercase();
    let row = kit.mark_read(upper, &id_of("two").to_uppercase()).await;
    let row = row.expect("marked");
    assert_eq!(row["groupIdHex"], group_hex);
    assert_eq!(row["unreadCount"], 1, "all before it are read too");
    assert_eq!(row["firstUnreadMessageIdHex"], id_of("three"));
    assert_eq!(row["lastReadMessageIdHex"], id_of("two"));

    let last = kit.mark_read(group_hex.clone(), &id_of("three")).await;
    let last = last.expect("marked");
    assert_eq!(
        (&last["unreadCount"], &last["hasUnread"]),
        (&json!(0), &json!(false))
    );

    // The user's own unread mark is answered by seeing the chat.
    lease
        .runtime
        .set_chat_manually_unread(&account, &group_hex, true)
        .expect("mark it");
    let row = kit.mark_read(group_hex.clone(), &id_of("three")).await;
    assert_eq!(row.expect("marked")["manuallyMarkedUnread"], false);

    // Scrolling back, or a message that is gone, changes nothing.
    for id in [id_of("one"), "00".repeat(32)] {
        let row = kit.mark_read(group_hex.clone(), &id).await.expect("a row");
        assert_eq!(row["unreadCount"], 0);
        assert_eq!(row["lastReadMessageIdHex"], id_of("three"));
    }
    let unknown = kit.mark_read("abcd".to_owned(), &id_of("one")).await;
    assert_eq!(unknown.expect("no row"), Value::Null);
    let bad = kit.mark_read("zz".to_owned(), &id_of("one")).await;
    assert_eq!(code(bad), "InvalidHex");
    drop(lease);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_newest_message_on_the_screen_is_read_while_the_chat_s_window_is_open() {
    let kit = Kit::new(0).await;
    let (peer, group) = kit.invited().await;
    let lease = kit.owner.lease().expect("lease");
    let account = kit.scope.account().account_id_hex.clone();
    let group_hex = hex::encode(group.as_slice());
    tokio::time::timeout(Duration::from_secs(60), async {
        use marmot_app::AppError::AccountWorkerBusy;
        while let Err(error) = lease.runtime.accept_group_invite(&account, &group).await {
            assert!(matches!(error, AccountWorkerBusy));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("accepted in time");
    lease
        .runtime
        .initialize_chat_read_state(&account, &group_hex)
        .expect("a start");
    for text in ["one", "two", "three"] {
        // Messages have their time in seconds.
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        let sent = lease
            .runtime
            .send_message(&peer, &group, text.as_bytes().to_vec());
        sent.await.expect("send");
    }
    let read = |unread: u64| {
        let row = lease.runtime.chat_list_row(&account, &group_hex);
        row.expect("read")
            .is_some_and(|row| row.unread_count == unread)
    };
    until(|| read(3)).await;
    let seen = |ids: &[&String]| {
        let ids = ids.iter().map(|id| id.to_uppercase()).collect();
        mark_seen(kit.core(), kit.scope_id(), group_hex.to_uppercase(), ids)
    };

    let (opened, mut messages) = kit
        .open_in(group_hex.clone(), latest(), Some(50), 0)
        .await
        .expect("open");
    let mut screen = Screen::default();
    screen.apply(&serde_json::to_value(&opened.snapshot).expect("serialise"));
    let texts = |screen: &Screen| -> Vec<(String, String)> {
        screen
            .rows
            .iter()
            .filter(|(_, row)| row["timeline"]["kind"] == 9)
            .map(|(id, row)| {
                (
                    row["timeline"]["plaintext"]
                        .as_str()
                        .expect("text")
                        .to_owned(),
                    id.clone(),
                )
            })
            .collect()
    };
    while texts(&screen).len() < 3 {
        kit.next(&mut messages, &mut screen).await;
    }
    let ids: std::collections::BTreeMap<_, _> = texts(&screen).into_iter().collect();
    seen(&[&ids["one"], &ids["two"]]).await.expect("seen");
    until(|| read(1)).await;
    let row = lease
        .runtime
        .chat_list_row(&account, &group_hex)
        .expect("read")
        .expect("a row");
    assert_eq!(row.last_read_message_id_hex.as_ref(), Some(&ids["two"]));

    // Scrolling back marks nothing.
    seen(&[&ids["one"]]).await.expect("seen");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(read(1));

    // Nor what is seen after the window closed.
    crate::api::subscriptions::close_subscription(kit.core(), opened.sub_id)
        .await
        .expect("closed");
    seen(&[&ids["three"]]).await.expect("seen");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(read(1));
    let bad = mark_seen(kit.core(), kit.scope_id(), "zz".to_owned(), vec![]).await;
    assert_eq!(code(bad), "InvalidHex");
    drop(lease);
    kit.owner.shut_down().await;
}

/// The composer's next state that passes.
async fn until_composer(
    kit: &Kit,
    messages: &mut Messages,
    passes: impl Fn(&Value) -> bool,
) -> Value {
    loop {
        let message = tokio::time::timeout(Duration::from_secs(60), messages.recv())
            .await
            .expect("a state in time")
            .expect("a message");
        if message["type"] != "update" {
            continue;
        }
        // As the front end: the next one comes once this one is answered.
        let sub_id: U64Text = serde_json::from_value(message["subId"].clone()).expect("an id");
        kit.registry().acknowledge(sub_id.into());
        if passes(&message["data"]) {
            return message["data"].clone();
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_composer_keeps_what_is_written_in_mdk_s_draft_and_sends_it() {
    let kit = Kit::new(0).await;
    let group = kit.group_hex();
    let first = kit.draft().await;
    kit.save(
        first.revision,
        "from before",
        Some(&"cd".repeat(32)),
        json!([]),
    )
    .await
    .expect("saved");
    let (sender, mut messages) = tokio::sync::mpsc::unbounded_channel();
    let opened = open_composer(
        kit.core(),
        kit.scope_id(),
        group.to_uppercase(),
        Box::new(crate::api::chats::command_tests::Sent(sender)),
    )
    .await
    .expect("open");
    let state = serde_json::to_value(&opened.snapshot).expect("serialise");
    let ready = |state: &Value| state["draft"] == "ready";
    let state = if ready(&state) {
        state
    } else {
        until_composer(&kit, &mut messages, ready).await
    };
    assert_eq!(state["text"], "from before");
    assert_eq!(state["replyToMessageIdHex"], "cd".repeat(32));

    let edit = |sequence: u64, edit: Value| {
        let edit = serde_json::from_value(edit).expect("an edit");
        edit_composer(
            kit.core(),
            kit.scope_id(),
            group.clone(),
            U64Text(sequence),
            edit,
        )
    };
    edit(1, json!({ "type": "text", "text": "and now" })).expect("taken");
    edit(2, json!({ "type": "reply", "messageIdHex": null })).expect("taken");
    // Saved after a pause, and later still when the machine is busy.
    let mut waited = 0;
    loop {
        let draft = kit.draft().await.draft.expect("a draft");
        if (
            draft.content.as_str(),
            draft.reply_to_message_id_hex.as_deref(),
        ) == ("and now", None)
        {
            break;
        }
        assert!(waited < 10_000, "not saved: {:?}", draft.content);
        tokio::time::sleep(Duration::from_millis(100)).await;
        waited += 100;
    }

    assert!(
        send_composer(kit.core(), kit.scope_id(), group.clone(), U64Text(3))
            .await
            .expect("sent")
    );
    until_composer(&kit, &mut messages, |state| state["text"] == "").await;
    let outgoing =
        crate::api::media_write::outgoing_media(kit.core(), kit.scope_id(), group.clone())
            .await
            .expect("read");
    assert_eq!(outgoing.len(), 1, "the outbox has it");
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(kit.draft().await.draft.is_none(), "the draft let go of it");
    let bad = edit_composer(
        kit.core(),
        kit.scope_id(),
        "zz".to_owned(),
        U64Text(3),
        serde_json::from_value(json!({ "type": "text", "text": "" })).expect("an edit"),
    );
    assert_eq!(code(bad), "InvalidHex");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_sent_at_once_keep_their_order_on_both_sides() {
    let kit = Kit::new(0).await;
    let (peer, group) = kit.invited().await;
    let lease = kit.owner.lease().expect("lease");
    let account = kit.scope.account().account_id_hex.clone();
    let group_hex = hex::encode(group.as_slice());
    tokio::time::timeout(Duration::from_secs(60), async {
        use marmot_app::AppError::AccountWorkerBusy;
        while let Err(error) = lease.runtime.accept_group_invite(&account, &group).await {
            assert!(matches!(error, AccountWorkerBusy));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("accepted in time");
    lease
        .runtime
        .initialize_chat_read_state(&peer, &group_hex)
        .expect("a start");

    // One after the other, without a pause: MDK alone would give most of them the same second.
    let texts = ["one", "two", "three", "four"];
    for text in texts {
        crate::api::messages::send_text_with_client_token(
            kit.core(),
            kit.scope_id(),
            group_hex.clone(),
            text.to_owned(),
            vec![],
            text.to_owned(),
        )
        .await
        .expect("sent");
    }

    // The other side counts all of them, and shows the last.
    until(|| {
        let row = lease.runtime.chat_list_row(&peer, &group_hex);
        row.expect("read").is_some_and(|row| row.unread_count == 4)
    })
    .await;
    for (side, id) in [("sender", &account), ("receiver", &peer)] {
        let row = lease.runtime.chat_list_row(id, &group_hex);
        let row = row.expect("read").expect("a row");
        let preview = row.last_message.expect("a preview").plaintext;
        assert_eq!(preview, "four", "the {side}'s preview is the last one sent");

        let query = marmot_app::AppMessageQuery {
            group_id_hex: Some(group_hex.clone()),
            kinds: Some(vec![9]),
            limit: None,
        };
        let messages = lease.runtime.messages_with_query(id, query);
        let messages = messages.expect("read the messages");
        let seconds: Vec<_> = texts
            .iter()
            .map(|text| {
                let message = messages.iter().find(|message| message.plaintext == *text);
                message.expect("there").recorded_at
            })
            .collect();
        // So MDK's order, whose last key is the event id, is the order they were sent in.
        assert!(
            seconds.windows(2).all(|pair| pair[0] < pair[1]),
            "the {side}'s seconds {seconds:?}"
        );
    }
    drop(lease);
    kit.owner.shut_down().await;
}

/// #1037: an answer written in the second its message came in was in that second too, and MDK put it above the message
/// half of the time; the answerer's chat list then showed the message as the last one.
#[tokio::test(flavor = "multi_thread")]
async fn an_answer_at_once_comes_after_what_it_answers_on_both_sides() {
    let kit = Kit::new(0).await;
    let (peer, group) = kit.invited().await;
    let lease = kit.owner.lease().expect("lease");
    let account = kit.scope.account().account_id_hex.clone();
    let group_hex = hex::encode(group.as_slice());
    tokio::time::timeout(Duration::from_secs(60), async {
        use marmot_app::AppError::AccountWorkerBusy;
        while let Err(error) = lease.runtime.accept_group_invite(&account, &group).await {
            assert!(matches!(error, AccountWorkerBusy));
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("accepted in time");
    let preview_of = |id: &str| {
        let row = lease.runtime.chat_list_row(id, &group_hex).expect("read");
        row.and_then(|row| row.last_message)
            .map(|message| message.plaintext)
    };
    let messages_of = |id: &str| {
        let query = marmot_app::AppMessageQuery {
            group_id_hex: Some(group_hex.clone()),
            kinds: Some(vec![9]),
            limit: None,
        };
        let messages = lease.runtime.messages_with_query(id, query);
        messages.expect("read the messages")
    };

    // The other one writes early in a second, and the answer follows as soon as it is here.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let into_second = now.expect("a clock").subsec_millis();
    tokio::time::sleep(Duration::from_millis(u64::from(1_000 - into_second))).await;
    let sent = lease
        .runtime
        .send_message(&peer, &group, b"Buy my coins".to_vec());
    sent.await.expect("send");
    until(|| preview_of(&account).as_deref() == Some("Buy my coins")).await;
    crate::api::messages::send_text_with_client_token(
        kit.core(),
        kit.scope_id(),
        group_hex.clone(),
        "Who is this?".to_owned(),
        vec![],
        "answer".to_owned(),
    )
    .await
    .expect("sent");

    let has_answer = |id: &str| {
        let messages = messages_of(id);
        messages
            .iter()
            .any(|message| message.plaintext == "Who is this?")
    };
    until(|| has_answer(&peer)).await;
    for (side, id) in [("answerer", &account), ("asker", &peer)] {
        assert_eq!(
            preview_of(id).as_deref(),
            Some("Who is this?"),
            "the {side}'s preview is the answer"
        );
        let messages = messages_of(id);
        let second_of = |text: &str| {
            let message = messages.iter().find(|message| message.plaintext == text);
            message.expect("there").recorded_at
        };
        assert!(
            second_of("Buy my coins") < second_of("Who is this?"),
            "the {side}'s answer is in a later second"
        );
    }
    drop(lease);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_reaches_another_account_and_only_sends_bring_the_runtime_back() {
    let kit = Kit::new(0).await;
    let revision = kit.draft().await.revision;
    let id = "ab".repeat(32);

    kit.owner.suspend().await;
    for refused in [
        code(kit.status("a").await),
        code(kit.draft_of(kit.group_hex()).await),
        code(kit.save(revision, "typed", None, json!([])).await),
        code(kit.clear(revision).await),
        code(kit.mark_read(kit.group_hex(), &id).await),
    ] {
        assert_eq!(refused, "runtimeUnavailable");
    }
    assert_eq!(kit.owner.state().phase, RuntimePhase::Suspended);

    kit.send_text("text", vec![], "send").await.expect("sent");
    assert_eq!(kit.owner.state().phase, RuntimePhase::Running);
    for user in ["outgoing", "edit", "discard"] {
        kit.owner.suspend().await;
        // Whether it succeeds is another test's.
        match user {
            "outgoing" => drop(kit.send_outgoing(Some(&id), "text", "outgoing").await),
            "edit" => drop(kit.edit("send", "edited", "edit").await),
            _ => drop(kit.discard(&id).await),
        }
        assert_eq!(kit.owner.state().phase, RuntimePhase::Running, "{user}");
    }
    // The database is the same one, so what the front end knows stays good.
    let saved = kit.save(revision, "typed", None, json!([])).await;
    let revision = saved.expect("saved").revision;

    // The next account's front end has another scope; what comes late with this one is refused.
    kit.core.session().deactivate().await;
    for refused in [
        code(kit.send_text("text", vec![], "a").await),
        code(kit.send_outgoing(None, "text", "b").await),
        code(kit.edit("a", "text", "c").await),
        code(kit.status("a").await),
        code(kit.discard(&id).await),
        code(kit.draft_of(kit.group_hex()).await),
        code(kit.save(revision, "", None, json!([])).await),
        code(kit.clear(revision).await),
        code(kit.mark_read(kit.group_hex(), &id).await),
    ] {
        assert_eq!(refused, "scopeClosed");
    }
    kit.owner.shut_down().await;
}
