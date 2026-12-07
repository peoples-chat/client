// SPDX-License-Identifier: AGPL-3.0-only
//! What the phone's own call screen is told as calls ring, are taken, connect and end, and what its buttons do.

use super::*;
use crate::calls::{Participant, RemoteMedia};

const PEER: &str = "bb";

fn call(id: &str, direction: CallDirection, state: CallState, media: MediaState) -> Call {
    Call {
        call_id: id.to_owned(),
        group_id_hex: "aa".to_owned(),
        peer_account_id_hex: PEER.to_owned(),
        direction,
        video: false,
        state,
        invited_at_ms: 0,
        group: false,
        participants: vec![Participant {
            account_id_hex: PEER.to_owned(),
            joined_at_ms: 0,
            remote: RemoteMedia::default(),
            media,
        }],
        media,
    }
}

fn list(calls: Vec<Call>) -> CallList {
    CallList {
        calls,
        ..CallList::default()
    }
}

fn ringing(id: &str) -> Call {
    call(
        id,
        CallDirection::Incoming,
        CallState::Ringing,
        MediaState::Waiting,
    )
}

fn offering(id: &str) -> Call {
    call(
        id,
        CallDirection::Outgoing,
        CallState::Offering,
        MediaState::Waiting,
    )
}

fn connecting(id: &str, direction: CallDirection, media: MediaState) -> Call {
    call(id, direction, CallState::Connecting, media)
}

fn ended(id: &str, direction: CallDirection, why: &str) -> Call {
    call(
        id,
        direction,
        CallState::Ended {
            reason: why.to_owned(),
        },
        MediaState::Waiting,
    )
}

fn reports(system: &mut SystemCalls, calls: Vec<Call>) -> Vec<Report> {
    system.follow(&list(calls), None).reports
}

#[test]
fn an_incoming_call_rings_on_the_system_screen_once_and_is_answered_there_when_taken_in_the_app() {
    let mut system = SystemCalls::default();
    assert_eq!(
        reports(&mut system, vec![ringing("c")]),
        vec![Report::Incoming {
            call_id: "c".into(),
            caller: PEER.into(),
            video: false
        }]
    );
    // The same list again changes nothing.
    assert_eq!(reports(&mut system, vec![ringing("c")]), vec![]);
    let taken = connecting("c", CallDirection::Incoming, MediaState::Waiting);
    assert_eq!(
        reports(&mut system, vec![taken.clone()]),
        vec![Report::Answered {
            call_id: "c".into()
        }]
    );
    assert_eq!(reports(&mut system, vec![taken]), vec![]);
    let up = connecting("c", CallDirection::Incoming, MediaState::Connected);
    assert_eq!(
        reports(&mut system, vec![up.clone()]),
        vec![Report::Connected {
            call_id: "c".into()
        }]
    );
    assert_eq!(reports(&mut system, vec![up]), vec![]);
    assert_eq!(
        reports(
            &mut system,
            vec![ended("c", CallDirection::Incoming, reason::USER_HANGUP)]
        ),
        vec![Report::Ended {
            call_id: "c".into(),
            reason: EndReason::RemoteEnded
        }]
    );
    assert!(!system.holds("c"));
}

#[test]
fn with_notify_me_about_calls_off_a_call_rings_in_the_app_only_and_one_taken_there_goes_in_as_placed()
 {
    let mut system = SystemCalls::default();
    system.set_quiet(true);
    assert_eq!(reports(&mut system, vec![ringing("c")]), vec![]);
    assert!(!system.holds("c"));
    // Missed: the system never heard of it.
    assert_eq!(
        reports(
            &mut system,
            vec![ended("c", CallDirection::Incoming, reason::TIMEOUT)]
        ),
        vec![]
    );
    // Taken in the app: the system holds it from then on, for its sound, without ringing.
    assert_eq!(reports(&mut system, vec![ringing("d")]), vec![]);
    let taken = connecting("d", CallDirection::Incoming, MediaState::Waiting);
    assert_eq!(
        reports(&mut system, vec![taken]),
        vec![
            Report::Outgoing {
                call_id: "d".into(),
                callee: PEER.into(),
                video: false
            },
            Report::Connecting {
                call_id: "d".into()
            }
        ]
    );
    // Turned on again: the next call rings on the system's screen.
    system.set_quiet(false);
    let taken = connecting("d", CallDirection::Incoming, MediaState::Waiting);
    assert!(
        reports(&mut system, vec![taken, ringing("e")])
            .iter()
            .any(|report| matches!(report, Report::Incoming { call_id, .. } if call_id == "e"))
    );
}

#[test]
fn an_outgoing_call_is_placed_then_connecting_then_connected() {
    let mut system = SystemCalls::default();
    assert_eq!(
        reports(&mut system, vec![offering("c")]),
        vec![Report::Outgoing {
            call_id: "c".into(),
            callee: PEER.into(),
            video: false
        }]
    );
    assert_eq!(
        reports(
            &mut system,
            vec![connecting(
                "c",
                CallDirection::Outgoing,
                MediaState::Connected
            )]
        ),
        vec![
            Report::Connecting {
                call_id: "c".into()
            },
            Report::Connected {
                call_id: "c".into()
            }
        ]
    );
}

#[test]
fn a_call_taken_before_the_system_heard_of_it_goes_in_as_placed_and_never_rings() {
    // Glare: this device accepts the other person's call at once.
    let mut system = SystemCalls::default();
    let got = reports(
        &mut system,
        vec![
            ended("mine", CallDirection::Outgoing, reason::GLARE),
            connecting("theirs", CallDirection::Incoming, MediaState::Waiting),
        ],
    );
    assert_eq!(
        got,
        vec![
            Report::Outgoing {
                call_id: "theirs".into(),
                callee: PEER.into(),
                video: false
            },
            Report::Connecting {
                call_id: "theirs".into()
            }
        ]
    );
}

#[test]
fn each_end_reason_has_the_systems_word() {
    assert_eq!(end_reason(reason::USER_HANGUP), EndReason::RemoteEnded);
    assert_eq!(end_reason(reason::DECLINED), EndReason::RemoteEnded);
    assert_eq!(end_reason(reason::BUSY), EndReason::RemoteEnded);
    assert_eq!(end_reason(reason::GLARE), EndReason::RemoteEnded);
    assert_eq!(end_reason(reason::TIMEOUT), EndReason::Unanswered);
    assert_eq!(
        end_reason(reason::ANSWERED_ELSEWHERE),
        EndReason::AnsweredElsewhere
    );
    assert_eq!(
        end_reason(reason::DECLINED_ELSEWHERE),
        EndReason::DeclinedElsewhere
    );
    assert_eq!(end_reason(reason::PUBLISH_FAILED), EndReason::Failed);
    assert_eq!(end_reason(reason::UNSUPPORTED_GROUP), EndReason::Failed);
    assert_eq!(end_reason("something_new"), EndReason::Failed);
}

#[test]
fn a_call_that_rang_out_ends_unanswered_and_one_the_system_never_held_is_not_reported() {
    let mut system = SystemCalls::default();
    reports(&mut system, vec![ringing("c")]);
    assert_eq!(
        reports(
            &mut system,
            vec![ended("c", CallDirection::Incoming, reason::TIMEOUT)]
        ),
        vec![Report::Ended {
            call_id: "c".into(),
            reason: EndReason::Unanswered
        }]
    );
    // A call that was over before the system heard of it (an old one in the list at launch).
    assert_eq!(
        reports(
            &mut system,
            vec![ended("old", CallDirection::Incoming, reason::TIMEOUT)]
        ),
        vec![]
    );
}

#[test]
fn a_call_that_leaves_the_list_or_whose_calls_stop_ends_on_the_system_screen() {
    let mut system = SystemCalls::default();
    reports(&mut system, vec![ringing("c")]);
    assert_eq!(
        reports(&mut system, vec![]),
        vec![Report::Ended {
            call_id: "c".into(),
            reason: EndReason::Failed
        }]
    );
    reports(&mut system, vec![offering("d")]);
    assert_eq!(
        system.close(),
        vec![Report::Ended {
            call_id: "d".into(),
            reason: EndReason::Failed
        }]
    );
    assert!(!system.holds("d"));
}

#[test]
fn a_failed_connection_ends_the_call_once_also_without_the_page() {
    let mut system = SystemCalls::default();
    reports(&mut system, vec![offering("c")]);
    let failed = list(vec![connecting(
        "c",
        CallDirection::Outgoing,
        MediaState::Failed,
    )]);
    assert_eq!(
        system.follow(&failed, None).actions,
        vec![Action::End("c".into())]
    );
    assert_eq!(system.follow(&failed, None).actions, vec![]);
}

#[test]
fn the_systems_mute_follows_the_apps_microphone_and_its_own_mute_reaches_the_call() {
    let mut system = SystemCalls::default();
    let calls = list(vec![connecting(
        "c",
        CallDirection::Outgoing,
        MediaState::Connected,
    )]);
    system.follow(&calls, None);
    // Mute in the app: the system's button shows it, once.
    assert_eq!(
        system.follow(&calls, Some("c")).reports,
        vec![Report::Muted {
            call_id: "c".into(),
            muted: true
        }]
    );
    assert_eq!(system.follow(&calls, Some("c")).reports, vec![]);
    // Mute off on the system's screen: the call's microphone, and the page, hear it; the system is not told again.
    let heard = system.heard(
        SystemEvent::Muted {
            call_id: "c".into(),
            muted: false,
        },
        &calls,
    );
    assert_eq!(heard.actions, vec![Action::Mute("c".into(), false)]);
    assert_eq!(
        heard.audio,
        Some(CallAudio {
            call_id: "c".into(),
            route: AudioRoute::Earpiece,
            muted: false
        })
    );
    assert_eq!(system.follow(&calls, None).reports, vec![]);
}

#[test]
fn a_call_muted_while_it_rings_out_goes_in_muted() {
    let mut system = SystemCalls::default();
    assert_eq!(
        system.follow(&list(vec![offering("c")]), Some("c")).reports,
        vec![
            Report::Outgoing {
                call_id: "c".into(),
                callee: PEER.into(),
                video: false
            },
            Report::Muted {
                call_id: "c".into(),
                muted: true
            }
        ]
    );
}

#[test]
fn answer_on_the_system_screen_takes_a_ringing_call_only() {
    let mut system = SystemCalls::default();
    let calls = list(vec![ringing("c")]);
    system.follow(&calls, None);
    let answer = |id: &str| SystemEvent::Answer { call_id: id.into() };
    assert_eq!(
        system.heard(answer("c"), &calls).actions,
        vec![Action::Accept("c".into())]
    );
    assert_eq!(system.heard(answer("other"), &calls).actions, vec![]);
    let taken = list(vec![connecting(
        "c",
        CallDirection::Incoming,
        MediaState::Waiting,
    )]);
    assert_eq!(system.heard(answer("c"), &taken).actions, vec![]);
}

#[test]
fn end_on_the_system_screen_declines_a_ringing_call_and_hangs_up_any_other() {
    let mut system = SystemCalls::default();
    let end = |id: &str| SystemEvent::End { call_id: id.into() };
    assert_eq!(
        system.heard(end("c"), &list(vec![ringing("c")])).actions,
        vec![Action::Decline("c".into())]
    );
    assert_eq!(
        system.heard(end("c"), &list(vec![offering("c")])).actions,
        vec![Action::End("c".into())]
    );
    let up = connecting("c", CallDirection::Incoming, MediaState::Connected);
    assert_eq!(
        system.heard(end("c"), &list(vec![up])).actions,
        vec![Action::End("c".into())]
    );
    // Over already, or unknown: nothing.
    let over = ended("c", CallDirection::Incoming, reason::DECLINED);
    assert_eq!(system.heard(end("c"), &list(vec![over])).actions, vec![]);
    assert_eq!(system.heard(end("c"), &list(vec![])).actions, vec![]);
    // A group call this account is not in (#1013): nothing to hang up.
    let joinable = joinable("c", reason::USER_HANGUP);
    assert_eq!(
        system.heard(end("c"), &list(vec![joinable])).actions,
        vec![]
    );
}

fn joinable(id: &str, why: &str) -> Call {
    let mut call = call(
        id,
        CallDirection::Incoming,
        CallState::Joinable {
            reason: why.to_owned(),
        },
        MediaState::Waiting,
    );
    call.group = true;
    call
}

#[test]
fn a_group_call_this_account_left_or_let_ring_out_ends_on_the_system_screen_and_stays_joinable_in_the_app()
 {
    let mut system = SystemCalls::default();
    let up = connecting("left", CallDirection::Incoming, MediaState::Connected);
    reports(&mut system, vec![ringing("rang"), up]);
    assert_eq!(
        reports(
            &mut system,
            vec![
                joinable("rang", reason::TIMEOUT),
                joinable("left", reason::USER_HANGUP)
            ]
        ),
        vec![
            Report::Ended {
                call_id: "rang".into(),
                reason: EndReason::Unanswered
            },
            Report::Ended {
                call_id: "left".into(),
                reason: EndReason::RemoteEnded
            }
        ]
    );
    assert!(!system.holds("rang") && !system.holds("left"));
    // One the system never held is not reported.
    assert_eq!(
        reports(&mut system, vec![joinable("other", reason::DECLINED)]),
        vec![]
    );
}

#[test]
fn a_route_change_reaches_the_page_with_the_microphone_as_it_is() {
    let mut system = SystemCalls::default();
    let calls = list(vec![connecting(
        "c",
        CallDirection::Outgoing,
        MediaState::Connected,
    )]);
    system.follow(&calls, Some("c"));
    for route in [
        AudioRoute::Speaker,
        AudioRoute::Bluetooth,
        AudioRoute::Wired,
        AudioRoute::Earpiece,
    ] {
        let heard = system.heard(
            SystemEvent::Route {
                call_id: "c".into(),
                route,
            },
            &calls,
        );
        assert_eq!(
            heard.audio,
            Some(CallAudio {
                call_id: "c".into(),
                route,
                muted: true
            })
        );
        assert_eq!(heard.actions, vec![]);
    }
    // A call the system does not hold says nothing.
    let heard = system.heard(
        SystemEvent::Route {
            call_id: "other".into(),
            route: AudioRoute::Speaker,
        },
        &calls,
    );
    assert_eq!(heard.audio, None);
}

#[test]
fn reports_name_the_other_person_once_the_name_is_put_in() {
    let incoming = Report::Incoming {
        call_id: "c".into(),
        caller: PEER.into(),
        video: true,
    };
    assert_eq!(
        named(incoming, |peer| format!("name of {peer}")),
        Report::Incoming {
            call_id: "c".into(),
            caller: "name of bb".into(),
            video: true
        }
    );
    let connected = Report::Connected {
        call_id: "c".into(),
    };
    assert_eq!(named(connected.clone(), |_| unreachable!()), connected);
}

#[test]
fn reports_reach_the_native_side_by_command_with_camel_case_fields() {
    let report = Report::Ended {
        call_id: "c".into(),
        reason: EndReason::AnsweredElsewhere,
    };
    assert_eq!(report.command(), "reportEnded");
    assert_eq!(
        serde_json::to_value(&report).unwrap(),
        serde_json::json!({"type": "ended", "callId": "c", "reason": "answeredElsewhere"})
    );
    let speaker = Report::Speaker {
        call_id: "c".into(),
        speaker: true,
    };
    assert_eq!(speaker.command(), "setSpeaker");
    assert_eq!(speaker.call_id(), "c");
    let event: SystemEvent =
        serde_json::from_str(r#"{"type":"route","callId":"c","route":"bluetooth"}"#).unwrap();
    assert_eq!(
        event,
        SystemEvent::Route {
            call_id: "c".into(),
            route: AudioRoute::Bluetooth
        }
    );
}

#[test]
fn the_system_holds_a_call_from_the_report_it_took_until_the_call_ends() {
    let incoming = |id: &str| Report::Incoming {
        call_id: id.into(),
        caller: PEER.into(),
        video: false,
    };
    let outgoing = |id: &str| Report::Outgoing {
        call_id: id.into(),
        callee: PEER.into(),
        video: true,
    };
    let ended = |id: &str| Report::Ended {
        call_id: id.into(),
        reason: EndReason::RemoteEnded,
    };
    let mut taken = Taken::default();
    assert!(!taken.any());
    // Refused (Do Not Disturb): the app's own screen rings alone, and nothing keeps the app running.
    assert!(!taken.after(&incoming("a"), false));
    assert!(!taken.after(&ended("a"), true));
    // Rings in CallKit, is answered, connects: held throughout.
    assert!(taken.after(&incoming("b"), true));
    assert!(taken.after(
        &Report::Answered {
            call_id: "b".into()
        },
        true
    ));
    assert!(taken.after(
        &Report::Connected {
            call_id: "b".into()
        },
        true
    ));
    // A second account's outgoing call, then the first ends: still one.
    assert!(taken.after(&outgoing("c"), true));
    assert!(taken.after(&ended("b"), true));
    assert!(!taken.after(&ended("c"), false));
    // An end of a call the system never held changes nothing.
    assert!(!taken.after(&ended("z"), true));
}
