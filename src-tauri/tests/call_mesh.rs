// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (docs/calls.md, "Groups", #1013): Pika carries group calls over MoQ relays, and White Noise has no calls.
//! Group calls as a mesh between three and four installations of the back end, over a relay on this machine (no public
//! relays): every member connects with every other, set up as a call of two through offer and answer in the group's
//! chat; one who joins late, one who leaves, and one removed from the group mid-call. The engine is the fake of
//! `calls::fake_media`; `call_media_webrtc.rs` places a call of three on Google's libwebrtc. See
//! docs/two-client-tests.md.

use std::sync::Arc;

use cgka_traits::GroupId;
use pc_testkit::two_clients::{Client, TestRelay, scenario, wait_until};
use peoples_chat_lib::calls::{
    Call, CallService, CallState, MediaEngine, MediaState, fake_media::FakeMedia,
};

const CALL_KIND: u64 = 10;

fn calls_on(client: &Client, engine: Arc<dyn MediaEngine>) -> CallService {
    CallService::start_with_media(
        client.owner().clone(),
        client.account(),
        client.account(),
        engine,
    )
}

fn hex(group: &GroupId) -> String {
    hex::encode(group.as_slice())
}

/// The first client's group with all the others, who have accepted.
async fn group_of(clients: &[&Client]) -> GroupId {
    let (creator, members) = clients.split_first().expect("a creator");
    let group = creator.create_group("Mesh", members).await;
    for member in members {
        member.accept_invite(&group).await;
    }
    group
}

fn the_call(service: &CallService, call_id: &str) -> Option<Call> {
    service
        .calls()
        .calls
        .into_iter()
        .find(|call| call.call_id == call_id)
}

/// The accounts `service` is connected with in the call, once its connections with exactly `with` are all up.
async fn connected_with(service: &CallService, call_id: &str, with: &[&Client]) {
    let mut expected: Vec<String> = with
        .iter()
        .map(|client| client.account().to_ascii_lowercase())
        .collect();
    expected.sort();
    wait_until("every connection is up and checked", || {
        the_call(service, call_id).is_some_and(|call| {
            let mut up: Vec<String> = call
                .participants
                .iter()
                .filter(|p| p.media == MediaState::Connected)
                .map(|p| p.account_id_hex.clone())
                .collect();
            up.sort();
            call.state == CallState::Connecting
                && call.participants.len() == with.len()
                && up == expected
        })
    })
    .await;
}

async fn rings(service: &CallService, call_id: &str) {
    wait_until("the call rings", || {
        the_call(service, call_id).is_some_and(|call| call.state == CallState::Ringing)
    })
    .await;
}

/// Each of `service`'s connections in the call carries the other's audio.
async fn hears(service: &CallService, call_id: &str, from: &[&Client]) {
    for client in from {
        let heard = service
            .media_stats_from(call_id, client.account())
            .await
            .expect("a connection with them");
        assert!(
            heard.audio_frames_received > 0 && heard.audio_level_dbfs > -30.0,
            "{} is heard",
            client.account()
        );
    }
}

/// The call signals stored at `client` in the chat, by type.
fn signal_types(client: &Client, group: &GroupId) -> Vec<&'static str> {
    let query = marmot_app::AppMessageQuery {
        group_id_hex: Some(hex(group)),
        kinds: Some(vec![CALL_KIND]),
        limit: None,
    };
    client
        .lease()
        .runtime
        .messages_with_query(client.account(), query)
        .expect("read the messages")
        .iter()
        .filter_map(|message| peoples_chat_lib::calls::signal::Signal::parse(&message.plaintext))
        .map(|signal| signal.body.message_type())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn three_people_connect_each_to_each_and_one_leaves() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let group = group_of(&[&alice, &bob, &carol]).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls, carol_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
            calls_on(&carol, network.engine()),
        );

        let call = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("start a group call");
        assert!(call.group);
        rings(&bob_calls, &call.call_id).await;
        rings(&carol_calls, &call.call_id).await;
        bob_calls
            .accept_call(&call.call_id)
            .await
            .expect("Bob takes it");
        // Carol takes it once she knows Bob is in, as one who answers a moment later does.
        wait_until("Carol hears that Bob joined", || {
            the_call(&carol_calls, &call.call_id).is_some_and(|c| c.participants.len() == 2)
        })
        .await;
        carol_calls
            .accept_call(&call.call_id)
            .await
            .expect("Carol takes it");

        connected_with(&alice_calls, &call.call_id, &[&bob, &carol]).await;
        connected_with(&bob_calls, &call.call_id, &[&alice, &carol]).await;
        connected_with(&carol_calls, &call.call_id, &[&alice, &bob]).await;
        // A connection per pair, seen from both ends: six peer connections for three people.
        assert_eq!(network.sessions_of(&call.call_id).len(), 6);
        hears(&alice_calls, &call.call_id, &[&bob, &carol]).await;
        hears(&carol_calls, &call.call_id, &[&alice, &bob]).await;
        // One offer and one answer per pair, with all candidates in them: three of each.
        wait_until("every offer and answer is stored", || {
            let types = signal_types(&bob, &group);
            types.iter().filter(|t| **t == "call.answer").count() == 3
        })
        .await;
        let types = signal_types(&bob, &group);
        assert_eq!(types.iter().filter(|t| **t == "call.offer").count(), 3);
        assert_eq!(types.iter().filter(|t| **t == "call.candidates").count(), 0);

        // Carol mutes: Alice and Bob hear silence from her, and each other still.
        carol_calls.set_muted(&call.call_id, true).expect("mute");
        let from_carol = alice_calls
            .media_stats_from(&call.call_id, carol.account())
            .await
            .expect("Carol's connection");
        assert_eq!(from_carol.audio_level_dbfs, f64::NEG_INFINITY);
        hears(&alice_calls, &call.call_id, &[&bob]).await;

        // Alice, who rang, leaves: Bob and Carol go on, and Alice could join again.
        alice_calls
            .end_call(&call.call_id)
            .await
            .expect("Alice leaves");
        assert!(matches!(
            the_call(&alice_calls, &call.call_id).unwrap().state,
            CallState::Joinable { .. }
        ));
        connected_with(&bob_calls, &call.call_id, &[&carol]).await;
        connected_with(&carol_calls, &call.call_id, &[&bob]).await;
        wait_until("Alice's connections are closed", || {
            network
                .sessions_of(&call.call_id)
                .iter()
                .filter(|s| s.is_closed())
                .count()
                == 4
        })
        .await;

        // Bob leaves too: Carol is alone, and the call is over for everyone.
        bob_calls.end_call(&call.call_id).await.expect("Bob leaves");
        for service in [&alice_calls, &bob_calls, &carol_calls] {
            wait_until("the call is over", || {
                the_call(service, &call.call_id)
                    .is_some_and(|c| matches!(c.state, CallState::Ended { .. }))
            })
            .await;
        }
        wait_until("every connection is closed", || {
            network
                .sessions_of(&call.call_id)
                .iter()
                .all(|s| s.is_closed())
        })
        .await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_fifth_person_cannot_join_a_call_of_four() {
    scenario(async {
        let relay = TestRelay::start().await;
        let people = [
            Client::with_account(&relay).await,
            Client::with_account(&relay).await,
            Client::with_account(&relay).await,
            Client::with_account(&relay).await,
            Client::with_account(&relay).await,
        ];
        let group = group_of(&people.iter().collect::<Vec<_>>()).await;
        let network = FakeMedia::network();
        let services: Vec<CallService> = people
            .iter()
            .map(|client| calls_on(client, network.engine()))
            .collect();
        let call = services[0]
            .start_call(&hex(&group), false)
            .await
            .expect("start the group call");
        for service in &services[1..] {
            rings(service, &call.call_id).await;
        }
        for (index, service) in services[1..4].iter().enumerate() {
            service.accept_call(&call.call_id).await.expect("join");
            // The next one takes it once they know this one is in, as people do a moment apart.
            let joined = index + 1;
            wait_until("the others hear who joined", || {
                services[joined + 1..].iter().all(|later| {
                    the_call(later, &call.call_id)
                        .is_some_and(|c| c.participants.len() == joined + 1)
                })
            })
            .await;
        }
        let fifth = &services[4];
        assert_eq!(
            the_call(fifth, &call.call_id).unwrap().participants.len(),
            4,
            "the fifth sees four in the call"
        );
        let refused = fifth.accept_call(&call.call_id).await;
        assert!(
            matches!(
                refused,
                Err(peoples_chat_lib::subscriptions::OpenError::Command(
                    peoples_chat_lib::error::CommandError::Call {
                        problem: peoples_chat_lib::calls::CallProblem::Full
                    }
                ))
            ),
            "refused as full: {refused:?}"
        );
        assert_eq!(
            the_call(fifth, &call.call_id).unwrap().state,
            CallState::Ringing
        );
        let four: Vec<&Client> = people[..4].iter().collect();
        for (index, service) in services[..4].iter().enumerate() {
            let others: Vec<&Client> = four
                .iter()
                .enumerate()
                .filter(|(other, _)| *other != index)
                .map(|(_, client)| *client)
                .collect();
            connected_with(service, &call.call_id, &others).await;
        }
        assert_eq!(network.sessions_of(&call.call_id).len(), 12);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn four_people_with_one_who_joins_late_and_one_removed_from_the_group() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let dave = Client::with_account(&relay).await;
        let group = group_of(&[&alice, &bob, &carol, &dave]).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls, carol_calls, dave_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
            calls_on(&carol, network.engine()),
            calls_on(&dave, network.engine()),
        );

        let call = bob_calls
            .start_call(&hex(&group), true)
            .await
            .expect("Bob starts a group video call");
        for service in [&alice_calls, &carol_calls, &dave_calls] {
            rings(service, &call.call_id).await;
        }
        // Dave declines: the call goes on without him, and he can join it later.
        dave_calls
            .decline_call(&call.call_id)
            .await
            .expect("Dave declines");
        assert!(matches!(
            the_call(&dave_calls, &call.call_id).unwrap().state,
            CallState::Joinable { .. }
        ));
        alice_calls
            .accept_call(&call.call_id)
            .await
            .expect("Alice joins");
        wait_until("Carol hears that Alice joined", || {
            the_call(&carol_calls, &call.call_id).is_some_and(|c| c.participants.len() == 2)
        })
        .await;
        carol_calls
            .accept_call(&call.call_id)
            .await
            .expect("Carol joins");
        connected_with(&bob_calls, &call.call_id, &[&alice, &carol]).await;
        connected_with(&carol_calls, &call.call_id, &[&alice, &bob]).await;

        // Dave joins late, once the three are in: each of them offers to him.
        wait_until("Dave sees the three in the call", || {
            the_call(&dave_calls, &call.call_id).is_some_and(|c| c.participants.len() == 3)
        })
        .await;
        dave_calls
            .accept_call(&call.call_id)
            .await
            .expect("Dave joins late");
        connected_with(&alice_calls, &call.call_id, &[&bob, &carol, &dave]).await;
        connected_with(&bob_calls, &call.call_id, &[&alice, &carol, &dave]).await;
        connected_with(&carol_calls, &call.call_id, &[&alice, &bob, &dave]).await;
        connected_with(&dave_calls, &call.call_id, &[&alice, &bob, &carol]).await;
        assert_eq!(
            network.sessions_of(&call.call_id).len(),
            12,
            "six pairs, both ends"
        );
        hears(&dave_calls, &call.call_id, &[&alice, &bob, &carol]).await;

        // Alice, the group's admin, removes Carol from the group mid-call: the others drop her, and her call ends.
        alice
            .lease()
            .runtime
            .remove_members(alice.account(), &group, &[carol.account().to_owned()])
            .await
            .expect("remove Carol");
        connected_with(&alice_calls, &call.call_id, &[&bob, &dave]).await;
        connected_with(&bob_calls, &call.call_id, &[&alice, &dave]).await;
        connected_with(&dave_calls, &call.call_id, &[&alice, &bob]).await;
        wait_until("Carol's call ends", || {
            the_call(&carol_calls, &call.call_id).is_some_and(|c| {
                c.state
                    == CallState::Ended {
                        reason: "removed".into(),
                    }
            })
        })
        .await;
        wait_until("Carol's connections are closed", || {
            network
                .sessions_of(&call.call_id)
                .iter()
                .filter(|s| s.is_closed())
                .count()
                == 6
        })
        .await;
    })
    .await;
}

/// "Add people" (#1067): Carol declined and rings again; Dave, added to the group mid-call, cannot read the first invite,
/// rings on the ring again, joins, and connects with everyone in the call.
#[tokio::test(flavor = "multi_thread")]
async fn ring_again_rings_one_who_declined_and_a_member_added_mid_call() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let dave = Client::with_account(&relay).await;
        let group = group_of(&[&alice, &bob, &carol]).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls, carol_calls, dave_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
            calls_on(&carol, network.engine()),
            calls_on(&dave, network.engine()),
        );

        let call = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("Alice starts a group call");
        rings(&bob_calls, &call.call_id).await;
        rings(&carol_calls, &call.call_id).await;
        carol_calls
            .decline_call(&call.call_id)
            .await
            .expect("Carol declines");
        bob_calls
            .accept_call(&call.call_id)
            .await
            .expect("Bob joins");
        connected_with(&alice_calls, &call.call_id, &[&bob]).await;

        // Alice, the admin, adds Dave to the group (#924).
        alice
            .lease()
            .runtime
            .invite_members_with_initial_admins(
                alice.account(),
                &group,
                &[dave.account().to_owned()],
                &[],
                marmot_app::MemberResolutionPolicy::Partial,
            )
            .await
            .expect("Alice adds Dave");
        dave.accept_invite(&group).await;
        assert!(
            the_call(&dave_calls, &call.call_id).is_none(),
            "Dave cannot read the first invite"
        );

        // Bob rings again: Carol and Dave ring, under the same call.
        bob_calls
            .ring_again(&call.call_id)
            .await
            .expect("Bob rings again");
        rings(&carol_calls, &call.call_id).await;
        rings(&dave_calls, &call.call_id).await;
        let at_dave = the_call(&dave_calls, &call.call_id).unwrap();
        assert!(at_dave.group);
        assert_eq!(
            at_dave.participants.len(),
            2,
            "Dave knows Alice and Bob are in it"
        );

        dave_calls
            .accept_call(&call.call_id)
            .await
            .expect("Dave joins");
        connected_with(&dave_calls, &call.call_id, &[&alice, &bob]).await;
        connected_with(&alice_calls, &call.call_id, &[&bob, &dave]).await;
        connected_with(&bob_calls, &call.call_id, &[&alice, &dave]).await;
        hears(&dave_calls, &call.call_id, &[&alice, &bob]).await;
        // Carol, rung again, takes it now: the fourth in the call.
        carol_calls
            .accept_call(&call.call_id)
            .await
            .expect("Carol joins after all");
        connected_with(&carol_calls, &call.call_id, &[&alice, &bob, &dave]).await;
    })
    .await;
}
