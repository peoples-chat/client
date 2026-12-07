// SPDX-License-Identifier: AGPL-3.0-only
//! The call state machine: one test per behaviour of docs/calls.md.

use super::*;

const ME: &str = "aa";
const PEER: &str = "bb";
const OTHER: &str = "cc";
const CHAT: &str = "0102";
const T: i64 = 1_800_000_000_000;

fn signal(call_id: &str, ts_ms: i64, body: Body) -> Signal {
    Signal {
        call_id: call_id.to_owned(),
        ts_ms,
        body,
    }
}

fn types(effects: &Effects) -> Vec<&'static str> {
    effects
        .send
        .iter()
        .map(|out| out.signal.body.message_type())
        .collect()
}

fn state(machine: &Machine, call_id: &str) -> CallState {
    machine
        .calls()
        .into_iter()
        .find(|call| call.call_id == call_id)
        .expect("the call")
        .state
}

fn ended(reason: &str) -> CallState {
    CallState::Ended {
        reason: reason.to_owned(),
    }
}

fn sdp() -> Body {
    Body::Offer {
        to: None,
        sdp: "v=0".into(),
        candidates: vec![Candidate {
            mid: "0".into(),
            mline: 0,
            candidate: "candidate:1".into(),
        }],
    }
}

fn answer() -> Body {
    Body::Answer {
        to: None,
        sdp: "v=0 answer".into(),
        candidates: vec![],
    }
}

/// A call that rings here, invited by PEER at T.
fn ringing() -> Machine {
    let mut machine = Machine::new(ME);
    let effects = machine.received(
        CHAT,
        PEER,
        signal(
            "c1",
            T,
            Body::Invite {
                video: true,
                group: false,
                in_call: Vec::new(),
            },
        ),
        T,
    );
    assert!(effects.changed && effects.send.is_empty());
    machine
}

/// An outgoing call to PEER, started at T.
fn offering() -> Machine {
    let mut machine = Machine::new(ME);
    let (call, effects) = machine.start("c1".into(), CHAT, &[PEER], false, T).unwrap();
    assert_eq!(call.state, CallState::Offering);
    assert_eq!(call.direction, CallDirection::Outgoing);
    assert_eq!(types(&effects), ["call.invite"]);
    assert_eq!(effects.send[0].group_id_hex, CHAT);
    assert_eq!(
        effects.send[0].signal.body,
        Body::Invite {
            video: false,
            group: false,
            in_call: Vec::new(),
        }
    );
    machine
}

#[test]
fn a_call_is_invited_accepted_negotiated_and_hung_up() {
    let mut caller = offering();
    let mut callee = ringing();
    let call = &callee.calls()[0];
    assert_eq!(call.direction, CallDirection::Incoming);
    assert_eq!(call.peer_account_id_hex, PEER);
    assert!(call.video);
    assert_eq!(call.invited_at_ms, T);

    let accepted = callee.accept("c1", T + 1).unwrap();
    assert_eq!(types(&accepted), ["call.accept"]);
    assert_eq!(state(&callee, "c1"), CallState::Connecting);
    assert!(
        caller
            .received(CHAT, PEER, accepted.send[0].signal.clone(), T + 2)
            .changed
    );
    assert_eq!(state(&caller, "c1"), CallState::Connecting);

    let offer = caller.media("c1", sdp(), T + 3).unwrap();
    assert_eq!(types(&offer), ["call.offer"]);
    assert!(
        callee
            .received(CHAT, PEER, offer.send[0].signal.clone(), T + 4)
            .changed
    );
    let remote = &callee.calls()[0].participants[0].remote;
    assert_eq!(remote.sdp.as_deref(), Some("v=0"));
    assert_eq!(remote.candidates.len(), 1);

    let answered = callee.media("c1", answer(), T + 5).unwrap();
    assert!(
        caller
            .received(CHAT, PEER, answered.send[0].signal.clone(), T + 6)
            .changed
    );
    assert_eq!(
        caller.calls()[0].participants[0].remote.sdp.as_deref(),
        Some("v=0 answer")
    );

    let late = Body::Candidates {
        to: None,
        candidates: vec![Candidate {
            mid: "0".into(),
            mline: 0,
            candidate: "candidate:2".into(),
        }],
    };
    let late = caller.media("c1", late, T + 7).unwrap();
    assert!(
        callee
            .received(CHAT, PEER, late.send[0].signal.clone(), T + 8)
            .changed
    );
    assert_eq!(callee.calls()[0].participants[0].remote.candidates.len(), 2);

    let end = caller.hang_up("c1", T + 9).unwrap();
    assert_eq!(types(&end), ["call.end"]);
    assert_eq!(state(&caller, "c1"), ended(reason::USER_HANGUP));
    callee.received(CHAT, PEER, end.send[0].signal.clone(), T + 10);
    assert_eq!(state(&callee, "c1"), ended(reason::USER_HANGUP));
}

#[test]
fn the_callee_declines_and_the_caller_hears_it() {
    let mut caller = offering();
    let mut callee = ringing();
    let declined = callee.decline("c1", T + 1).unwrap();
    assert_eq!(state(&callee, "c1"), ended(reason::DECLINED));
    assert_eq!(
        declined.send[0].signal.body,
        Body::Reject {
            reason: "declined".into()
        }
    );
    caller.received(CHAT, PEER, declined.send[0].signal.clone(), T + 2);
    assert_eq!(state(&caller, "c1"), ended(reason::DECLINED));
}

#[test]
fn an_unanswered_call_rings_out_on_both_sides_after_30_seconds() {
    let mut caller = offering();
    let mut callee = ringing();
    assert_eq!(RING_TIMEOUT_MS, 30_000, "Pika's offer timeout");
    let early = T + RING_TIMEOUT_MS - 1;
    assert_eq!(caller.tick(early), Effects::default());
    assert_eq!(callee.tick(early), Effects::default());
    for side in [&mut caller, &mut callee] {
        let effects = side.tick(T + RING_TIMEOUT_MS);
        assert!(effects.changed);
        assert_eq!(
            effects.send[0].signal.body,
            Body::End {
                reason: "timeout".into()
            }
        );
        assert_eq!(state(side, "c1"), ended(reason::TIMEOUT));
    }
}

#[test]
fn an_accepted_call_does_not_ring_out() {
    let mut callee = ringing();
    callee.accept("c1", T + 1).unwrap();
    assert!(callee.tick(T + RING_TIMEOUT_MS + 1).send.is_empty());
    assert_eq!(state(&callee, "c1"), CallState::Connecting);
}

#[test]
fn an_invite_that_arrives_late_rings_only_for_what_is_left_of_its_time() {
    let mut machine = Machine::new(ME);
    let sent = T - 20_000;
    machine.received(
        CHAT,
        PEER,
        signal(
            "c1",
            sent,
            Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        ),
        T,
    );
    assert_eq!(state(&machine, "c1"), CallState::Ringing);
    assert!(machine.tick(sent + RING_TIMEOUT_MS).changed);
    assert_eq!(state(&machine, "c1"), ended(reason::TIMEOUT));

    // One that has rung out already never rings.
    let mut machine = Machine::new(ME);
    let effects = machine.received(
        CHAT,
        PEER,
        signal(
            "c2",
            T - 31_000,
            Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        ),
        T,
    );
    assert_eq!(effects, Effects::default());
    assert!(machine.calls().is_empty());
}

#[test]
fn stale_signals_and_signals_from_a_wrong_clock_are_ignored() {
    let mut caller = offering();
    let old = signal("c1", T - MAX_AGE_MS - 1, Body::Accept);
    assert_eq!(caller.received(CHAT, PEER, old, T), Effects::default());
    let ahead = signal("c1", T + MAX_AGE_MS + 1, Body::Accept);
    assert_eq!(caller.received(CHAT, PEER, ahead, T), Effects::default());
    assert_eq!(state(&caller, "c1"), CallState::Offering);
    let fresh = signal("c1", T - MAX_AGE_MS, Body::Accept);
    assert!(caller.received(CHAT, PEER, fresh, T).changed);
}

#[test]
fn an_invite_while_in_a_call_is_answered_busy_and_does_not_ring() {
    let mut machine = ringing();
    let effects = machine.received(
        "0303",
        OTHER,
        signal(
            "c2",
            T,
            Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        ),
        T,
    );
    assert!(!effects.changed);
    assert_eq!(effects.send[0].group_id_hex, "0303");
    assert_eq!(effects.send[0].signal.call_id, "c2");
    assert_eq!(
        effects.send[0].signal.body,
        Body::Reject {
            reason: "busy".into()
        }
    );
    assert_eq!(machine.calls().len(), 1);

    // And the caller who hears it ends with `busy`.
    let mut caller = offering();
    caller.received(CHAT, PEER, effects.send[0].signal.clone().with_id("c1"), T);
    assert_eq!(state(&caller, "c1"), ended(reason::BUSY));
}

impl Signal {
    fn with_id(mut self, call_id: &str) -> Self {
        self.call_id = call_id.to_owned();
        self
    }
}

#[test]
fn a_call_cannot_start_while_another_is_live() {
    let mut machine = ringing();
    assert_eq!(
        machine
            .start("c2".into(), CHAT, &[PEER], false, T)
            .unwrap_err(),
        CallProblem::Busy
    );
    machine.decline("c1", T).unwrap();
    assert!(machine.start("c2".into(), CHAT, &[PEER], false, T).is_ok());
}

#[test]
fn when_both_call_at_once_the_call_whose_id_sorts_first_goes_on() {
    // Alice calls with "a-call", Bob with "b-call", and each invite arrives while the other's own rings.
    let mut alice = Machine::new(ME);
    let (_, alice_invite) = alice
        .start("a-call".into(), CHAT, &[PEER], false, T)
        .unwrap();
    let mut bob = Machine::new(PEER);
    let (_, bob_invite) = bob.start("b-call".into(), CHAT, &[ME], false, T).unwrap();

    // Alice's call sorts first: she ignores Bob's invite and keeps ringing.
    let at_alice = alice.received(CHAT, PEER, bob_invite.send[0].signal.clone(), T + 1);
    assert_eq!(at_alice, Effects::default());
    assert_eq!(state(&alice, "a-call"), CallState::Offering);

    // Bob gives up his call and takes Alice's at once.
    let at_bob = bob.received(CHAT, ME, alice_invite.send[0].signal.clone(), T + 1);
    assert!(at_bob.changed);
    assert_eq!(types(&at_bob), ["call.accept"]);
    assert_eq!(state(&bob, "b-call"), ended(reason::GLARE));
    assert_eq!(state(&bob, "a-call"), CallState::Connecting);

    alice.received(CHAT, PEER, at_bob.send[0].signal.clone(), T + 2);
    assert_eq!(state(&alice, "a-call"), CallState::Connecting);
    assert_eq!(alice.calls().len(), 1, "Bob's call never rang at Alice");
}

#[test]
fn an_invite_from_someone_not_in_the_chat_is_neither_glare_nor_busy() {
    let mut machine = offering();
    let effects = machine.received(
        CHAT,
        OTHER,
        signal(
            "a",
            T,
            Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        ),
        T,
    );
    assert_eq!(effects, Effects::default());
    assert_eq!(state(&machine, "c1"), CallState::Offering);
    assert_eq!(machine.calls().len(), 1);
}

#[test]
fn a_call_answered_on_another_device_stops_ringing_here() {
    let mut machine = ringing();
    let effects = machine.received(CHAT, ME, signal("c1", T + 1, Body::Accept), T + 1);
    assert!(effects.changed && effects.send.is_empty());
    assert_eq!(state(&machine, "c1"), ended(reason::ANSWERED_ELSEWHERE));

    let mut machine = ringing();
    let declined = Body::Reject {
        reason: "declined".into(),
    };
    machine.received(CHAT, ME, signal("c1", T + 1, declined), T + 1);
    assert_eq!(state(&machine, "c1"), ended(reason::DECLINED_ELSEWHERE));
}

#[test]
fn this_devices_own_signals_coming_back_change_nothing() {
    let mut caller = offering();
    let invite = signal(
        "c1",
        T,
        Body::Invite {
            video: false,
            group: false,
            in_call: Vec::new(),
        },
    );
    assert_eq!(caller.received(CHAT, ME, invite, T), Effects::default());
    let mut callee = ringing();
    let accept = callee.accept("c1", T).unwrap().send[0].signal.clone();
    assert_eq!(callee.received(CHAT, ME, accept, T), Effects::default());
    assert_eq!(state(&callee, "c1"), CallState::Connecting);
    // An invite from another device of the account to someone else does not ring here.
    let mut machine = Machine::new(ME);
    machine.received(
        CHAT,
        ME,
        signal(
            "x",
            T,
            Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        ),
        T,
    );
    assert!(machine.calls().is_empty());
}

#[test]
fn only_the_other_person_in_the_calls_chat_speaks_for_it() {
    let mut caller = offering();
    assert_eq!(
        caller.received(CHAT, OTHER, signal("c1", T, Body::Accept), T),
        Effects::default()
    );
    assert_eq!(
        caller.received("0909", PEER, signal("c1", T, Body::Accept), T),
        Effects::default()
    );
    let end = Body::End {
        reason: "user_hangup".into(),
    };
    assert_eq!(
        caller.received(CHAT, PEER, signal("zz", T, end), T),
        Effects::default()
    );
    assert_eq!(state(&caller, "c1"), CallState::Offering);
}

#[test]
fn the_same_invite_twice_rings_once_and_an_ended_call_never_again() {
    let mut machine = ringing();
    let again = signal(
        "c1",
        T,
        Body::Invite {
            video: true,
            group: false,
            in_call: Vec::new(),
        },
    );
    assert_eq!(
        machine.received(CHAT, PEER, again.clone(), T + 1),
        Effects::default()
    );
    assert_eq!(machine.calls().len(), 1);
    machine.decline("c1", T + 2).unwrap();
    assert_eq!(
        machine.received(CHAT, PEER, again, T + 3),
        Effects::default()
    );
    assert_eq!(state(&machine, "c1"), ended(reason::DECLINED));
}

#[test]
fn media_signals_keep_their_turn() {
    let mut caller = offering();
    // Nothing before the call is accepted.
    assert_eq!(
        caller.media("c1", sdp(), T).unwrap_err(),
        CallProblem::WrongState
    );
    caller.received(CHAT, PEER, signal("c1", T, Body::Accept), T);
    // The caller offers, never answers; candidates come after the offer, once.
    assert_eq!(
        caller.media("c1", answer(), T).unwrap_err(),
        CallProblem::WrongState
    );
    let candidates = || Body::Candidates {
        to: None,
        candidates: vec![],
    };
    assert_eq!(
        caller.media("c1", candidates(), T).unwrap_err(),
        CallProblem::WrongState
    );
    let offer = caller.media("c1", sdp(), T).unwrap();
    assert!(!offer.changed);
    assert_eq!(
        caller.media("c1", sdp(), T).unwrap_err(),
        CallProblem::WrongState
    );
    assert!(caller.media("c1", candidates(), T).is_ok());
    assert_eq!(
        caller.media("c1", candidates(), T).unwrap_err(),
        CallProblem::WrongState
    );
    assert_eq!(
        caller.media("nope", sdp(), T).unwrap_err(),
        CallProblem::NotFound
    );

    // The callee answers, never offers.
    let mut callee = ringing();
    callee.accept("c1", T).unwrap();
    assert_eq!(
        callee.media("c1", sdp(), T).unwrap_err(),
        CallProblem::WrongState
    );
    assert!(callee.media("c1", answer(), T).is_ok());
}

#[test]
fn received_media_signals_out_of_turn_are_ignored() {
    let mut caller = offering();
    // An answer before the accept, and an offer to the caller.
    assert_eq!(
        caller.received(CHAT, PEER, signal("c1", T, answer()), T),
        Effects::default()
    );
    caller.received(CHAT, PEER, signal("c1", T, Body::Accept), T);
    assert_eq!(
        caller.received(CHAT, PEER, signal("c1", T, sdp()), T),
        Effects::default()
    );
    let candidates = Body::Candidates {
        to: None,
        candidates: vec![],
    };
    assert_eq!(
        caller.received(CHAT, PEER, signal("c1", T, candidates), T),
        Effects::default()
    );
    assert!(
        caller
            .received(CHAT, PEER, signal("c1", T, answer()), T)
            .changed
    );
    // A second answer does not replace the first.
    assert_eq!(
        caller.received(CHAT, PEER, signal("c1", T, answer()), T),
        Effects::default()
    );
}

#[test]
fn accepting_or_declining_needs_a_call_that_rings_here() {
    let mut caller = offering();
    assert_eq!(caller.accept("c1", T).unwrap_err(), CallProblem::WrongState);
    assert_eq!(
        caller.decline("c1", T).unwrap_err(),
        CallProblem::WrongState
    );
    assert_eq!(caller.accept("nope", T).unwrap_err(), CallProblem::NotFound);
    caller.hang_up("c1", T).unwrap();
    assert_eq!(caller.hang_up("c1", T).unwrap_err(), CallProblem::NotFound);
}

#[test]
fn a_ringing_call_can_be_hung_up_too() {
    let mut callee = ringing();
    let end = callee.hang_up("c1", T).unwrap();
    assert_eq!(types(&end), ["call.end"]);
}

#[test]
fn an_accept_that_could_not_be_sent_rings_again() {
    let mut callee = ringing();
    callee.accept("c1", T).unwrap();
    assert!(callee.accept_failed("c1"));
    assert_eq!(state(&callee, "c1"), CallState::Ringing);
    assert!(!callee.accept_failed("c1"));
}

#[test]
fn a_call_whose_invite_failed_ends_without_a_signal() {
    let mut caller = offering();
    assert!(caller.failed("c1", T));
    assert_eq!(state(&caller, "c1"), ended(reason::PUBLISH_FAILED));
    assert!(!caller.failed("c1", T));
}

#[test]
fn ended_calls_leave_the_list_after_a_minute() {
    let mut machine = ringing();
    machine.decline("c1", T).unwrap();
    assert!(!machine.idle());
    assert!(!machine.tick(T + ENDED_KEPT_MS - 1).changed);
    assert_eq!(machine.calls().len(), 1);
    assert!(machine.tick(T + ENDED_KEPT_MS).changed);
    assert!(machine.calls().is_empty() && machine.idle());
}

#[test]
fn the_media_state_is_kept_for_a_call_that_was_taken_only() {
    let mut callee = ringing();
    assert!(
        !callee.set_media("c1", PEER, MediaState::Connected),
        "not taken"
    );
    callee.accept("c1", T).unwrap();
    assert!(
        !callee.set_media("c1", OTHER, MediaState::Connected),
        "not in it"
    );
    assert!(callee.set_media("c1", PEER, MediaState::Connected));
    assert!(
        !callee.set_media("c1", PEER, MediaState::Connected),
        "no change"
    );
    assert_eq!(callee.calls()[0].media, MediaState::Connected);
    // A later list of the signalling does not take it back, and a call that is over keeps it.
    callee.hang_up("c1", T).unwrap();
    assert!(!callee.set_media("c1", PEER, MediaState::Failed));
    assert_eq!(callee.calls()[0].media, MediaState::Connected);
    assert!(!callee.is_live("c1"));
}

#[test]
fn the_call_travels_to_the_front_end_in_camel_case() {
    let machine = ringing();
    let json = serde_json::to_value(&machine.calls()[0]).unwrap();
    assert_eq!(
        json,
        serde_json::json!({
            "callId": "c1",
            "groupIdHex": CHAT,
            "peerAccountIdHex": PEER,
            "direction": "incoming",
            "video": true,
            "state": { "type": "ringing" },
            "invitedAtMs": T,
            "group": false,
            "participants": [{
                "accountIdHex": PEER,
                "joinedAtMs": T,
                "remote": { "sdp": null, "candidates": [] },
                "media": "waiting",
            }],
            "media": "waiting",
        })
    );
    let ended = serde_json::to_value(ended("busy")).unwrap();
    assert_eq!(
        ended,
        serde_json::json!({ "type": "ended", "reason": "busy" })
    );
}
