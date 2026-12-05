// SPDX-License-Identifier: AGPL-3.0-only
// This app's own (docs/calls.md, "Media"): Pika carries call media over MoQ, and White Noise has no calls.
//! A two-person voice call between two installations of the back end over a relay on this machine: the call is placed,
//! taken, and its media set up by itself through offer and answer in the chat, with the certificate on the connection
//! checked. The engine here is the fake of `calls::fake_media`; `call_media_webrtc.rs` places the same call on Google's
//! libwebrtc (`npm run test:calls-media`). See docs/two-client-tests.md.

mod support;

use std::sync::Arc;

use cgka_traits::GroupId;
use marmot_app::AppMessageQuery;
use peoples_chat_lib::{
    calls::{
        Call, CallProblem, CallService, CallState, MediaEngine, MediaState, fake_media::FakeMedia,
        signal::Signal,
    },
    error::CommandError,
    subscriptions::OpenError,
};
use support::{Client, TestRelay, group_of_two, scenario, wait_until};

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

fn the_call(service: &CallService, call_id: &str) -> Call {
    service
        .calls()
        .calls
        .into_iter()
        .find(|call| call.call_id == call_id)
        .expect("the call")
}

async fn media_is(service: &CallService, call_id: &str, media: MediaState) {
    wait_until("the media reaches the state", || {
        the_call(service, call_id).media == media
    })
    .await;
}

/// Alice calls Bob, and Bob takes the call once it rings. Answers the call's id.
async fn place(alice: &CallService, bob: &CallService, group: &GroupId) -> String {
    let call = alice
        .start_call(&hex(group), false)
        .await
        .expect("start the call");
    wait_until("the call rings", || {
        bob.calls()
            .calls
            .iter()
            .any(|c| c.call_id == call.call_id && c.state == CallState::Ringing)
    })
    .await;
    bob.accept_call(&call.call_id).await.expect("take the call");
    call.call_id
}

/// The types of the call signals stored at `client`.
fn signal_types(client: &Client, group: &GroupId) -> Vec<&'static str> {
    let query = AppMessageQuery {
        group_id_hex: Some(hex(group)),
        kinds: Some(vec![10]),
        limit: None,
    };
    client
        .lease()
        .runtime
        .messages_with_query(client.account(), query)
        .expect("read the messages")
        .iter()
        .filter_map(|message| Signal::parse(&message.plaintext))
        .map(|signal| signal.body.message_type())
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_voice_call_connects_by_itself_mutes_and_hangs_up() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
        );

        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&alice_calls, &call_id, MediaState::Connected).await;
        media_is(&bob_calls, &call_id, MediaState::Connected).await;
        // One description each way set it up; nobody sent late candidates.
        wait_until("offer and answer are stored", || {
            signal_types(&bob, &group).len() == 4
        })
        .await;
        // MDK keeps them by second, so in no set order.
        let mut types = signal_types(&bob, &group);
        types.sort_unstable();
        assert_eq!(
            types,
            ["call.accept", "call.answer", "call.invite", "call.offer"]
        );

        let heard = bob_calls.media_stats(&call_id).await.expect("Bob's media");
        assert!(heard.audio_frames_received > 0 && heard.audio_level_dbfs > -30.0);
        alice_calls.set_muted(&call_id, true).expect("mute");
        let muted = bob_calls.media_stats(&call_id).await.expect("Bob's media");
        assert_eq!(
            muted.audio_level_dbfs,
            f64::NEG_INFINITY,
            "Bob hears silence"
        );
        alice_calls.set_muted(&call_id, false).expect("unmute");
        let back = bob_calls.media_stats(&call_id).await.expect("Bob's media");
        assert!(back.audio_level_dbfs > -30.0, "Bob hears Alice again");

        bob_calls.end_call(&call_id).await.expect("hang up");
        wait_until("Alice hears the end", || {
            matches!(
                the_call(&alice_calls, &call_id).state,
                CallState::Ended { .. }
            )
        })
        .await;
        wait_until("both connections are closed", || {
            network
                .sessions_of(&call_id)
                .iter()
                .all(|session| session.is_closed())
        })
        .await;
        assert_eq!(network.sessions_of(&call_id).len(), 2);
        assert!(alice_calls.media_stats(&call_id).await.is_none());
        assert!(matches!(
            alice_calls.set_muted(&call_id, true),
            Err(OpenError::Command(CommandError::Call {
                problem: CallProblem::NotFound
            }))
        ));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_muted_while_it_rings_starts_muted() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.engine()),
        );
        let call = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("start the call");
        alice_calls.set_muted(&call.call_id, true).expect("mute");
        wait_until("the call rings", || {
            bob_calls
                .calls()
                .calls
                .iter()
                .any(|c| c.state == CallState::Ringing)
        })
        .await;
        bob_calls.accept_call(&call.call_id).await.expect("take it");
        media_is(&bob_calls, &call.call_id, MediaState::Connected).await;
        let heard = bob_calls.media_stats(&call.call_id).await.expect("media");
        assert_eq!(heard.audio_level_dbfs, f64::NEG_INFINITY);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_certificate_other_than_the_signed_one_fails_the_call() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        // Alice's offer announces a certificate her connection does not have.
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.forging_engine()),
            calls_on(&bob, network.engine()),
        );
        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&bob_calls, &call_id, MediaState::Failed).await;
        assert_eq!(the_call(&bob_calls, &call_id).state, CallState::Connecting);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_without_a_microphone_or_with_a_lost_connection_fails() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let network = FakeMedia::network();
        let (alice_calls, bob_calls) = (
            calls_on(&alice, network.engine()),
            calls_on(&bob, network.broken_engine()),
        );
        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&bob_calls, &call_id, MediaState::Failed).await;
        bob_calls.end_call(&call_id).await.expect("hang up");
        wait_until("Alice hears the end", || {
            matches!(
                the_call(&alice_calls, &call_id).state,
                CallState::Ended { .. }
            )
        })
        .await;

        // A second call connects, then the network goes away.
        drop(bob_calls);
        let bob_calls = calls_on(&bob, network.engine());
        let call_id = place(&alice_calls, &bob_calls, &group).await;
        media_is(&alice_calls, &call_id, MediaState::Connected).await;
        media_is(&bob_calls, &call_id, MediaState::Connected).await;
        network.cut();
        media_is(&alice_calls, &call_id, MediaState::Failed).await;
        media_is(&bob_calls, &call_id, MediaState::Failed).await;
    })
    .await;
}
