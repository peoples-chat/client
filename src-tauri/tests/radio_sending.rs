// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_chat.rs, core/tests/radio_reach.rs and
// core/tests/radio_confirmation.rs. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! Reach, the route of a send and its confirmation (#1029, docs/radio.md), over MDK and a relay on this machine: two
//! clients ([two-client-tests.md](../../docs/two-client-tests.md)), each with its radio path following MDK's events and
//! relay liveness as the app does, and a fake MeshCore companion radio over TCP. No hardware.

mod support;

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cgka_traits::GroupId;
use marmot_app::{
    AppMessageQuery, DirectConversationOptions, LocalSendStatus, RelayLivenessStatus,
    RuntimeRelayLivenessSubscription,
};
use peoples_chat_fake_radio::{Config, FakeRadio, put_in_range};
use peoples_chat_lib::radio::{
    ChatReach, MdkChatState, Mesh, MeshCoreRadio, RadioIssue, RadioPath, RadioRecords, RadioStore,
    Reach, SendPath, TransmissionReason, follow, follow_relays,
};
use support::{Client, STAGE_DEADLINE, TestRelay, scenario};
use tokio::task::JoinHandle;
use tokio::time::Instant;

/// A client with its radio path, following MDK's events and relay liveness as the app does, and a fake radio.
struct Side {
    client: Client,
    path: Arc<RadioPath>,
    fake: FakeRadio,
    radio: Arc<MeshCoreRadio>,
    followers: Vec<JoinHandle<()>>,
}

impl Drop for Side {
    fn drop(&mut self) {
        for follower in &self.followers {
            follower.abort();
        }
    }
}

impl Side {
    async fn new(relay: &TestRelay, radio_name: &str) -> Self {
        let client = Client::with_account(relay).await;
        let lease = client.lease();
        let account = client.account().to_owned();
        let store = RadioStore::open_for_account(&lease.home, &account).expect("a store");
        let state = MdkChatState::new(lease.runtime.clone(), &account);
        let records = Arc::new(RadioRecords::new(Arc::new(state), Arc::new(store)));
        let runtime = lease.runtime.clone();
        let known_account = account.clone();
        let path = RadioPath::new(
            Arc::clone(&records),
            Arc::new(move |chat, id| {
                let query = AppMessageQuery {
                    group_id_hex: Some(chat.to_owned()),
                    kinds: Some(vec![9]),
                    limit: None,
                };
                runtime
                    .messages_with_query(&known_account, query)
                    .is_ok_and(|messages| messages.iter().any(|m| m.message_id_hex == id))
            }),
        );
        let liveness = Arc::new(
            lease
                .runtime
                .subscribe_relay_liveness(&account)
                .await
                .expect("follow the relays"),
        );
        path.relays_changed(&links(&liveness.snapshot), Instant::now());
        let followers = vec![
            tokio::spawn(follow(
                Arc::downgrade(&records),
                lease.runtime.subscribe_events(),
            )),
            tokio::spawn(follow_relays(Arc::downgrade(&path), move || {
                next_links(Arc::clone(&liveness))
            })),
        ];
        drop(lease);
        let fake = FakeRadio::start(Config {
            name: radio_name.to_owned(),
            ..Config::default()
        })
        .await
        .expect("a fake radio");
        let radio = Arc::new(
            MeshCoreRadio::connect_tcp("127.0.0.1", fake.addr().port())
                .await
                .expect("connect to the fake radio"),
        );
        Self {
            client,
            path,
            fake,
            radio,
            followers,
        }
    }

    fn account(&self) -> &str {
        self.client.account()
    }

    async fn reach(&self, chat: &str) -> ChatReach {
        self.path.chat_reach(chat).await
    }
}

/// As the app's glue does: each relay by its address, and whether it is connected.
fn links(rows: &[marmot_app::RelayLiveness]) -> Vec<(String, bool)> {
    rows.iter()
        .map(|row| {
            (
                row.url.clone(),
                row.status == RelayLivenessStatus::Connected,
            )
        })
        .collect()
}

async fn next_links(
    liveness: Arc<RuntimeRelayLivenessSubscription>,
) -> Option<Vec<(String, bool)>> {
    liveness
        .recv()
        .await
        .ok()
        .flatten()
        .map(|rows| links(&rows))
}

fn chat_id(group: &GroupId) -> String {
    hex::encode(group.as_slice())
}

/// Polls until `ready` gives something; only the app's own followers move things on.
async fn until<T>(stage: &str, mut ready: impl AsyncFnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + STAGE_DEADLINE;
    loop {
        if let Some(found) = ready().await {
            return found;
        }
        assert!(Instant::now() < deadline, "timed out: {stage}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn direct_chat(alice: &Side, bob: &Side) -> GroupId {
    let group = alice
        .client
        .lease()
        .runtime
        .start_direct_conversation_with_options(
            alice.account(),
            bob.account(),
            DirectConversationOptions::default(),
        )
        .await
        .expect("start a direct chat");
    bob.client.accept_invite(&group).await;
    group
}

/// Waits until `to` has taken the record `from` has now in the chat, and `from`'s key is published.
async fn has_record_of(to: &Side, from: &Side, chat: &str) {
    until("the contact's radio record", async || {
        let own = from.path.records().own_record(chat, Mesh::MeshCore)?;
        (own.published && to.path.records().contact_record(chat, Mesh::MeshCore)? == own.record)
            .then_some(())
    })
    .await;
}

fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

/// While the relay is up the chat goes by the internet. Once MDK's liveness says it has gone, the chat is reachable by
/// radio: a text MDK takes offline goes by radio too, Bob's app keeps it under MDK's id, and Bob's radio confirms it. Once
/// the relay is back, the internet again; MDK publishes the text, and Bob's copy has the radio's id.
#[tokio::test(flavor = "multi_thread")]
async fn offline_a_text_goes_by_radio_is_confirmed_and_its_relay_copy_follows() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);
        put_in_range(&alice.fake, &bob.fake);
        alice.path.attach_radio(alice.radio.clone()).await.unwrap();
        bob.path.attach_radio(bob.radio.clone()).await.unwrap();
        has_record_of(&bob, &alice, &chat).await;
        has_record_of(&alice, &bob, &chat).await;

        // 1. The relay is up: the internet.
        until("the internet", async || {
            (alice.reach(&chat).await.reach == Reach::Internet).then_some(())
        })
        .await;
        let lease = alice.client.lease();
        let online = lease
            .runtime
            .submit_text(
                alice.account(),
                &group,
                "Online".to_owned(),
                "t-1".to_owned(),
            )
            .await
            .unwrap();
        let went = alice
            .path
            .after_submit(&chat, &online.message_id_hex, "Online", 0..=0)
            .await;
        assert_eq!(went, SendPath::Internet);
        assert!(alice.path.transmissions().is_empty());

        // 2. The relay goes away. MDK's liveness reports it; after DOWN_AFTER the chat is reachable by radio.
        relay.set_offline(true);
        until("reachable by radio", async || {
            (alice.reach(&chat).await
                == ChatReach {
                    reach: Reach::Radio,
                    radio_issue: None,
                })
            .then_some(())
        })
        .await;
        let text = "Meet at the bridge at nine";
        let before = now_seconds();
        let accepted = lease
            .runtime
            .submit_text(alice.account(), &group, text.to_owned(), "t-2".to_owned())
            .await
            .expect("MDK takes the text offline");
        let id = accepted.message_id_hex;
        let went = alice
            .path
            .after_submit(&chat, &id, text, before..=now_seconds())
            .await;
        assert_eq!(went, SendPath::Radio);
        let received = until("Bob's app keeps it", async || {
            bob.path
                .store()
                .message(&id)
                .filter(|message| !message.outgoing)
        })
        .await;
        assert_eq!(received.text.as_deref(), Some(text));
        assert_eq!(received.sender, alice.account());
        until("Bob's radio confirms it", async || {
            alice
                .path
                .store()
                .message(&id)
                .filter(|message| message.confirmed)
        })
        .await;
        let logged = alice.path.transmissions();
        assert_eq!(logged.len(), 1);
        assert_eq!(logged[0].reason, TransmissionReason::Message);

        // A mention gives MDK's id a tag a packet can't carry: it waits for the internet.
        let npub = marmot_app::npub_for_account_id(bob.account()).unwrap();
        let mention = format!("Hi nostr:{npub}");
        let before = now_seconds();
        let tagged = lease
            .runtime
            .submit_text(alice.account(), &group, mention.clone(), "t-3".to_owned())
            .await
            .unwrap();
        let went = alice
            .path
            .after_submit(
                &chat,
                &tagged.message_id_hex,
                &mention,
                before..=now_seconds(),
            )
            .await;
        assert_eq!(went, SendPath::Waits);
        assert_eq!(alice.path.transmissions().len(), 1);

        // 3. The relay is back: the internet again, and the relay copy has the radio's id.
        // First MDK finishes its offline attempts, as in mdk's tests/offline_queued_sends.rs: an edge that comes while a
        // send is still queued is spent on the dead connection, and that send then waits for a backed-off retry.
        for token in ["t-2", "t-3"] {
            until("MDK has tried to publish offline", async || {
                matches!(
                    lease
                        .runtime
                        .local_send_status(alice.account(), &group, token)
                        .expect("read a send's status"),
                    Some(LocalSendStatus::Completed(_))
                )
                .then_some(())
            })
            .await;
        }
        drop(lease);
        // Each side's reach turns to the internet once MDK's liveness sees the relay again. Only then is MDK told, as the
        // app's connectivity recovery does on the network's return: an edge before MDK has its connection back is spent
        // on the dead one, and the retained text would wait for a backed-off retry.
        relay.set_offline(false);
        for side in [&alice, &bob] {
            until("the internet again", async || {
                (side.reach(&chat).await.reach == Reach::Internet).then_some(())
            })
            .await;
        }
        for side in [&alice, &bob] {
            let lease = side.client.lease();
            lease.runtime.notify_connectivity_restored().await.unwrap();
            lease.runtime.catch_up_accounts().await.unwrap();
        }
        let copy = bob.client.receive(&alice.client, &group, text).await;
        assert_eq!(copy, id);
    })
    .await;
}

/// Without a radio of its own the chat can't be reached by radio, and a text waits for the relay.
#[tokio::test(flavor = "multi_thread")]
async fn without_a_radio_a_text_waits_for_the_relay() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);
        relay.set_offline(true);
        until("unreachable", async || {
            (alice.reach(&chat).await
                == ChatReach {
                    reach: Reach::Unreachable,
                    radio_issue: Some(RadioIssue::NoRadio),
                })
            .then_some(())
        })
        .await;
        let before = now_seconds();
        let accepted = alice
            .client
            .lease()
            .runtime
            .submit_text(
                alice.account(),
                &group,
                "Later".to_owned(),
                "t-1".to_owned(),
            )
            .await
            .unwrap();
        let went = alice
            .path
            .after_submit(
                &chat,
                &accepted.message_id_hex,
                "Later",
                before..=now_seconds(),
            )
            .await;
        assert_eq!(went, SendPath::Waits);
        assert!(alice.path.transmissions().is_empty());
    })
    .await;
}
