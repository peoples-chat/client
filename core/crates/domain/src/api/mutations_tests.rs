// SPDX-License-Identifier: AGPL-3.0-only
// After the rules of White Noise's MDK v0.19.0: crates/marmot-app/src/messages/intents.rs, runtime/reactions.rs and
// client/retention.rs, and crates/traits/src/polls.rs.
//! Edits, deletions, reactions, polls and disappearing messages over a real runtime and a relay in this process.

use super::*;
use crate::{
    api::{mutations::*, polls::*},
    conversation::PollType,
    conversation::mutations::pending::ReactionOperation,
    messages::SendSummary,
    mutations::{RetentionSweepReport, sweep},
    runtime::RuntimePhase,
};

type Sent = Result<SendSummary, OpenError>;

fn wire<T: serde::Serialize>(answer: Result<T, OpenError>) -> Value {
    match answer {
        Ok(data) => serde_json::to_value(data).expect("serialise"),
        Err(error) => panic!("{}", serde_json::to_value(error).expect("serialise")),
    }
}

impl Kit {
    async fn edit_sent(&self, target: &str, content: &str) -> Sent {
        edit_message(
            self.core(),
            self.id(),
            self.group_hex().to_uppercase(),
            target.to_owned(),
            content.to_owned(),
        )
        .await
    }

    async fn delete(&self, target: &str) -> Sent {
        delete_message(self.core(), self.id(), self.group_hex(), target.to_owned()).await
    }

    async fn react(&self, target: &str, emoji: &str) -> Sent {
        react_to_message(
            self.core(),
            self.id(),
            self.group_hex(),
            target.to_owned(),
            emoji.to_owned(),
        )
        .await
        .map(|sent| sent.expect("nothing on its way"))
    }

    async fn unreact(&self, target: &str) -> Sent {
        unreact_from_message(self.core(), self.id(), self.group_hex(), target.to_owned())
            .await
            .map(|sent| sent.expect("nothing on its way"))
    }

    async fn unreact_matching(&self, target: &str, emoji: &str) -> Sent {
        unreact_from_message_matching(
            self.core(),
            self.id(),
            self.group_hex(),
            target.to_owned(),
            emoji.to_owned(),
        )
        .await
    }

    async fn retry(&self) -> Sent {
        retry_group_convergence(self.core(), self.id(), self.group_hex()).await
    }

    async fn reactions(&self, id: &str) -> Result<Value, OpenError> {
        message_reactions(self.core(), self.id(), self.group_hex(), id.to_owned())
            .await
            .map(|all| serde_json::to_value(all).expect("serialise"))
    }

    async fn history(
        &self,
        target: &str,
        at: Option<u32>,
        id: Option<&str>,
        limit: u32,
    ) -> Result<Value, OpenError> {
        message_edit_history(
            self.core(),
            self.id(),
            self.group_hex(),
            target.to_owned(),
            at,
            id.map(str::to_owned),
            limit,
        )
        .await
        .map(|page| serde_json::to_value(page).expect("serialise"))
    }

    async fn search(&self, query: Value) -> Result<Value, OpenError> {
        let query = serde_json::from_value(query).expect("a query");
        timeline_messages(self.core(), self.id(), query)
            .await
            .map(|page| serde_json::to_value(page).expect("serialise"))
    }

    async fn keep_for(&self, seconds: u32) -> Sent {
        update_message_retention(self.core(), self.id(), self.group_hex(), seconds).await
    }

    async fn wipe(&self) -> Result<Value, OpenError> {
        secure_delete_expired(self.core(), self.id(), self.group_hex())
            .await
            .map(|result| serde_json::to_value(result).expect("serialise"))
    }

    async fn sweep(&self) -> Result<Value, OpenError> {
        sweep_expired_retention(self.core(), self.id())
            .await
            .map(|report| serde_json::to_value(report).expect("serialise"))
    }

    /// What the sweep's command answers at another time, in seconds.
    async fn sweep_at(&self, seconds: u64) -> Value {
        let lease = self.owner.lease().expect("lease");
        let account = &self.scope.account().account_ref;
        let swept = lease
            .runtime
            .sweep_expired_retention(account, seconds * 1_000);
        let report = RetentionSweepReport::from(swept.await.expect("swept"));
        serde_json::to_value(report).expect("serialise")
    }

    async fn poll(
        &self,
        question: &str,
        options: &[&str],
        poll_type: PollType,
        lasts: Option<u32>,
        reply_to: Option<String>,
    ) -> Sent {
        create_poll(
            self.core(),
            self.id(),
            self.group_hex(),
            question.to_owned(),
            options.iter().map(|option| (*option).to_owned()).collect(),
            poll_type,
            lasts,
            reply_to,
        )
        .await
    }

    async fn vote(&self, poll: &str, options: &[&str]) -> Sent {
        cast_poll_vote(
            self.core(),
            self.id(),
            self.group_hex(),
            poll.to_owned(),
            options.iter().map(|option| (*option).to_owned()).collect(),
        )
        .await
    }

    async fn votes(
        &self,
        poll: &str,
        at: Option<u32>,
        voter: Option<&str>,
        limit: u32,
    ) -> Result<Value, OpenError> {
        poll_votes(
            self.core(),
            self.id(),
            self.group_hex(),
            poll.to_owned(),
            at,
            voter.map(str::to_owned),
            limit,
        )
        .await
        .map(|page| serde_json::to_value(page).expect("serialise"))
    }

    /// A window over the conversation, and its last message.
    async fn last_message(&self) -> (Messages, Screen, String) {
        let (_, messages, screen) = self.open_live(latest(), 50).await;
        let id = screen.order().last().expect("a message").clone();
        (messages, screen, id)
    }

    /// Joins the group of another account, its admin, as an ordinary member. Answers the other account.
    async fn join(&mut self) -> String {
        let (peer, group) = self.invited().await;
        let lease = self.owner.lease().expect("lease");
        let account = self.scope.account().account_id_hex.clone();
        tokio::time::timeout(Duration::from_secs(60), async {
            use marmot_app::AppError::AccountWorkerBusy;
            while let Err(error) = lease.runtime.accept_group_invite(&account, &group).await {
                assert!(matches!(error, AccountWorkerBusy));
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("accepted in time");
        drop(lease);
        self.group = group;
        peer
    }

    /// Sends as another account of this runtime.
    async fn send_as(&self, account: &str, text: &str) {
        let lease = self.owner.lease().expect("lease");
        let sent = lease
            .runtime
            .send_message(account, &self.group, text.as_bytes().to_vec());
        sent.await.expect("send");
    }

    /// The account the commands are for from here on.
    async fn switch_to(&mut self, account: &str) {
        let session = self.core.session();
        let account = ScopeAccount {
            account_ref: account.to_owned(),
            account_id_hex: account.to_owned(),
        };
        let scope = session.activate(session.request(), account).await;
        self.scope = scope.expect("activate");
    }

    /// A window over the conversation once it has a text, and the id of its message.
    async fn window_with(&self, text: &str) -> (Messages, Screen, String) {
        let (_, mut messages, mut screen) = self.open_live(latest(), 50).await;
        loop {
            let place = screen.texts().iter().position(|shown| shown == text);
            if let Some(place) = place {
                let id = screen.order()[place].clone();
                return (messages, screen, id);
            }
            self.next(&mut messages, &mut screen).await;
        }
    }

    /// The texts that are still kept and contain this one.
    async fn kept(&self, text: &str) -> Vec<String> {
        let query = json!({ "groupIdHex": self.group_hex(), "search": text });
        let page = wire(self.search(query).await);
        let found = page["messages"].as_array().expect("messages").iter();
        found
            .map(|row| row["plaintext"].as_str().expect("text").to_owned())
            .collect()
    }

    /// Follows the window until a row passes.
    async fn row_that(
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

/// When a message expires, in seconds.
fn expiry(row: &Value) -> u64 {
    let at = &row["timeline"]["retentionExpiresAt"];
    at.as_u64().expect("it expires")
}

fn emojis(reactions: &Value) -> Vec<&str> {
    let all = reactions.as_array().expect("a list");
    let mut emojis: Vec<_> = all
        .iter()
        .map(|one| one["emoji"].as_str().expect("text"))
        .collect();
    emojis.sort_unstable();
    emojis
}

/// Deleted as MDK's row has it, which says who deleted it: what is on its way says nobody.
fn deleted_by_mdk(row: &Value) -> bool {
    row["timeline"]["deleted"] == true && row["timeline"]["deletionSource"] != "unknown"
}

fn sent_one(answer: Sent) -> String {
    let summary = answer.expect("sent");
    assert_eq!(summary.message_ids.len(), 1);
    summary.message_ids[0].clone()
}

const MISSING: [&str; 4] = ["", " ", "zz", "abcd"];

#[tokio::test(flavor = "multi_thread")]
async fn an_edit_replaces_the_text_and_its_versions_are_kept() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, id) = kit.last_message().await;
    let first = sent_one(kit.edit_sent(&id.to_uppercase(), "second **text**").await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["plaintext"] == "second **text**"
                && row["timeline"]["edit"]["editCount"] == 1
        })
        .await;
    assert_eq!(row["timeline"]["edit"]["editCount"], 1);
    assert_eq!(row["timeline"]["edit"]["latestEditMessageIdHex"], first);
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    let second = sent_one(kit.edit_sent(&id, "third").await);
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["edit"]["editCount"] == 2
    })
    .await;

    let all = wire(kit.history(&id, None, None, 100).await);
    let versions = all["versions"].as_array().expect("versions").clone();
    assert_eq!(all["hasMoreBefore"], false);
    let last = versions.last().expect("a version");
    assert_eq!(last["messageIdHex"], second);
    assert_eq!(last["plaintext"], "third");
    let page = wire(kit.history(&id, None, None, 1).await);
    assert_eq!(page["versions"], json!([last]));
    assert_eq!(page["hasMoreBefore"], true);
    let at = u32::try_from(last["editedAt"].as_u64().expect("a time")).expect("in range");
    let older = wire(kit.history(&id, Some(at), Some(&second), 1).await);
    assert_eq!(older["versions"][0], versions[versions.len() - 2]);

    for (at, cursor) in [(Some(at), None), (None, Some(second.as_str()))] {
        let refused = kit.history(&id, at, cursor, 1).await;
        assert_eq!(code(refused), "Runtime", "half a cursor");
    }
    for limit in [0, 101] {
        assert_eq!(code(kit.history(&id, None, None, limit).await), "Runtime");
    }
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_an_available_own_message_is_edited() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, id) = kit.last_message().await;
    assert_eq!(code(kit.edit_sent(&id, " ").await), "Runtime");
    let missing = "00".repeat(32);
    assert_eq!(
        code(kit.edit_sent(&missing, "text").await),
        "InvalidEditTarget"
    );
    for bad in MISSING {
        assert_eq!(code(kit.edit_sent(bad, "text").await), "InvalidHex");
        assert_eq!(code(kit.delete(bad).await), "InvalidHex");
        assert_eq!(code(kit.react(bad, "👍").await), "InvalidHex");
        assert_eq!(code(kit.unreact(bad).await), "InvalidHex");
        assert_eq!(code(kit.unreact_matching(bad, "👍").await), "InvalidHex");
        assert_eq!(code(kit.reactions(bad).await), "InvalidHex");
        assert_eq!(code(kit.history(bad, None, None, 1).await), "InvalidHex");
        assert_eq!(code(kit.vote(bad, &["0"]).await), "InvalidHex");
        assert_eq!(code(kit.votes(bad, None, None, 1).await), "InvalidHex");
    }

    let deletion = sent_one(kit.delete(&id.to_uppercase()).await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, deleted_by_mdk)
        .await;
    // Their own message, though they made the group: on MDK v0.22.0 an admin takes back their own as its author.
    assert_eq!(row["timeline"]["deletionSource"], "author");
    assert_eq!(row["timeline"]["deletedByMessageIdHex"], deletion);
    assert_eq!(
        code(kit.edit_sent(&id, "too late").await),
        "InvalidEditTarget"
    );
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn reactions_are_added_listed_and_taken_back() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, id) = kit.last_message().await;
    let thumb = sent_one(kit.react(&id.to_uppercase(), "👍").await);
    sent_one(kit.react(&id, "🔥").await);
    sent_one(kit.react(&id, "🎉").await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["references"]["reactions"]["totalCount"] == 3
        })
        .await;
    assert_eq!(row["references"]["reactions"]["totalKinds"], 3);
    let all = wire(kit.reactions(&id).await);
    assert_eq!(emojis(&all).len(), 3);
    let one = all.as_array().expect("a list").iter();
    let one = one.clone().find(|one| one["emoji"] == "👍").expect("ours");
    assert_eq!(one["reactionMessageIdHex"], thumb);
    assert_eq!(one["targetMessageIdHex"], id);
    assert_eq!(one["sender"], kit.scope.account().account_id_hex);

    sent_one(kit.unreact_matching(&id, "👍").await);
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["references"]["reactions"]["totalCount"] == 2
    })
    .await;
    let left = wire(kit.reactions(&id).await);
    assert_eq!(emojis(&left).len(), 2);
    assert!(!emojis(&left).contains(&"👍"));
    let again = kit.unreact_matching(&id, "👍").await;
    assert_eq!(code(again), "ReactionNotFound");

    sent_one(kit.unreact(&id).await);
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["references"]["reactions"]["totalCount"] == 0
    })
    .await;
    assert_eq!(wire(kit.reactions(&id).await), json!([]));
    assert_eq!(code(kit.unreact(&id).await), "ReactionNotFound");

    for bad in ["", &"x".repeat(65), "a\u{7}"] {
        assert_eq!(code(kit.react(&id, bad).await), "Runtime");
    }
    assert_eq!(wire(kit.reactions(&"00".repeat(32)).await), json!([]));
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_is_on_its_way_shows_in_the_window_and_overlaps_nothing() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, id) = kit.last_message().await;
    let chat = kit.group_hex().to_ascii_lowercase();
    let pending = kit.scope.outbox().pending();
    // As a command does while MDK has not answered.
    let begun = pending
        .begin_reaction(&chat, &id, ReactionOperation::Add("👍".to_owned()))
        .expect("begun");
    pending.edit(&chat, &id, "on its **way**".to_owned());
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["references"]["reactions"]["totalCount"] == 1
                && row["timeline"]["plaintext"] == "on its **way**"
        })
        .await;
    assert_eq!(
        row["references"]["reactions"]["items"][0]["viewerReacted"],
        true
    );
    assert!(row["timeline"]["edit"].is_object(), "it says Edited");
    assert!(row["timeline"]["body"].to_string().contains("way"));
    let again = react_to_message(
        kit.core(),
        kit.id(),
        kit.group_hex(),
        id.clone(),
        "👍".to_owned(),
    );
    assert!(again.await.expect("answered").is_none(), "nothing was sent");
    let back = unreact_from_message(kit.core(), kit.id(), kit.group_hex(), id.clone());
    assert!(back.await.expect("answered").is_none(), "nothing was sent");

    // Refused: all is as MDK's row has it.
    pending.end_reaction(&chat, &id, &begun, true);
    pending.edit_refused(&chat, &id, "on its **way**");
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["references"]["reactions"]["totalCount"] == 0
            && row["timeline"]["plaintext"] != "on its **way**"
    })
    .await;
    pending.deleting(&chat, &id, true);
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["deleted"] == true
    })
    .await;
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn taking_back_what_this_device_does_not_know_keeps_what_mdk_says() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, id) = kit.last_message().await;
    assert_eq!(code(kit.unreact(&id).await), "ReactionNotFound");
    // Nothing of that taking back is left to hide a later reaction.
    sent_one(kit.react(&id, "👍").await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["references"]["reactions"]["totalCount"] == 1
        })
        .await;
    assert_eq!(
        row["references"]["reactions"]["items"][0]["viewerReacted"],
        true
    );
    sent_one(kit.unreact(&id).await);
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["references"]["reactions"]["totalCount"] == 0
    })
    .await;
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn who_reacted_is_kept_current_while_it_is_followed() {
    let kit = Kit::new(1).await;
    let (_, _, id) = kit.last_message().await;
    let (sender, mut details) = tokio::sync::mpsc::unbounded_channel();
    let opened = open_reaction_details(
        kit.core(),
        kit.id(),
        kit.group_hex().to_uppercase(),
        id.to_uppercase(),
        Box::new(crate::api::chats::command_tests::Sent(sender)),
    )
    .await
    .expect("open");
    assert_eq!(
        serde_json::to_value(&opened.snapshot).expect("serialise")["type"],
        "loading"
    );
    let mut until = async |passes: &dyn Fn(&Value) -> bool| loop {
        let message: Value = tokio::time::timeout(Duration::from_secs(60), details.recv())
            .await
            .expect("details in time")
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
    };
    until(&|data| data["type"] == "empty").await;

    sent_one(kit.react(&id, "👍").await);
    let shown = until(&|data| data["type"] == "details").await;
    let own = kit.scope.account().account_id_hex.clone();
    assert_eq!(
        shown["groups"],
        json!([{ "emoji": "👍", "senders": [own], "count": 1 }])
    );
    assert_eq!(shown["refreshFailed"], false);
    // What is on its way counts before MDK has it.
    let chat = kit.group_hex().to_ascii_lowercase();
    let pending = kit.scope.outbox().pending();
    let begun = pending
        .begin_reaction(&chat, &id, ReactionOperation::Add("🎉".to_owned()))
        .expect("begun");
    until(&|data| {
        data["groups"]
            .as_array()
            .is_some_and(|groups| groups.len() == 2)
    })
    .await;
    pending.end_reaction(&chat, &id, &begun, true);
    until(&|data| {
        data["groups"]
            .as_array()
            .is_some_and(|groups| groups.len() == 1)
    })
    .await;

    sent_one(kit.unreact(&id).await);
    until(&|data| data["type"] == "empty").await;
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_deleted_message_has_no_reactions() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, id) = kit.last_message().await;
    sent_one(kit.react(&id, "👍").await);
    kit.delete(&id).await.expect("deleted");
    kit.row_that(&mut messages, &mut screen, &id, deleted_by_mdk)
        .await;
    assert_eq!(wire(kit.reactions(&id).await), json!([]));
    // Nothing is pending once all was published.
    assert_eq!(kit.retry().await.expect("tried").published, 0);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_are_searched_and_paged() {
    let kit = Kit::new(0).await;
    for text in ["first needle", "other", "second **needle**"] {
        kit.send_later(text).await;
    }
    let group = kit.group_hex();
    let all = wire(
        kit.search(json!({ "groupIdHex": group, "search": "needle" }))
            .await,
    );
    let found = all["messages"].as_array().expect("messages");
    let texts: Vec<_> = found.iter().map(|row| &row["plaintext"]).collect();
    assert_eq!(texts, ["first needle", "second **needle**"]);
    let runs = &found[1]["body"]["blocks"][0]["runs"];
    assert_eq!(runs[1]["bold"], true);

    let last = wire(
        kit.search(json!({ "groupIdHex": group, "search": "needle", "limit": 1 }))
            .await,
    );
    assert_eq!(last["messages"], json!([found[1]]));
    assert_eq!(last["hasMoreBefore"], true);
    let before = kit.search(json!({
        "groupIdHex": group,
        "search": "needle",
        "limit": 1,
        "before": found[1]["timelineAt"],
        "beforeMessageId": found[1]["messageIdHex"],
    }));
    let before = wire(before.await);
    assert_eq!(before["messages"], json!([found[0]]));
    assert_eq!(before["hasMoreBefore"], false);
    let bad = kit.search(json!({ "groupIdHex": "zz" })).await;
    assert_eq!(code(bad), "InvalidHex");

    // One message by its id, as a page gives it.
    let id = found[0]["messageIdHex"].as_str().expect("an id").to_owned();
    let one = timeline_message(kit.core(), kit.id(), group.clone(), id.to_uppercase()).await;
    assert_eq!(wire(one), found[0]);
    let unknown = timeline_message(kit.core(), kit.id(), group.clone(), "ab".repeat(32)).await;
    assert_eq!(wire(unknown), Value::Null);
    let bad = timeline_message(kit.core(), kit.id(), "zz".to_owned(), id.clone()).await;
    assert_eq!(code(bad), "InvalidHex");
    let bad = timeline_message(kit.core(), kit.id(), group.clone(), "ab".to_owned()).await;
    assert_eq!(code(bad), "InvalidHex");

    let half = kit.search(json!({ "before": 1 })).await;
    assert!(half.is_err(), "half a cursor");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_disappear_by_the_groups_timer() {
    let kit = Kit::new(0).await;
    assert_eq!(wire(kit.sweep().await), json!({ "groups": [] }));
    let nothing = wire(kit.wipe().await);
    assert_eq!(nothing["prunedMessages"], 0);

    kit.keep_for(2).await.expect("set");
    // From MDK v0.20.0 a sweep lists only the groups that had expired messages (its CHANGELOG): a timer alone is none.
    assert_eq!(wire(kit.sweep().await), json!({ "groups": [] }));
    kit.send("short-lived").await;
    let (mut messages, mut screen, _) = kit.last_message().await;
    let id = loop {
        let found = screen.rows.iter();
        let mut found = found.filter(|(_, row)| row["timeline"]["plaintext"] == "short-lived");
        if let Some((id, row)) = found.next() {
            assert_eq!(row["timeline"]["retentionSeconds"], 2);
            break id.clone();
        }
        drop(found);
        kit.next(&mut messages, &mut screen).await;
    };
    // Clocks differ: what only just expired waits for the next pass.
    let early = kit.sweep_at(expiry(&screen.rows[&id])).await;
    assert_eq!(early["groups"][0]["status"], "deferredClockSkew");
    assert_eq!(early["groups"][0]["prunedMessages"], 0);
    tokio::time::sleep(Duration::from_millis(8_500)).await;
    // The pass the app makes by itself. MDK does not tell the open window, so it says which groups to open again.
    let runtime = kit.owner.clone();
    let expired = sweep::sweep_accounts(&runtime).await;
    assert_eq!(expired.len(), 1);
    assert_eq!(
        expired[0].account_id_hex,
        kit.scope.account().account_id_hex
    );
    assert_eq!(expired[0].group_ids_hex, [kit.group_hex()]);
    assert_eq!(format!("{:?}", expired[0]), "MessagesExpired { .. }");
    assert!(sweep::sweep_accounts(&runtime).await.is_empty());
    let again = kit.open_live(latest(), 50).await.2;
    assert!(!again.rows.contains_key(&id));
    let found = kit.search(json!({ "groupIdHex": kit.group_hex(), "search": "short-lived" }));
    assert_eq!(wire(found.await)["messages"], json!([]));

    kit.send("wiped").await;
    tokio::time::sleep(Duration::from_millis(2_500)).await;
    let wiped = wire(kit.wipe().await);
    assert!(wiped["prunedMessages"].as_u64().is_some_and(|all| all > 0));
    assert_eq!(wiped["mediaCiphertextSha256"], json!([]));

    kit.keep_for(0).await.expect("turned off");
    assert_eq!(wire(kit.sweep().await), json!({ "groups": [] }));
    let unknown = update_message_retention(kit.core(), kit.id(), "abcd".to_owned(), 30);
    assert!(unknown.await.is_err());
    kit.owner.shut_down().await;
    // Nothing to sweep, and nothing breaks.
    assert!(sweep::sweep_accounts(&runtime).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_member_changes_neither_the_timer_nor_what_others_wrote() {
    let mut kit = Kit::new(0).await;
    let peer = kit.join().await;
    kit.send_as(&peer, "theirs").await;
    let (mut messages, mut screen, id) = kit.window_with("theirs").await;

    assert_eq!(
        code(kit.edit_sent(&id, "mine now").await),
        "InvalidEditTarget"
    );
    assert_eq!(code(kit.keep_for(30).await), "NotGroupAdmin");
    let refused = kit.delete(&id).await.expect_err("refused");
    assert_eq!(
        serde_json::to_value(refused).expect("serialise"),
        json!({
            "code": "Runtime",
            "details": "invalid app message payload: an available chat message and group admin authority are \
                        required to remove another account's content",
        })
    );
    sent_one(kit.react(&id, "👍").await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["references"]["reactions"]["totalCount"] == 1
        })
        .await;
    assert_eq!(row["timeline"]["deleted"], false);
    assert_eq!(row["timeline"]["plaintext"], "theirs");

    // Their own message they take back as its author.
    kit.send("mine").await;
    let (mut messages, mut screen, mine) = kit.window_with("mine").await;
    let deletion = sent_one(kit.delete(&mine).await);
    let row = kit
        .row_that(&mut messages, &mut screen, &mine, deleted_by_mdk)
        .await;
    assert_eq!(row["timeline"]["deletionSource"], "author");
    assert_eq!(row["timeline"]["deletedByMessageIdHex"], deletion);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_admin_deletes_what_a_member_wrote() {
    let mut kit = Kit::new(0).await;
    let admin = kit.join().await;
    let member = kit.scope.account().account_id_hex.clone();
    kit.send("a member's").await;

    kit.switch_to(&admin).await;
    let (mut messages, mut screen, id) = kit.window_with("a member's").await;
    assert_eq!(screen.rows[&id]["timeline"]["sender"], member);
    assert_eq!(
        code(kit.edit_sent(&id, "the admin's").await),
        "InvalidEditTarget",
        "admins remove, they do not edit"
    );
    let deletion = sent_one(kit.delete(&id).await);
    let deleted = deleted_by_mdk;
    let row = kit.row_that(&mut messages, &mut screen, &id, deleted).await;
    assert_eq!(row["timeline"]["deletionSource"], "admin");
    assert_eq!(row["timeline"]["deletedByMessageIdHex"], deletion);

    // The member sees it the same way.
    kit.switch_to(&member).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let row = kit.row_that(&mut messages, &mut screen, &id, deleted).await;
    assert_eq!(row["timeline"]["deletionSource"], "admin");
    assert_eq!(row["timeline"]["deletedByMessageIdHex"], deletion);
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_expired_message_waits_until_it_was_read() {
    let mut kit = Kit::new(0).await;
    let peer = kit.join().await;
    let lease = kit.owner.lease().expect("lease");
    // MDK deletes what expired, read or not, whenever it takes in a message. So nothing expires by the clock here: the
    // sweep is told a later time.
    let timer = lease
        .runtime
        .update_message_retention(&peer, &kit.group, 3_600);
    timer.await.expect("set");
    drop(lease);
    kit.send_as(&peer, "brief one").await;
    // Messages have their time in seconds.
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    kit.send_as(&peer, "brief two").await;
    let (_, screen, one) = kit.window_with("brief one").await;
    assert_eq!(screen.rows[&one]["timeline"]["retentionSeconds"], 3_600);
    let (_, screen, two) = kit.window_with("brief two").await;
    assert_eq!(screen.rows[&two]["timeline"]["retentionSeconds"], 3_600);
    // Nothing expired yet: from MDK v0.20.0 such a group is left out of the report.
    assert_eq!(wire(kit.sweep().await), json!({ "groups": [] }));

    // Both expired, longer ago than clocks differ.
    let later = expiry(&screen.rows[&two]) + 6;
    let waits = async |why: &str| {
        let report = kit.sweep_at(later).await;
        let group = &report["groups"][0];
        assert_eq!(group["groupIdHex"], kit.group_hex());
        assert_eq!(group["status"], "deferredUnread", "{why}");
        assert_eq!(group["prunedMessages"], 0);
        assert_eq!(kit.kept("brief").await, ["brief one", "brief two"]);
    };
    waits("none was read").await;
    let read = kit.mark_read(kit.group_hex(), &one).await;
    read.expect("marked");
    // From MDK v0.24.0 (#4433), reading an expired message lets it prune while leaving unread expired rows in place.
    let report = kit.sweep_at(later).await;
    assert_eq!(report["groups"][0]["status"], "pruned");
    assert_eq!(report["groups"][0]["prunedMessages"], 1);
    assert_eq!(kit.kept("brief").await, ["brief two"]);

    let read = kit.mark_read(kit.group_hex(), &two).await;
    read.expect("marked");
    let report = kit.sweep_at(later).await;
    assert_eq!(report["groups"][0]["status"], "pruned");
    assert!(kit.kept("brief").await.is_empty());
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_poll_is_voted_in_and_a_vote_is_replaced() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let single = PollType::SingleChoice;
    let poll = kit.poll("When?", &["Today", "Tomorrow"], single, None, None);
    let id = sent_one(poll.await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            !row["timeline"]["poll"].is_null()
        })
        .await;
    let shown = &row["timeline"]["poll"];
    assert_eq!(shown["question"], "When?");
    assert_eq!(shown["pollType"], "singleChoice");
    assert_eq!(shown["open"], true);
    let option =
        |id: &str, label: &str, votes: u32| json!({ "id": id, "label": label, "votes": votes });
    assert_eq!(
        shown["options"],
        json!([option("0", "Today", 0), option("1", "Tomorrow", 0)])
    );

    kit.vote(&id.to_uppercase(), &["0"]).await.expect("voted");
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["poll"]["localSelection"] == json!(["0"])
    })
    .await;
    tokio::time::sleep(Duration::from_millis(1_100)).await;
    kit.vote(&id, &["1"]).await.expect("replaced");
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["localSelection"] == json!(["1"])
        })
        .await;
    assert_eq!(row["timeline"]["poll"]["participants"], 1);
    assert_eq!(
        row["timeline"]["poll"]["options"],
        json!([option("0", "Today", 0), option("1", "Tomorrow", 1)])
    );

    let page = wire(kit.votes(&id, None, None, 100).await);
    let me = &kit.scope.account().account_id_hex;
    assert_eq!(page["hasMoreAfter"], false);
    assert_eq!(page["votes"][0]["voterAccountIdHex"], *me);
    assert_eq!(page["votes"][0]["optionIds"], json!(["1"]));
    let at = page["votes"][0]["votedAt"].as_u64().expect("a time");
    let at = u32::try_from(at).expect("in range");
    let after = wire(kit.votes(&id, Some(at), Some(me), 100).await);
    assert_eq!(after, json!({ "votes": [], "hasMoreAfter": false }));
    for (at, voter) in [(Some(at), None), (None, Some(me.as_str()))] {
        let refused = kit.votes(&id, at, voter, 1).await;
        assert_eq!(code(refused), "Runtime", "half a cursor");
    }
    for limit in [0, 101] {
        assert_eq!(code(kit.votes(&id, None, None, limit).await), "Runtime");
    }

    for bad in [&[][..], &["0", "1"], &["7"], &["0", "0"]] {
        assert!(kit.vote(&id, bad).await.is_err(), "{bad:?}");
    }
    let missing = "00".repeat(32);
    assert!(kit.vote(&missing, &["0"]).await.is_err());
    let none = wire(kit.votes(&missing, None, None, 1).await);
    assert_eq!(none["votes"], json!([]));
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn who_voted_is_kept_current_while_it_is_followed() {
    let kit = Kit::new(0).await;
    let single = PollType::SingleChoice;
    let id = sent_one(
        kit.poll("When?", &["Today", "Tomorrow"], single, None, None)
            .await,
    );
    let (sender, mut shown) = tokio::sync::mpsc::unbounded_channel();
    let opened = open_poll_votes(
        kit.core(),
        kit.id(),
        kit.group_hex(),
        id.to_uppercase(),
        Box::new(crate::api::chats::command_tests::Sent(sender)),
    )
    .await
    .expect("open");
    let first = serde_json::to_value(&opened.snapshot).expect("serialise");
    assert_eq!(
        (first["loading"].clone(), first["hasLoaded"].clone()),
        (json!(true), json!(false))
    );
    let mut until = async |passes: &dyn Fn(&Value) -> bool| loop {
        let message: Value = tokio::time::timeout(Duration::from_secs(60), shown.recv())
            .await
            .expect("votes in time")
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
    };
    let none = until(&|votes| votes["hasLoaded"] == true && votes["loading"] == false).await;
    assert_eq!(none["poll"]["question"], "When?");
    assert_eq!(none["voters"], 0);
    let labels: Vec<&Value> = none["groups"]
        .as_array()
        .expect("groups")
        .iter()
        .map(|group| &group["option"]["label"])
        .collect();
    assert_eq!(labels, [&json!("Today"), &json!("Tomorrow")]);

    kit.vote(&id, &["1"]).await.expect("voted");
    let me = kit.scope.account().account_id_hex.clone();
    let voted = until(&|votes| votes["voters"] == 1 && votes["loading"] == false).await;
    assert_eq!(voted["groups"][0]["voters"], json!([]));
    assert_eq!(voted["groups"][1]["voters"][0]["accountIdHex"], me);
    assert_eq!(voted["groups"][1]["voters"][0]["blocked"], false);
    // Nothing more to read: nothing is read.
    more_poll_votes(kit.core(), opened.sub_id).expect("asked");

    kit.delete(&id).await.expect("deleted");
    let gone = until(&|votes| votes["gone"] == true).await;
    assert!(gone["poll"].is_null());
    assert_eq!(gone["groups"], json!([]));
    assert_eq!(
        serde_json::to_value(more_poll_votes(kit.core(), U64Text(u64::MAX)).expect_err("none"))
            .expect("serialise")["code"],
        "Runtime"
    );
    kit.owner.shut_down().await;
}

/// #1037: a vote changed at once, in the second of the one it replaces, counted half of the time.
#[tokio::test(flavor = "multi_thread")]
async fn a_vote_changed_at_once_is_the_one_that_counts() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let single = PollType::SingleChoice;
    let poll = kit.poll("When?", &["Today", "Tomorrow"], single, None, None);
    let id = sent_one(poll.await);
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        !row["timeline"]["poll"].is_null()
    })
    .await;

    kit.vote(&id, &["0"]).await.expect("voted");
    kit.vote(&id, &["1"]).await.expect("replaced at once");
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["localSelection"] == json!(["1"])
        })
        .await;
    let counts: Vec<_> = row["timeline"]["poll"]["options"]
        .as_array()
        .expect("options")
        .iter()
        .map(|option| option["votes"].clone())
        .collect();
    assert_eq!(counts, [json!(0), json!(1)], "the last vote, once");
    let page = wire(kit.votes(&id, None, None, 100).await);
    assert_eq!(page["votes"][0]["optionIds"], json!(["1"]));
    kit.owner.shut_down().await;
}

/// MDK says whether a poll is open when it reads the row, and reads it again only when something else changes.
#[tokio::test(flavor = "multi_thread")]
async fn a_poll_on_the_screen_closes_at_its_deadline() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let single = PollType::SingleChoice;
    let poll = kit.poll("Now?", &["Yes", "No"], single, Some(2), None);
    let id = sent_one(poll.await);
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["actions"]["vote"] == true
        })
        .await;
    assert_eq!(row["timeline"]["poll"]["open"], true);
    let ends_at = row["timeline"]["poll"]["endsAt"]
        .as_u64()
        .expect("a deadline");

    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["open"] == false
        })
        .await;
    assert_eq!(row["timeline"]["actions"]["vote"], false);
    assert!(
        sweep::now_ms() / 1_000 > ends_at,
        "not before its last second"
    );
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_poll_has_choices_a_deadline_and_context() {
    let kit = Kit::new(1).await;
    let (mut messages, mut screen, target) = kit.last_message().await;
    let many = PollType::MultipleChoice;
    let now = u32::try_from(sweep::now_ms() / 1_000).expect("in range");
    let reply = Some(target.to_uppercase());
    let poll = kit.poll(" Which?\n", &["a", " ", "b", "c"], many, Some(600), reply);
    let id = sent_one(poll.await);
    kit.vote(&id, &["0", "2"]).await.expect("two of them");
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["localSelection"] == json!(["0", "2"])
        })
        .await;
    let ends_at = row["timeline"]["poll"]["endsAt"]
        .as_u64()
        .expect("a deadline");
    assert!((u64::from(now) + 600..u64::from(now) + 610).contains(&ends_at));
    assert_eq!(row["timeline"]["replyToMessageIdHex"], target);
    assert_eq!(row["timeline"]["poll"]["question"], "Which?");
    let labels: Vec<_> = row["timeline"]["poll"]["options"]
        .as_array()
        .expect("options")
        .iter()
        .map(|option| option["label"].clone())
        .collect();
    assert_eq!(labels, [json!("a"), json!("b"), json!("c")]);

    // What is wrong is said by field, and nothing is sent.
    let eleven: Vec<String> = (0..11).map(|n| n.to_string()).collect();
    let eleven: Vec<&str> = eleven.iter().map(String::as_str).collect();
    for (question, options, issue) in [
        (" ", &["a", "b"][..], "missingQuestion"),
        ("q", &["a"], "tooFewOptions"),
        ("q", &["a", ""], "tooFewOptions"),
        ("q", &eleven, "tooManyOptions"),
        ("q", &["a", "A"], "duplicateOption"),
    ] {
        let refused = kit.poll(question, options, many, None, None).await;
        let refused = serde_json::to_value(refused.expect_err("refused")).expect("serialise");
        assert_eq!(refused, json!({ "code": "PollRefused", "issue": issue }));
    }
    let month = 31 * 24 * 60 * 60;
    let refused = kit.poll("q", &["a", "b"], many, Some(month), None).await;
    assert_eq!(code(refused), "Runtime", "MDK takes 30 days at most");
    let refused = kit.poll("q", &["a", "b"], many, None, Some("zz".to_owned()));
    assert_eq!(code(refused.await), "InvalidHex");
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn nothing_reaches_another_account_and_only_the_user_brings_the_runtime_back() {
    let kit = Kit::new(0).await;
    let id = "ab".repeat(32);
    kit.owner.suspend().await;
    for refused in [
        code(kit.reactions(&id).await),
        code(kit.history(&id, None, None, 1).await),
        code(kit.search(json!({})).await),
        code(kit.votes(&id, None, None, 1).await),
        code(kit.wipe().await),
        code(kit.sweep().await),
    ] {
        assert_eq!(refused, "runtimeUnavailable");
    }
    assert_eq!(kit.owner.state().phase, RuntimePhase::Suspended);
    for user in [
        "edit", "delete", "react", "unreact", "match", "retry", "timer", "poll", "vote",
    ] {
        kit.owner.suspend().await;
        // Whether it succeeds is another test's.
        let single = PollType::SingleChoice;
        drop(match user {
            "edit" => kit.edit_sent(&id, "text").await,
            "delete" => kit.delete(&id).await,
            "react" => kit.react(&id, "👍").await,
            "unreact" => kit.unreact(&id).await,
            "match" => kit.unreact_matching(&id, "👍").await,
            "retry" => kit.retry().await,
            "timer" => kit.keep_for(30).await,
            "poll" => kit.poll("q", &["a", "b"], single, None, None).await,
            _ => kit.vote(&id, &["0"]).await,
        });
        assert_eq!(kit.owner.state().phase, RuntimePhase::Running, "{user}");
    }

    kit.core.session().deactivate().await;
    let single = PollType::SingleChoice;
    for refused in [
        code(kit.edit_sent(&id, "text").await),
        code(kit.delete(&id).await),
        code(kit.react(&id, "👍").await),
        code(kit.unreact(&id).await),
        code(kit.unreact_matching(&id, "👍").await),
        code(kit.retry().await),
        code(kit.keep_for(30).await),
        code(kit.poll("q", &["a", "b"], single, None, None).await),
        code(kit.vote(&id, &["0"]).await),
        code(kit.reactions(&id).await),
        code(kit.history(&id, None, None, 1).await),
        code(kit.search(json!({})).await),
        code(kit.votes(&id, None, None, 1).await),
        code(kit.wipe().await),
        code(kit.sweep().await),
    ] {
        assert_eq!(refused, "scopeClosed");
    }
    kit.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_press_on_an_option_votes_and_shows_on_the_window_until_mdk_has_it() {
    let kit = Kit::new(0).await;
    let (_, mut messages, mut screen) = kit.open_live(latest(), 50).await;
    let several = PollType::MultipleChoice;
    let id = sent_one(
        kit.poll("When?", &["Today", "Tomorrow"], several, None, None)
            .await,
    );
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["actions"]["vote"] == true
    })
    .await;
    let press = async |option: &str| {
        vote_in_poll(
            kit.core(),
            kit.id(),
            kit.group_hex(),
            id.to_uppercase(),
            option.to_owned(),
        )
        .await
    };
    let shown = |row: &Value| {
        (
            row["timeline"]["poll"]["localSelection"].clone(),
            row["timeline"]["poll"]["pendingSelection"].clone(),
        )
    };

    press("0").await.expect("voted");
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["localSelection"] == json!(["0"])
        })
        .await;
    // Once MDK's row has it, nothing is on its way.
    let row = if row["timeline"]["poll"]["pendingSelection"].is_null() {
        row
    } else {
        kit.row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["pendingSelection"].is_null()
        })
        .await
    };
    assert_eq!(shown(&row), (json!(["0"]), Value::Null));

    // Several are taken in, in the poll's order; taking out the last one is no vote.
    press("1").await.expect("voted");
    kit.row_that(&mut messages, &mut screen, &id, |row| {
        row["timeline"]["poll"]["localSelection"] == json!(["0", "1"])
    })
    .await;
    press("0").await.expect("voted");
    press("1").await.expect("nothing");
    press("9").await.expect("nothing");
    let row = kit
        .row_that(&mut messages, &mut screen, &id, |row| {
            row["timeline"]["poll"]["localSelection"] == json!(["1"])
                && row["timeline"]["poll"]["pendingSelection"].is_null()
        })
        .await;
    assert_eq!(row["timeline"]["poll"]["options"][1]["votes"], 1);
    kit.owner.shut_down().await;
}
