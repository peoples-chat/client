// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/format.rs (the message id),
// core/src/radio/address.rs and docs/radio-format-v0.md (the v1 record and its components). Brian allowed taking the radio
// code from main (2026-12-03). White Noise has no radio.
//! Spike #1025: does the radio format of the earlier client hold on MDK v0.19.0? Two clients, a relay on this machine and a
//! fake radio that hands a text from one to the other. See docs/radio.md.

mod support;

use std::{collections::VecDeque, sync::Mutex};

use cgka_traits::{
    GroupId, MARMOT_APP_EVENT_KIND_CHAT, SendAcceptDisposition, app_event::canonical_event_id,
};
use marmot_app::{AppMessageRecord, DirectConversationOptions, LocalSendStatus};
use support::{Client, TestRelay, scenario, wait_until};

/// The components of the earlier client: the account whose key sorts first writes `0xf910`, the other `0xf911`.
const FIRST: u16 = 0xf910;
const SECOND: u16 = 0xf911;

/// The id MDK gives a text without mentions, rebuilt from what a radio packet carries: the sender's account key, the send
/// time in seconds and the text. As `format::message_id` on main.
fn radio_message_id(sender: &str, sent_at: u32, text: &str) -> String {
    canonical_event_id(
        sender,
        u64::from(sent_at),
        MARMOT_APP_EVENT_KIND_CHAT,
        &[],
        text,
    )
}

/// A version 1 radio record, as in docs/radio-format-v0.md on main: canonical JSON, about 250 bytes.
fn record(name: &str, address: char, key: char) -> Vec<u8> {
    let address = address.to_string().repeat(64);
    let key = key.to_string().repeat(64);
    let record = format!(
        r#"[{{"addr":"{address}","at":1795300000000,"bw":62500,"cr":8,"freq":869618,"mesh":"meshcore","name":"{name}","rk":"{key}","rkn":1,"sf":8,"v":1}}]"#
    );
    record.into_bytes()
}

/// What a radio packet of format v0 carries apart from the sealed text's bytes, and the text.
#[derive(Clone, Debug, PartialEq)]
struct RadioText {
    sent_at: u32,
    text: String,
}

/// A mesh of two radios in memory: no hardware, no encryption. It only carries what the real packet carries.
#[derive(Default)]
struct FakeRadio(Mutex<VecDeque<RadioText>>);

impl FakeRadio {
    fn send(&self, packet: RadioText) {
        self.0.lock().expect("the air").push_back(packet);
    }

    fn receive(&self) -> Option<RadioText> {
        self.0.lock().expect("the air").pop_front()
    }
}

/// Alice's direct chat with Bob, accepted, as the app starts one.
async fn direct_chat(alice: &Client, bob: &Client) -> GroupId {
    let group = alice
        .lease()
        .runtime
        .start_direct_conversation_with_options(
            alice.account(),
            bob.account(),
            DirectConversationOptions::default(),
        )
        .await
        .expect("start a direct chat");
    bob.accept_invite(&group).await;
    group
}

async fn component(client: &Client, group: &GroupId, id: u16) -> Option<Vec<u8>> {
    client
        .lease()
        .runtime
        .group_app_component(client.account(), group, id)
        .await
        .expect("read a component")
}

/// Polls a component until it holds `expected`.
async fn until_component(client: &Client, group: &GroupId, id: u16, expected: &[u8]) {
    let deadline = tokio::time::Instant::now() + support::STAGE_DEADLINE;
    while component(client, group, id).await.as_deref() != Some(expected) {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out: component {id:#06x} arrives"
        );
        tokio::time::sleep(support::POLL_INTERVAL).await;
    }
}

async fn write_component(client: &Client, group: &GroupId, id: u16, data: Vec<u8>) {
    client
        .lease()
        .runtime
        .update_app_component(client.account(), group, id, data)
        .await
        .expect("write a component");
}

/// The component each account writes, by the rule of the earlier client.
fn own_component(own: &Client, other: &Client) -> u16 {
    if own.account() < other.account() {
        FIRST
    } else {
        SECOND
    }
}

fn only(mut messages: Vec<AppMessageRecord>) -> AppMessageRecord {
    assert_eq!(messages.len(), 1, "one message: {messages:?}");
    messages.remove(0)
}

/// Each member writes its record into the direct chat's state, and the other reads it. Both are admins of a direct chat,
/// so both can write.
#[tokio::test(flavor = "multi_thread")]
async fn each_side_reads_the_radio_record_the_other_wrote() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = direct_chat(&alice, &bob).await;
        let (alices, bobs) = (own_component(&alice, &bob), own_component(&bob, &alice));
        assert_ne!(alices, bobs);
        assert_eq!(
            component(&alice, &group, alices).await,
            None,
            "no record yet"
        );

        let alice_record = record("Alice's radio", 'a', '1');
        assert!(alice_record.len() < 300, "about 250 bytes");
        write_component(&alice, &group, alices, alice_record.clone()).await;
        until_component(&bob, &group, alices, &alice_record).await;

        let bob_record = record("Bob's radio", 'b', '2');
        write_component(&bob, &group, bobs, bob_record.clone()).await;
        until_component(&alice, &group, bobs, &bob_record).await;
        // One write leaves the other member's component as it was.
        assert_eq!(component(&bob, &group, alices).await, Some(alice_record));

        // MDK replaces a component and cannot remove one: an empty one stays, and reads as no record.
        write_component(&alice, &group, alices, Vec::new()).await;
        until_component(&bob, &group, alices, &[]).await;
    })
    .await;
}

/// A text sent without internet has its id at once; that id is what the receiver rebuilds from the radio packet, and the
/// relay copy that arrives later carries it, so the receiver keeps one message.
#[tokio::test(flavor = "multi_thread")]
async fn a_text_sent_offline_keeps_the_id_the_radio_rebuilds() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = direct_chat(&alice, &bob).await;
        let radio = FakeRadio::default();

        relay.set_offline(true);
        let text = "Meet at the bridge at nine";
        let accepted = alice
            .lease()
            .runtime
            .submit_text(
                alice.account(),
                &group,
                text.to_owned(),
                "radio-1".to_owned(),
            )
            .await
            .expect("the text is taken while offline");
        let id = accepted.message_id_hex;

        // The sender's copy: its time and text give the id, as a packet would carry them.
        let sent = only(alice.messages_from(&alice, &group, text));
        assert_eq!(sent.message_id_hex, id);
        assert!(sent.tags.is_empty(), "a plain text has no tags");
        let sent_at = u32::try_from(sent.recorded_at).expect("seconds fit in the packet's 4 bytes");
        assert_eq!(radio_message_id(alice.account(), sent_at, text), id);

        // Without internet MDK finishes the send as published nowhere, and keeps the exact event to publish later.
        wait_until("MDK has tried to publish", || {
            matches!(
                send_status(&alice, &group, "radio-1"),
                Some(LocalSendStatus::Completed(_))
            )
        })
        .await;
        let Some(LocalSendStatus::Completed(summary)) = send_status(&alice, &group, "radio-1")
        else {
            unreachable!("a completed send stays completed")
        };
        assert_eq!(summary.published, 0);
        assert_eq!(summary.message_ids, vec![id.clone()]);
        assert_eq!(
            summary.accept_disposition,
            SendAcceptDisposition::CompletionUnknown
        );
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        assert!(
            bob.messages(&group).is_empty(),
            "nothing came over the relay"
        );

        // By radio: Bob's app rebuilds the id from the sender its radio heard, the time and the text.
        radio.send(RadioText {
            sent_at,
            text: text.to_owned(),
        });
        let heard = radio.receive().expect("the packet arrives");
        let rebuilt = radio_message_id(alice.account(), heard.sent_at, &heard.text);
        assert_eq!(rebuilt, id);

        // The internet is back, and each app tells MDK so, as src/connectivity does: MDK publishes the retained event,
        // and Bob's copy has the radio's id.
        relay.set_offline(false);
        for client in [&alice, &bob] {
            let lease = client.lease();
            lease
                .runtime
                .notify_connectivity_restored()
                .await
                .expect("tell MDK the network is back");
            lease.runtime.catch_up_accounts().await.expect("catch up");
        }
        // One recovery, as the app makes; the copy then takes some seconds. The time goes into docs/radio.md.
        let back = tokio::time::Instant::now();
        let received = bob.receive(&alice, &group, text).await;
        eprintln!(
            "the relay copy arrived {:?} after the recovery",
            back.elapsed()
        );
        assert_eq!(received, rebuilt);
        let received = only(bob.messages_from(&alice, &group, text));
        assert_eq!(received.recorded_at, u64::from(heard.sent_at));
    })
    .await;
}

/// A text with a mention gets a `p` tag, so a packet, which carries no tags, cannot rebuild its id: such a text waits for
/// the internet. The sender checks the id before it sends by radio.
#[tokio::test(flavor = "multi_thread")]
async fn a_mention_changes_the_id_so_the_text_waits_for_the_internet() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = direct_chat(&alice, &bob).await;

        relay.set_offline(true);
        let npub = marmot_app::npub_for_account_id(bob.account()).expect("Bob's npub");
        let text = format!("Hi nostr:{npub}");
        let accepted = alice
            .lease()
            .runtime
            .submit_text(alice.account(), &group, text.clone(), "radio-2".to_owned())
            .await
            .expect("the text is taken while offline");
        let sent = only(alice.messages_from(&alice, &group, &text));
        assert_eq!(sent.message_id_hex, accepted.message_id_hex);
        assert_eq!(
            sent.tags,
            vec![vec!["p".to_owned(), bob.account().to_owned()]]
        );
        let sent_at = u32::try_from(sent.recorded_at).expect("seconds");
        assert_ne!(
            radio_message_id(alice.account(), sent_at, &text),
            accepted.message_id_hex,
            "a packet cannot carry this id"
        );
        assert_eq!(
            canonical_event_id(
                alice.account(),
                sent.recorded_at,
                MARMOT_APP_EVENT_KIND_CHAT,
                &sent.tags,
                &text
            ),
            accepted.message_id_hex,
            "the id is the event's, tags included"
        );
    })
    .await;
}

fn send_status(client: &Client, group: &GroupId, token: &str) -> Option<LocalSendStatus> {
    client
        .lease()
        .runtime
        .local_send_status(client.account(), group, token)
        .expect("read a send's status")
}
