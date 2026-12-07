// SPDX-License-Identifier: AGPL-3.0-only
//! `connect` between two fake peer connections, the signals passed by hand between two call lists.

use std::sync::Arc;

use tokio::sync::watch;

use super::*;
use crate::calls::fake_media::FakeMedia;
use crate::calls::{CallDirection, MediaState, RemoteMedia};

/// Who each side connects with: the other side.
const PEER: &str = "bb";

fn call(direction: CallDirection) -> Call {
    Call {
        call_id: "call-1".into(),
        group_id_hex: "aa".into(),
        peer_account_id_hex: PEER.into(),
        direction,
        video: false,
        state: CallState::Connecting,
        invited_at_ms: 0,
        group: false,
        participants: vec![Participant {
            account_id_hex: PEER.into(),
            joined_at_ms: 0,
            remote: RemoteMedia::default(),
            media: MediaState::Waiting,
        }],
        media: MediaState::Waiting,
    }
}

/// A side of the call: its list, as the signalling would show it.
fn side(direction: CallDirection) -> watch::Sender<CallList> {
    watch::channel(CallList {
        calls: vec![call(direction)],
        ..CallList::default()
    })
    .0
}

/// What a signal sent by one side does to the other side's list.
fn deliver(to: &watch::Sender<CallList>, signal: CallSignal) {
    to.send_modify(|list| {
        let remote = &mut list.calls[0].participants[0].remote;
        match signal {
            CallSignal::Offer {
                sdp, candidates, ..
            }
            | CallSignal::Answer {
                sdp, candidates, ..
            } => {
                remote.sdp = Some(sdp);
                remote.candidates.extend(candidates);
            }
            CallSignal::Candidates { candidates, .. } => remote.candidates.extend(candidates),
        }
    });
}

/// Connects a caller on `caller_engine` and a callee on `callee_engine`, and answers how each side ended.
async fn call_between(
    caller_engine: Arc<dyn MediaEngine>,
    callee_engine: Arc<dyn MediaEngine>,
) -> (Result<(), String>, Result<(), String>, Vec<&'static str>) {
    let (alice, bob) = (side(CallDirection::Outgoing), side(CallDirection::Incoming));
    let alice_session = caller_engine
        .session(&call(CallDirection::Outgoing), PEER)
        .unwrap();
    let bob_session = callee_engine
        .session(&call(CallDirection::Incoming), PEER)
        .unwrap();
    let sent = std::sync::Mutex::new(Vec::new());
    let send_to = |to: &watch::Sender<CallList>, signal: CallSignal| {
        sent.lock().unwrap().push(match &signal {
            CallSignal::Offer { to, .. } => {
                assert_eq!(to.as_deref(), Some(PEER), "a media signal names its member");
                "offer"
            }
            CallSignal::Answer { .. } => "answer",
            CallSignal::Candidates { .. } => "candidates",
        });
        deliver(to, signal);
        async { Ok(()) }
    };
    let (outgoing, incoming) = (call(CallDirection::Outgoing), call(CallDirection::Incoming));
    let (caller, callee) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            connect(
                alice_session.as_ref(),
                &outgoing,
                PEER,
                true,
                alice.subscribe(),
                |signal| send_to(&bob, signal),
            ),
            connect(
                bob_session.as_ref(),
                &incoming,
                PEER,
                false,
                bob.subscribe(),
                |signal| send_to(&alice, signal)
            ),
        )
    })
    .await
    .expect("both sides finish");
    let sent = sent.into_inner().unwrap();
    (caller, callee, sent)
}

#[tokio::test]
async fn caller_and_callee_connect_with_one_signal_each() {
    let network = FakeMedia::network();
    let (caller, callee, sent) = call_between(network.engine(), network.engine()).await;
    assert_eq!(caller, Ok(()));
    assert_eq!(callee, Ok(()));
    assert_eq!(sent, ["offer", "answer"]);
}

#[tokio::test]
async fn a_certificate_other_than_the_one_announced_does_not_count() {
    // The caller's offer names another certificate than the one its connection shows: the callee refuses it. The caller,
    // whose callee was honest, sees its own check pass.
    let network = FakeMedia::network();
    let (caller, callee, _) = call_between(network.forging_engine(), network.engine()).await;
    assert_eq!(caller, Ok(()));
    assert!(callee.unwrap_err().contains("certificate"));

    let network = FakeMedia::network();
    let (caller, _, _) = call_between(network.engine(), network.forging_engine()).await;
    assert!(caller.unwrap_err().contains("certificate"));
}

#[tokio::test]
async fn candidates_that_come_late_are_added() {
    // The callee's answer carries no candidates; they come in `call.candidates` after it.
    let network = FakeMedia::network();
    let engine = network.engine();
    let (alice, bob) = (side(CallDirection::Outgoing), side(CallDirection::Incoming));
    let alice_session = engine
        .session(&call(CallDirection::Outgoing), PEER)
        .unwrap();
    let bob_session = engine
        .session(&call(CallDirection::Incoming), PEER)
        .unwrap();

    let caller = tokio::spawn({
        let (session, bob, alice) = (alice_session.clone(), bob.clone(), alice.subscribe());
        async move {
            connect(
                session.as_ref(),
                &call(CallDirection::Outgoing),
                PEER,
                true,
                alice,
                |signal| {
                    deliver(&bob, signal);
                    async { Ok(()) }
                },
            )
            .await
        }
    });
    // Bob plays the callee by hand.
    let mut bob_calls = bob.subscribe();
    let offer = remote_description(&mut bob_calls, "call-1", PEER)
        .await
        .unwrap();
    let answer = bob_session
        .answer(&offer.sdp, &offer.candidates)
        .await
        .unwrap();
    deliver(
        &alice,
        CallSignal::Answer {
            to: None,
            sdp: answer.sdp,
            candidates: Vec::new(),
        },
    );
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!caller.is_finished(), "no connection without candidates");
    deliver(
        &alice,
        CallSignal::Candidates {
            to: None,
            candidates: answer.candidates,
        },
    );
    let went = tokio::time::timeout(Duration::from_secs(5), caller)
        .await
        .expect("connects")
        .unwrap();
    assert_eq!(went, Ok(()));
}

#[tokio::test]
async fn a_call_that_ends_while_connecting_stops() {
    let network = FakeMedia::network();
    let alice = side(CallDirection::Incoming);
    let session = network
        .engine()
        .session(&call(CallDirection::Incoming), PEER)
        .unwrap();
    let callee = tokio::spawn({
        let calls = alice.subscribe();
        async move {
            connect(
                session.as_ref(),
                &call(CallDirection::Incoming),
                PEER,
                false,
                calls,
                |_| async { Ok(()) },
            )
            .await
        }
    });
    alice.send_modify(|list| {
        list.calls[0].state = CallState::Ended {
            reason: "user_hangup".into(),
        }
    });
    let went = tokio::time::timeout(Duration::from_secs(5), callee)
        .await
        .expect("stops")
        .unwrap();
    assert_eq!(went, Err("the call is over".to_owned()));
}

#[tokio::test]
async fn one_who_leaves_a_group_call_while_connecting_stops_that_connection() {
    let network = FakeMedia::network();
    let alice = side(CallDirection::Incoming);
    let session = network
        .engine()
        .session(&call(CallDirection::Incoming), PEER)
        .unwrap();
    let callee = tokio::spawn({
        let calls = alice.subscribe();
        async move {
            connect(
                session.as_ref(),
                &call(CallDirection::Incoming),
                PEER,
                false,
                calls,
                |_| async { Ok(()) },
            )
            .await
        }
    });
    alice.send_modify(|list| list.calls[0].participants.clear());
    let went = tokio::time::timeout(Duration::from_secs(5), callee)
        .await
        .expect("stops")
        .unwrap();
    assert_eq!(went, Err("they left the call".to_owned()));
}

#[tokio::test]
async fn a_signal_that_cannot_be_sent_stops_the_caller() {
    let network = FakeMedia::network();
    let alice = side(CallDirection::Outgoing);
    let session = network
        .engine()
        .session(&call(CallDirection::Outgoing), PEER)
        .unwrap();
    let went = connect(
        session.as_ref(),
        &call(CallDirection::Outgoing),
        PEER,
        true,
        alice.subscribe(),
        |_| async { Err("offline".to_owned()) },
    )
    .await;
    assert_eq!(went, Err("offline".to_owned()));
}

#[test]
fn a_build_without_an_engine_has_no_sessions() {
    assert!(
        NoEngine
            .session(&call(CallDirection::Outgoing), PEER)
            .is_err()
    );
}
