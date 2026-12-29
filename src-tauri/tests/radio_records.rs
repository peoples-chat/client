// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/issue_128_radio_records.rs,
// core/tests/issue_163_exposed_radio_keys.rs and core/tests/issue_35_radio_contacts.rs. Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! The radio records in a direct chat's state (#1028, docs/radio.md), over MDK and a relay on this machine: two or three
//! clients ([two-client-tests.md](../../docs/two-client-tests.md)), each with its radio store, its records and a fake
//! MeshCore companion radio over TCP. No hardware.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cgka_traits::GroupId;
use marmot_app::{DirectConversationOptions, MemberResolutionPolicy};
use pc_testkit::two_clients::{
    Client, LOOK_AGAIN, STAGE_DEADLINE, TestRelay, Wake, scenario, until,
};
use peoples_chat_fake_radio::{Config, FakeRadio, put_in_range};
use peoples_chat_lib::radio::{
    Arrival, MdkChatState, Mesh, MeshCoreRadio, Radio, RadioEvent, RadioInbox, RadioRecords,
    RadioStore, decode_component, encode_component, follow, format, radio_component_id,
    receive_text_message,
};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;
use tokio::time::Instant;

/// A client with its records, following MDK's events as the app does, and a fake radio of its own.
struct Side {
    client: Client,
    records: Arc<RadioRecords>,
    fake: FakeRadio,
    radio: Arc<MeshCoreRadio>,
    follower: JoinHandle<()>,
}

impl Drop for Side {
    fn drop(&mut self) {
        self.follower.abort();
    }
}

impl Side {
    async fn new(relay: &TestRelay, radio_name: &str) -> Self {
        let client = Client::with_account(relay).await;
        let lease = client.lease();
        let store = RadioStore::open_for_account(&lease.home, client.account()).expect("a store");
        let state = MdkChatState::new(lease.runtime.clone(), client.account());
        let records = Arc::new(RadioRecords::new(Arc::new(state), Arc::new(store)));
        let follower = tokio::spawn(follow(
            Arc::downgrade(&records),
            lease.runtime.subscribe_events(),
        ));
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
            records,
            fake,
            radio,
            follower,
        }
    }

    fn account(&self) -> &str {
        self.client.account()
    }

    async fn attach(&self) {
        self.records
            .attach_radio(self.radio.clone())
            .await
            .expect("attach the radio");
    }

    fn radio_key(&self) -> String {
        hex::encode(self.fake.public_key())
    }

    /// The contacts the fake radio holds: key and name.
    fn held(&self) -> Vec<(String, String)> {
        self.fake
            .contacts()
            .into_iter()
            .map(|contact| (hex::encode(contact.public_key), contact.name))
            .collect()
    }

    async fn component(&self, group: &GroupId, owner: &str, peer: &str) -> Option<Vec<u8>> {
        self.client
            .lease()
            .runtime
            .group_app_component(self.account(), group, radio_component_id(owner, peer))
            .await
            .expect("read a component")
    }
}

fn chat_id(group: &GroupId) -> String {
    hex::encode(group.as_slice())
}

/// What wakes a wait on `sides`: their MDK events, which bring each epoch and so each record, and their radios' events.
/// Only the app's own followers and refreshes move things on.
fn wake(sides: &[&Side]) -> Wake {
    sides.iter().fold(Wake::default(), |wake, side| {
        wake.app(&side.client).channel(side.radio.events())
    })
}

/// Alice's direct chat with Bob, accepted, as the app starts one.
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

/// Waits until `to` has taken the record that `from` has now in the chat, and `from`'s key is published.
async fn has_record_of(to: &Side, from: &Side, chat: &str) {
    until(
        "the contact's radio record",
        &wake(&[to, from]),
        async || {
            let own = from.records.own_record(chat, Mesh::MeshCore)?;
            (own.published && to.records.contact_record(chat, Mesh::MeshCore)? == own.record)
                .then_some(())
        },
    )
    .await;
}

fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

/// Each member writes its record into the direct chat's state; the other reads it on the epoch it brings, puts the
/// radio it names into its own radio's contacts, and opens what that radio sends with its key.
#[tokio::test(flavor = "multi_thread")]
async fn records_travel_through_the_chat_state_and_open_the_contacts_packets() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);

        alice.attach().await;
        bob.attach().await;
        // From here on only the followers read: each epoch brings the other's record.
        has_record_of(&bob, &alice, &chat).await;
        has_record_of(&alice, &bob, &chat).await;

        // Each record is in its writer's own component, as the other device reads the state.
        let alices = alice
            .records
            .own_record(&chat, Mesh::MeshCore)
            .unwrap()
            .record;
        let state = bob.component(&group, alice.account(), bob.account()).await;
        assert_eq!(state, Some(encode_component([&alices])));
        assert!(state.unwrap().len() < 300, "about 250 bytes");
        assert_eq!(alices.addr.key(), alice.radio_key());
        assert_eq!(alices.name, "Alice's radio");
        assert_eq!(
            (alices.freq, alices.bw, alices.sf, alices.cr),
            (869_618, 62_500, 8, 8)
        );

        // Each radio holds the other's, under the name its record gives, without having heard it.
        let both = wake(&[&alice, &bob]);
        until("Bob's radio holds Alice's", &both, async || {
            (bob.held() == vec![(alice.radio_key(), "Alice's radio".to_owned())]).then_some(())
        })
        .await;
        until("Alice's radio holds Bob's", &both, async || {
            (alice.held() == vec![(bob.radio_key(), "Bob's radio".to_owned())]).then_some(())
        })
        .await;

        // Alice's radio sends a packet sealed with her record's key; Bob's app opens it with the key it took.
        put_in_range(&alice.fake, &bob.fake);
        let mut bobs_events = bob.radio.events();
        let sending = alice
            .records
            .store()
            .take_counter(&chat, Mesh::MeshCore)
            .unwrap()
            .expect("the key is in the chat's state");
        let sent_at = u32::try_from(now_ms() / 1000).unwrap();
        let text = "Meet at the bridge";
        let packet = format::to_text_message(&format::seal_text(
            &sending.key,
            sending.number,
            sending.counter,
            sent_at,
            text,
        ));
        alice
            .radio
            .send_text(&bob.radio_key(), &packet)
            .await
            .expect("the radio holds Bob's radio");
        let carried = loop {
            let event = tokio::time::timeout(STAGE_DEADLINE, bobs_events.recv())
                .await
                .expect("a radio event in time")
                .expect("events");
            if let RadioEvent::TextReceived { text, .. } = event {
                break text;
            }
        };
        let received = receive_text_message(
            &mut RadioInbox::default(),
            bob.records.store(),
            Mesh::MeshCore,
            &carried,
            Some(&chat),
            Arrival::default(),
            |_, _| false,
            now_ms(),
        )
        .expect("the packet opens with Alice's key");
        assert_eq!(
            (received.text.as_str(), received.chat_id.as_str()),
            (text, chat.as_str())
        );
        assert_eq!(received.sender, alice.account());
    })
    .await;
}

/// A new radio gives the chat a new record with a new key, which the contact takes on the next epoch; their radio drops
/// the old one, which the app put there, for the new one.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_radio_rewrites_the_record() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);
        alice.attach().await;
        bob.attach().await;
        has_record_of(&bob, &alice, &chat).await;
        let first = alice
            .records
            .own_record(&chat, Mesh::MeshCore)
            .unwrap()
            .record;

        let other = FakeRadio::start(Config {
            name: "Alice's other radio".to_owned(),
            ..Config::default()
        })
        .await
        .unwrap();
        let other_radio = Arc::new(
            MeshCoreRadio::connect_tcp("127.0.0.1", other.addr().port())
                .await
                .unwrap(),
        );
        alice.records.attach_radio(other_radio).await.unwrap();
        let second = alice
            .records
            .own_record(&chat, Mesh::MeshCore)
            .unwrap()
            .record;
        assert_eq!(second.rkn, first.rkn + 1);
        assert_ne!(second.rk, first.rk);
        assert_eq!(second.addr.key(), hex::encode(other.public_key()));
        has_record_of(&bob, &alice, &chat).await;
        until(
            "Bob's radio swaps Alice's old radio for the new one",
            &wake(&[&alice, &bob]),
            async || {
                (bob.held()
                    == vec![(
                        hex::encode(other.public_key()),
                        "Alice's other radio".to_owned(),
                    )])
                .then_some(())
            },
        )
        .await;
    })
    .await;
}

/// Bob's other app (MDK driven directly) adds Carol to the direct chat. Alice's app empties her component on that epoch,
/// and no key that was in the chat's state seals or opens anything again.
#[tokio::test(flavor = "multi_thread")]
async fn someone_added_to_the_direct_chat_empties_the_record_and_retires_the_keys() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let carol = Client::with_account(&relay).await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);
        alice.attach().await;
        bob.attach().await;
        has_record_of(&bob, &alice, &chat).await;
        has_record_of(&alice, &bob, &chat).await;

        bob.records.detach_radio();
        bob.follower.abort();
        bob.client
            .lease()
            .runtime
            .invite_members_with_initial_admins(
                bob.account(),
                &group,
                &[carol.account().to_owned()],
                &[],
                MemberResolutionPolicy::Partial,
            )
            .await
            .expect("Bob's other app adds Carol");

        // Alice's follower sees the epoch: her component is emptied, as MDK can't remove one.
        until(
            "Alice's component is emptied",
            &wake(&[&alice]),
            async || {
                let data = alice
                    .component(&group, alice.account(), bob.account())
                    .await?;
                data.is_empty().then_some(())
            },
        )
        .await;
        assert!(
            decode_component(&[]).is_empty(),
            "an empty component is no record"
        );
        let store = alice.records.store();
        assert!(store.take_counter(&chat, Mesh::MeshCore).unwrap().is_none());
        assert!(
            store
                .receiving_keys(&chat, Mesh::MeshCore, now_ms())
                .is_empty()
        );
        assert!(
            alice
                .records
                .contact_record(&chat, Mesh::MeshCore)
                .is_none()
        );
        // Bob's record is left where it was: only Alice's own component is hers to write.
        assert!(
            alice
                .component(&group, bob.account(), alice.account())
                .await
                .is_some_and(|data| !data.is_empty())
        );
    })
    .await;
}

/// "Share my radio address" off empties the record in the direct chat's state; on again writes one with a new key.
#[tokio::test(flavor = "multi_thread")]
async fn share_my_radio_address_off_and_on() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);
        alice.attach().await;
        bob.attach().await;
        has_record_of(&bob, &alice, &chat).await;
        let first = alice
            .records
            .own_record(&chat, Mesh::MeshCore)
            .unwrap()
            .record;

        alice.records.set_sharing(false).await.unwrap();
        until(
            "Bob reads that Alice's record is gone",
            &wake(&[&alice, &bob]),
            async || {
                bob.records
                    .contact_radios(alice.account())
                    .is_empty()
                    .then_some(())
            },
        )
        .await;
        assert_eq!(
            bob.component(&group, alice.account(), bob.account()).await,
            Some(Vec::new())
        );
        until(
            "Bob's radio lets go of Alice's",
            &wake(&[&bob]),
            async || bob.held().is_empty().then_some(()),
        )
        .await;

        alice.records.set_sharing(true).await.unwrap();
        has_record_of(&bob, &alice, &chat).await;
        let again = alice
            .records
            .own_record(&chat, Mesh::MeshCore)
            .unwrap()
            .record;
        assert_ne!(again.rk, first.rk);
        assert_eq!(again.rkn, first.rkn + 1);
    })
    .await;
}

/// The waits above (pc-testkit's two_clients): a wait for something that never comes ends at the safety net and names what it
/// waited for, also while the app announces other things all along. The clock is Tokio's, paused: no minute passes.
#[tokio::test(start_paused = true)]
#[should_panic(expected = "never came: the contact's radio record")]
async fn a_wait_for_what_never_comes_fails_and_names_it() {
    let (announce, _) = broadcast::channel(8);
    let wake = Wake::default().channel(announce.subscribe());
    tokio::spawn(async move {
        loop {
            let _ = announce.send(());
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    });
    let started = Instant::now();
    until("the contact's radio record", &wake, async || {
        assert!(started.elapsed() <= STAGE_DEADLINE + LOOK_AGAIN);
        None::<()>
    })
    .await;
}

/// What the app announces wakes a wait at once, before its next look.
#[tokio::test(start_paused = true)]
async fn a_wait_wakes_on_what_the_app_announces() {
    let (announce, _) = broadcast::channel(8);
    let wake = Wake::default().channel(announce.subscribe());
    let stored = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let store = Arc::clone(&stored);
    let started = Instant::now();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        store.store(true, std::sync::atomic::Ordering::SeqCst);
        let _ = announce.send(());
    });
    until("a record stored", &wake, async || {
        stored
            .load(std::sync::atomic::Ordering::SeqCst)
            .then_some(())
    })
    .await;
    assert!(
        started.elapsed() < Duration::from_millis(100),
        "woken by the announcement, not by the look every {LOOK_AGAIN:?}"
    );
}
