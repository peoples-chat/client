// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_chat.rs, core/tests/radio_reach.rs and
// core/tests/radio_confirmation.rs. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! Reach, the route of a send and its confirmation (#1029, docs/radio.md), over MDK and a relay on this machine: two
//! clients ([two-client-tests.md](../../../../docs/two-client-tests.md)), each with its radio path following MDK's events and
//! relay liveness as the app does, and a fake MeshCore companion radio over TCP. No hardware.

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use cgka_traits::GroupId;
use marmot_app::{
    AppMessageQuery, ConversationOpenQuery, ConversationOpenTarget, DirectConversationOptions,
    LocalSendStatus, RelayLivenessStatus, RuntimeRelayLivenessSubscription,
};
use pc_domain::chats::list::{
    ChatListDiff, ChatListViewQuery, ChatListWindowUpdate, PresentedChatRow,
};
use pc_domain::conversation::{ConversationDiff, ConversationWindowUpdate};
use pc_domain::radio::{
    ChatReach, KnownMessage, MdkChatState, Mesh, MeshCoreRadio, Radio, RadioIssue, RadioPath,
    RadioRecords, RadioStore, Reach, SendPath, TransmissionReason, follow, follow_relays,
    overlay::RadioOverlay,
};
use pc_testkit::two_clients::{Client, TestRelay, Wake, scenario, until};
use peoples_chat_fake_radio::{Config, FakeRadio, put_in_range};
use tokio::task::JoinHandle;
use tokio::time::Instant;

/// A client with its radio path, following MDK's events and relay liveness as the app does, and a fake radio.
struct Side {
    client: Client,
    path: Arc<RadioPath>,
    /// Its radio messages, as the timeline and the chat list lay them over MDK's rows (#1030).
    overlay: RadioOverlay,
    fake: FakeRadio,
    radio: Arc<MeshCoreRadio>,
    followers: Vec<JoinHandle<()>>,
    /// How often the path told that a relay came back, and the app's recovery ran for it.
    relays_back: Arc<AtomicUsize>,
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
        let known: KnownMessage = Arc::new(move |chat, id| {
            let query = AppMessageQuery {
                group_id_hex: Some(chat.to_owned()),
                kinds: Some(vec![9]),
                limit: None,
            };
            runtime
                .messages_with_query(&known_account, query)
                .is_ok_and(|messages| messages.iter().any(|m| m.message_id_hex == id))
        });
        let path = RadioPath::new(Arc::clone(&records), Arc::clone(&known));
        let overlay = RadioOverlay::over(Arc::clone(path.store()), known);
        let liveness = Arc::new(
            lease
                .runtime
                .subscribe_relay_liveness(&account)
                .await
                .expect("follow the relays"),
        );
        // As the app's connectivity recovery does when the path tells that a relay came back (src/radio/scope.rs, #1042):
        // MDK is told, as on the network's return, then the account catches up.
        let relays_back = Arc::new(AtomicUsize::new(0));
        let (runtime, count) = (lease.runtime.clone(), Arc::clone(&relays_back));
        path.on_relays_back(Arc::new(move || {
            count.fetch_add(1, Ordering::SeqCst);
            let runtime = runtime.clone();
            // The two run side by side, as in the app; a failure only leaves it to MDK, as there (it ends a test too).
            tokio::spawn(async move {
                let woken = runtime.notify_connectivity_restored();
                let _ = tokio::join!(woken, runtime.catch_up_accounts());
            });
        }));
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
            overlay,
            fake,
            radio,
            followers,
            relays_back,
        }
    }

    fn account(&self) -> &str {
        self.client.account()
    }

    async fn reach(&self, chat: &str) -> ChatReach {
        self.path.chat_reach(chat).await
    }

    /// The chat's conversation window and the chat list as the app sends them: MDK's, with the radio's messages laid
    /// over them, each as the difference to what `seen` sent before. Also MDK's own unread counts of the two.
    async fn shown(&self, group: &GroupId, seen: &mut Seen) -> Shown {
        let lease = self.client.lease();
        let window = lease
            .runtime
            .open_conversation_window(
                self.account(),
                group,
                ConversationOpenQuery {
                    target: ConversationOpenTarget::Latest,
                    limit: 50,
                },
            )
            .await
            .expect("a window");
        let query: ChatListViewQuery =
            serde_json::from_value(serde_json::json!({ "view": "chats", "filter": [] })).unwrap();
        let list = lease
            .runtime
            .open_chat_list_window(
                self.account(),
                marmot_app::ChatListViewQuery::try_from(query).unwrap(),
                None,
            )
            .await
            .expect("a chat list");
        let chat = chat_id(group);
        let mdk_window = ConversationDiff::default().update(window.snapshot.clone());
        let mdk_list = ChatListDiff::default().update(list.snapshot.clone());
        let mdk_list_unread = row_of(&mdk_list, &chat).map_or(0, |row| row.row.unread_count);
        Shown {
            window: seen.window.update_with(
                window.snapshot.clone(),
                &self.overlay.chat(&chat),
                &Default::default(),
                &Default::default(),
                &Default::default(),
            ),
            list: seen.list.update_with(
                list.snapshot.clone(),
                &self.overlay.chats(),
                &|_, _| false,
                &Default::default(),
            ),
            mdk_window_unread: mdk_window.read_state.unread_count,
            mdk_list_unread,
        }
    }
}

#[derive(Default)]
struct Seen {
    window: ConversationDiff,
    list: ChatListDiff,
}

struct Shown {
    window: ConversationWindowUpdate,
    list: ChatListWindowUpdate,
    mdk_window_unread: u32,
    mdk_list_unread: u32,
}

fn row_of<'a>(list: &'a ChatListWindowUpdate, chat: &str) -> Option<&'a PresentedChatRow> {
    list.upserts.iter().find(|row| row.row.group_id_hex == chat)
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

/// What wakes a wait on `sides`: their MDK events, their radio paths' updates (a chat's reach, a radio message sent,
/// confirmed or received) and their radios' events. Only the app's own followers move things on.
fn wake(sides: &[&Side]) -> Wake {
    sides.iter().fold(Wake::default(), |wake, side| {
        wake.app(&side.client)
            .channel(side.path.updates())
            .channel(side.radio.events())
    })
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
    until(
        "the contact's radio record",
        &wake(&[to, from]),
        async || {
            let own = from.path.records().own_record(chat, Mesh::MeshCore)?;
            (own.published && to.path.records().contact_record(chat, Mesh::MeshCore)? == own.record)
                .then_some(())
        },
    )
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
        let both = wake(&[&alice, &bob]);
        put_in_range(&alice.fake, &bob.fake);
        alice.path.attach_radio(alice.radio.clone()).await.unwrap();
        bob.path.attach_radio(bob.radio.clone()).await.unwrap();
        has_record_of(&bob, &alice, &chat).await;
        has_record_of(&alice, &bob, &chat).await;

        // 1. The relay is up: the internet.
        until("the internet", &both, async || {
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
        until("reachable by radio", &both, async || {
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
        let received = until("Bob's app keeps it", &both, async || {
            bob.path
                .store()
                .message(&id)
                .filter(|message| !message.outgoing)
        })
        .await;
        assert_eq!(received.text.as_deref(), Some(text));
        assert_eq!(received.sender, alice.account());

        // Bob's timeline and chat list show it before MDK has it (#1030): a row of its own by Alice's time, marked as
        // by radio, the chat's preview, and one more unread.
        let mut seen = Seen::default();
        let shown = bob.shown(&group, &mut seen).await;
        let window = &shown.window;
        assert_eq!(window.order.iter().filter(|known| **known == id).count(), 1);
        assert_eq!(window.order.last(), Some(&id), "the newest");
        let row = window
            .upserts
            .iter()
            .find(|message| message.timeline.message_id_hex == id)
            .expect("the radio row");
        assert_eq!(row.timeline.plaintext, text);
        assert_eq!(row.timeline.direction, "received");
        assert_eq!(row.timeline.sender, alice.account());
        assert_eq!(row.timeline.kind, 9);
        assert!(row.timeline.source_message_id_hex.is_none());
        assert_eq!(row.timeline.timeline_at * 1000, received.sent_at);
        let mark = row.radio.as_ref().expect("marked as by radio");
        assert!(!mark.outgoing && mark.confirmation.is_none());
        assert_eq!(window.read_state.unread_count, shown.mdk_window_unread + 1);
        let listed = row_of(&shown.list, &chat).expect("the chat's row");
        let preview = listed.row.last_message.as_ref().expect("a preview");
        assert_eq!(preview.message_id_hex, id);
        assert_eq!(preview.plaintext, text);
        assert!(preview.radio.is_some());
        assert_eq!(listed.row.unread_count, shown.mdk_list_unread + 1);
        assert!(listed.row.has_unread);
        // Alice's own text is MDK's row, with the radio's fields.
        let mine = alice.shown(&group, &mut Seen::default()).await;
        let sent = mine
            .window
            .upserts
            .iter()
            .find(|message| message.timeline.message_id_hex == id)
            .expect("Alice's row");
        assert_eq!(sent.timeline.direction, "sent");
        assert!(sent.radio.as_ref().is_some_and(|mark| mark.outgoing));
        until("Bob's radio confirms it", &both, async || {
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
            until("MDK has tried to publish offline", &both, async || {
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
        // Each side's reach turns to the internet once MDK's liveness sees the relay again, and the path tells the app,
        // whose recovery tells MDK then (#1042): an edge before MDK has its connection back would be spent on the dead
        // one, and the retained text would wait for a backed-off retry.
        relay.set_offline(false);
        for side in [&alice, &bob] {
            until("the internet again", &both, async || {
                (side.reach(&chat).await.reach == Reach::Internet).then_some(())
            })
            .await;
        }
        let copy = bob.client.receive(&alice.client, &group, text).await;
        assert_eq!(copy, id);

        // MDK's row replaces the radio row under the same id, and keeps the radio's mark; the store keeps no text.
        let shown = bob.shown(&group, &mut seen).await;
        let window = &shown.window;
        assert_eq!(window.order.iter().filter(|known| **known == id).count(), 1);
        assert!(!window.removed.contains(&id));
        let row = window
            .upserts
            .iter()
            .find(|message| message.timeline.message_id_hex == id)
            .expect("MDK's row, sent again");
        assert!(
            row.timeline.source_message_id_hex.is_some(),
            "the relay copy"
        );
        assert!(row.radio.as_ref().is_some_and(|mark| !mark.outgoing));
        assert_eq!(window.read_state.unread_count, shown.mdk_window_unread);
        assert!(bob.path.store().message(&id).unwrap().text.is_none());
        let listed = row_of(&shown.list, &chat).expect("the chat's row, changed");
        assert_eq!(listed.row.unread_count, shown.mdk_list_unread);
        let preview = listed.row.last_message.as_ref().expect("a preview");
        if preview.message_id_hex == id {
            assert!(preview.radio.is_some(), "the preview keeps the mark");
        }
    })
    .await;
}

/// How soon after a relay outage ends, with the network up all along, the relay copies of the radio texts and the texts
/// that waited arrive (#1042). MDK tries an unconnected relay again every 5 seconds (transport-nostr-adapter's
/// `SDK_RELAY_RETRY_INTERVAL`), its liveness then says it is connected, the path tells the app, and the recovery wakes
/// what waited and catches up. Here they come about 5 s after the relay.
const RELAY_BACK_BOUND: Duration = Duration::from_secs(15);

/// A relay outage while the network stays up: nobody tells MDK that the network came back, as the system sees no change.
/// The app notices the relay's return in MDK's relay liveness and runs its recovery once on each side: within
/// [`RELAY_BACK_BOUND`] the relay copies of the texts that went by radio, both ways, a text that waited (a mention), and
/// one the relay went quiet on arrive.
#[tokio::test(flavor = "multi_thread")]
async fn a_relay_back_while_the_network_stayed_up_sends_what_waited_within_seconds() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Side::new(&relay, "Alice's radio").await;
        let bob = Side::new(&relay, "Bob's radio").await;
        let group = direct_chat(&alice, &bob).await;
        let chat = chat_id(&group);
        let both = wake(&[&alice, &bob]);
        put_in_range(&alice.fake, &bob.fake);
        alice.path.attach_radio(alice.radio.clone()).await.unwrap();
        bob.path.attach_radio(bob.radio.clone()).await.unwrap();
        has_record_of(&bob, &alice, &chat).await;
        has_record_of(&alice, &bob, &chat).await;
        // A chat in use: a text each way by the relay first.
        alice.client.send(&group, "Online from Alice").await;
        bob.client
            .receive(&alice.client, &group, "Online from Alice")
            .await;
        bob.client.send(&group, "Online from Bob").await;
        alice
            .client
            .receive(&bob.client, &group, "Online from Bob")
            .await;
        let send = async |from: &Side, text: &str, token: &str| {
            let before = now_seconds();
            let accepted = from
                .client
                .lease()
                .runtime
                .submit_text(from.account(), &group, text.to_owned(), token.to_owned())
                .await
                .expect("MDK takes the text offline");
            let went = from
                .path
                .after_submit(
                    &chat,
                    &accepted.message_id_hex,
                    text,
                    before..=now_seconds(),
                )
                .await;
            (accepted.message_id_hex, went)
        };
        let tried = async |side: &Side, token: &str| {
            until("MDK has tried to publish it", &both, async || {
                matches!(
                    side.client
                        .lease()
                        .runtime
                        .local_send_status(side.account(), &group, token)
                        .expect("read a send's status"),
                    Some(LocalSendStatus::Completed(_))
                )
                .then_some(())
            })
            .await;
        };

        // The outage begins as real ones often do: the relay goes quiet without closing. A text sent now still goes by
        // the relay, which never answers: MDK doesn't know whether it got it, and tries again only after 30 s, then 60 s
        // and longer (marmot-session's `FROZEN_FANOUT_AMBIGUOUS_RETRY_BASE_MS`), unless told that the network is back.
        relay.set_stalled(true);
        let (unanswered, went) = send(&alice, "Into the silence", "a-0").await;
        assert_eq!(went, SendPath::Internet);
        tried(&alice, "a-0").await;
        // Then its connections drop.
        relay.set_offline(true);
        for side in [&alice, &bob] {
            until("reachable by radio", &both, async || {
                (side.reach(&chat).await.reach == Reach::Radio).then_some(())
            })
            .await;
        }
        // A text each way by radio, and a mention that waits.
        let (from_alice, went) = send(&alice, "Radio from Alice", "a-1").await;
        assert_eq!(went, SendPath::Radio);
        let (from_bob, went) = send(&bob, "Radio from Bob", "b-1").await;
        assert_eq!(went, SendPath::Radio);
        let npub = marmot_app::npub_for_account_id(bob.account()).unwrap();
        let (mention, went) = send(&alice, &format!("Later, nostr:{npub}"), "a-2").await;
        assert_eq!(went, SendPath::Waits);
        until("both radio texts received", &both, async || {
            (bob.path.store().message(&from_alice).is_some()
                && alice.path.store().message(&from_bob).is_some())
            .then_some(())
        })
        .await;
        // MDK has tried each once offline.
        for (side, token) in [(&alice, "a-1"), (&bob, "b-1"), (&alice, "a-2")] {
            tried(side, token).await;
        }
        assert_eq!(alice.relays_back.load(Ordering::SeqCst), 0);
        assert_eq!(bob.relays_back.load(Ordering::SeqCst), 0);

        // The relay comes back; the test tells MDK nothing.
        relay.set_offline(false);
        let back = Instant::now();
        let has = |side: &Side, id: &str| {
            side.client
                .messages(&group)
                .iter()
                .any(|message| message.message_id_hex == id)
        };
        let expected = [
            (&bob, &from_alice, "Alice's radio text"),
            (&alice, &from_bob, "Bob's radio text"),
            (&bob, &mention, "the mention that waited"),
            (&bob, &unanswered, "the text the quiet relay never answered"),
        ];
        // Each arrival is seen on the MDK event that brings it, and counted from then: never earlier than it came.
        let mut came = [None; 4];
        let came = until("the copies and the texts that waited", &both, async || {
            for (index, (side, id, _)) in expected.iter().enumerate() {
                if came[index].is_none() && has(side, id) {
                    came[index] = Some(back.elapsed());
                }
            }
            let missing: Vec<_> = expected
                .iter()
                .zip(&came)
                .filter(|(_, came)| came.is_none())
                .map(|((_, _, what), _)| *what)
                .collect();
            if missing.is_empty() {
                return Some(came.map(Option::unwrap_or_default));
            }
            assert!(
                back.elapsed() < RELAY_BACK_BOUND,
                "not within {RELAY_BACK_BOUND:?} of the relay's return: {missing:?}"
            );
            None
        })
        .await;
        for ((_, _, what), came) in expected.iter().zip(came) {
            eprintln!(
                "{what} arrived {:.1} s after the relay came back",
                came.as_secs_f32()
            );
            assert!(
                came < RELAY_BACK_BOUND,
                "{what}: not within {RELAY_BACK_BOUND:?} of the relay's return"
            );
        }
        // The app's own recovery ran on both sides, once each.
        assert_eq!(alice.relays_back.load(Ordering::SeqCst), 1);
        assert_eq!(bob.relays_back.load(Ordering::SeqCst), 1);
        // The relay copy takes the radio row's place once the window is drawn (#1030).
        bob.shown(&group, &mut Seen::default()).await;
        assert!(
            bob.path
                .store()
                .message(&from_alice)
                .unwrap()
                .text
                .is_none()
        );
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
        let both = wake(&[&alice, &bob]);
        relay.set_offline(true);
        until("unreachable", &both, async || {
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
