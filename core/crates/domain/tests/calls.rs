// SPDX-License-Identifier: AGPL-3.0-only
// The behaviours of Pika's rust/src/core/call_control.rs (MIT, dd226e2) between installations of this app, and those
// docs/calls.md adds: glare, expiry, media signals, and call signals kept out of the chat.
//! Calls between two (and three) installations of the back end over a relay on this machine. See
//! docs/two-client-tests.md and docs/calls.md.

use cgka_traits::GroupId;
use marmot_app::{AppMessageQuery, ConversationOpenQuery, ConversationOpenTarget};
use pc_domain::{
    calls::line::{CallLine, CallOutcome},
    calls::{
        Call, CallDirection, CallProblem, CallService, CallSignal, CallState, Candidate,
        history::{CallLogEntry, CallLogOutcome, CallLogQuery},
        signal::{Body, Signal, now_ms},
    },
    conversation::{ConversationDiff, ConversationWindowUpdate},
};
use pc_marmot::{error::CommandError, subscriptions::OpenError};
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario, wait_until};

fn calls_of(client: &Client) -> CallService {
    CallService::start(client.owner().clone(), client.account(), client.account())
}

fn hex(group: &GroupId) -> String {
    hex::encode(group.as_slice())
}

/// The one call `service` has with this id, once it is in `state`.
async fn wait_for(service: &CallService, call_id: &str, state: CallState) -> Call {
    let find = || {
        service
            .calls()
            .calls
            .into_iter()
            .find(|call| call.call_id == call_id)
    };
    wait_until("the call reaches the state", || {
        find().is_some_and(|call| call.state == state)
    })
    .await;
    find().expect("the call")
}

/// The call that rings at `service`, once one does.
async fn ringing(service: &CallService) -> Call {
    wait_until("a call rings", || {
        service
            .calls()
            .calls
            .iter()
            .any(|call| call.state == CallState::Ringing)
    })
    .await;
    service
        .calls()
        .calls
        .into_iter()
        .find(|call| call.state == CallState::Ringing)
        .expect("a ringing call")
}

fn ended(reason: &str) -> CallState {
    CallState::Ended {
        reason: reason.to_owned(),
    }
}

fn refusal(result: Result<impl Sized, OpenError>) -> CallProblem {
    match result {
        Err(OpenError::Command(CommandError::Call { problem })) => problem,
        Err(other) => panic!("another error: {other:?}"),
        Ok(_) => panic!("not refused"),
    }
}

/// The call signals of the chat stored at `client`, as MDK keeps them.
fn signals(client: &Client, group: &GroupId) -> Vec<Signal> {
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
        .collect()
}

/// Sends a call signal by hand, as another app would.
async fn send_raw(client: &Client, group: &GroupId, signal: &Signal) {
    client
        .lease()
        .runtime
        .send_custom_event(client.account(), group, 10, Vec::new(), signal.to_json())
        .await
        .expect("send the signal");
}

/// The ids of the rows the app's conversation window shows.
async fn window_rows(client: &Client, group: &GroupId) -> Vec<String> {
    window(client, group).await.order
}

/// The lines of calls that are over, in the app's conversation window (#997).
async fn window_call_lines(client: &Client, group: &GroupId) -> Vec<CallLine> {
    window(client, group)
        .await
        .upserts
        .into_iter()
        .filter_map(|message| message.call)
        .collect()
}

async fn window(client: &Client, group: &GroupId) -> ConversationWindowUpdate {
    let window = client
        .lease()
        .runtime
        .open_conversation_window(
            client.account(),
            group,
            ConversationOpenQuery {
                target: ConversationOpenTarget::Latest,
                limit: 50,
            },
        )
        .await
        .expect("open the window");
    ConversationDiff::default().update(window.snapshot.clone())
}

fn candidate(text: &str) -> Candidate {
    Candidate {
        mid: "0".into(),
        mline: 0,
        candidate: text.into(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_is_invited_accepted_negotiated_and_hung_up_and_never_shows_in_the_chat() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        alice.send(&group, "Hello Bob").await;
        let hello = bob.receive(&alice, &group, "Hello Bob").await;
        let (alice_calls, bob_calls) = (calls_of(&alice), calls_of(&bob));
        let unread_before = bob.chat(&group).expect("Bob's chat").unread_count;
        // Nostr times are whole seconds and MDK breaks a tie by event id: the call starts in a later second than the
        // message, so that the message comes first in the window below whatever the ids.
        tokio::time::sleep(std::time::Duration::from_millis(1_100)).await;

        let call = alice_calls
            .start_call(&hex(&group).to_uppercase(), true)
            .await
            .expect("start the call");
        assert_eq!(call.state, CallState::Offering);
        assert_eq!(call.peer_account_id_hex, bob.account());
        let incoming = ringing(&bob_calls).await;
        assert_eq!(incoming.call_id, call.call_id);
        assert_eq!(incoming.direction, CallDirection::Incoming);
        assert_eq!(incoming.peer_account_id_hex, alice.account());
        assert!(incoming.video);
        assert_eq!(
            refusal(alice_calls.start_call(&hex(&group), false).await),
            CallProblem::Busy
        );

        bob_calls.accept_call(&call.call_id).await.expect("accept");
        wait_for(&alice_calls, &call.call_id, CallState::Connecting).await;
        let offer = CallSignal::Offer {
            to: None,
            sdp: "v=0 offer".into(),
            candidates: vec![candidate("candidate:1")],
        };
        alice_calls
            .send_call_signal(&call.call_id, offer)
            .await
            .expect("offer");
        let remote = |calls: &CallService| calls.calls().calls[0].participants[0].remote.clone();
        wait_until("the offer arrives", || {
            remote(&bob_calls).sdp.as_deref() == Some("v=0 offer")
        })
        .await;
        assert_eq!(remote(&bob_calls).candidates, [candidate("candidate:1")]);
        let answer = CallSignal::Answer {
            to: None,
            sdp: "v=0 answer".into(),
            candidates: vec![candidate("candidate:2")],
        };
        bob_calls
            .send_call_signal(&call.call_id, answer)
            .await
            .expect("answer");
        let late = CallSignal::Candidates {
            to: None,
            candidates: vec![candidate("candidate:3")],
        };
        bob_calls
            .send_call_signal(&call.call_id, late.clone())
            .await
            .expect("late candidates");
        assert_eq!(
            refusal(bob_calls.send_call_signal(&call.call_id, late).await),
            CallProblem::WrongState
        );
        wait_until("the answer and the late candidates arrive", || {
            remote(&alice_calls).candidates.len() == 2
        })
        .await;
        assert_eq!(remote(&alice_calls).sdp.as_deref(), Some("v=0 answer"));

        alice_calls.end_call(&call.call_id).await.expect("hang up");
        assert_eq!(alice_calls.calls().calls[0].state, ended("user_hangup"));
        wait_for(&bob_calls, &call.call_id, ended("user_hangup")).await;

        // Six signals went: invite, accept, offer, answer, candidates, end. None is a row of the chat, its preview or
        // unread; the call that is over is one line, at its end (#997).
        wait_until("every signal is stored", || {
            signals(&bob, &group).len() == 6
        })
        .await;
        let types: Vec<&str> = signals(&bob, &group)
            .iter()
            .map(|signal| signal.body.message_type())
            .collect();
        for wanted in [
            "call.invite",
            "call.accept",
            "call.offer",
            "call.answer",
            "call.candidates",
            "call.end",
        ] {
            assert!(types.contains(&wanted), "{wanted} in {types:?}");
        }
        for client in [&alice, &bob] {
            let rows = window_rows(client, &group).await;
            assert_eq!(rows.len(), 2, "the message and the call's line: {rows:?}");
            assert_eq!(rows[0], hello);
            let lines = window_call_lines(client, &group).await;
            assert_eq!(lines.len(), 1);
            let line = &lines[0];
            assert_eq!(line.call_id, call.call_id);
            assert_eq!(line.caller, alice.account().to_ascii_lowercase());
            assert!(line.video);
            assert_eq!(line.outcome, CallOutcome::Answered);
            assert!(line.duration_secs.is_some());
            let row = client.chat(&group).expect("the chat");
            let preview = row.last_message.expect("a preview");
            assert_eq!((preview.kind, preview.plaintext.as_str()), (9, "Hello Bob"));
        }
        assert_eq!(
            bob.chat(&group).expect("Bob's chat").unread_count,
            unread_before
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_the_caller_stops_before_it_is_taken_is_missed_once_and_a_declined_one_is_not() {
    use pc_domain::calls::missed::{MissedCall, MissedCalls};
    use std::sync::{Arc, Mutex};
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let (alice_calls, bob_calls) = (calls_of(&alice), calls_of(&bob));
        // Bob's calls followed from their start, as the missed-call notification follows them (calls/notice.rs).
        let missed: Arc<Mutex<Vec<MissedCall>>> = Arc::default();
        let following = tokio::spawn({
            let (missed, mut changes) = (Arc::clone(&missed), bob_calls.changes());
            async move {
                let mut follower = MissedCalls::default();
                loop {
                    let found = follower.follow(&changes.borrow_and_update().clone());
                    missed.lock().unwrap().extend(found);
                    if changes.changed().await.is_err() {
                        return;
                    }
                }
            }
        });
        let declined = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("start");
        ringing(&bob_calls).await;
        bob_calls
            .decline_call(&declined.call_id)
            .await
            .expect("decline");
        wait_for(&alice_calls, &declined.call_id, ended("declined")).await;
        let stopped = alice_calls
            .start_call(&hex(&group), true)
            .await
            .expect("start");
        wait_for(&bob_calls, &stopped.call_id, CallState::Ringing).await;
        alice_calls.end_call(&stopped.call_id).await.expect("end");
        wait_for(&bob_calls, &stopped.call_id, ended("user_hangup")).await;
        wait_until("the stopped call is missed", || {
            !missed.lock().unwrap().is_empty()
        })
        .await;
        let told = missed.lock().unwrap().clone();
        assert_eq!(told.len(), 1, "only the stopped call: {told:?}");
        assert_eq!(told[0].call_id, stopped.call_id);
        assert_eq!(told[0].group_id_hex, hex(&group));
        assert_eq!(
            told[0].peer_account_id_hex,
            alice.account().to_ascii_lowercase()
        );
        assert!(told[0].video);
        following.abort();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_declined_call_ends_on_both_sides() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let (alice_calls, bob_calls) = (calls_of(&alice), calls_of(&bob));
        let call = alice_calls
            .start_call(&hex(&group), false)
            .await
            .expect("start");
        ringing(&bob_calls).await;
        bob_calls
            .decline_call(&call.call_id)
            .await
            .expect("decline");
        assert_eq!(bob_calls.calls().calls[0].state, ended("declined"));
        wait_for(&alice_calls, &call.call_id, ended("declined")).await;
        assert_eq!(
            refusal(bob_calls.accept_call(&call.call_id).await),
            CallProblem::NotFound
        );
        // Each side's chat has the line of the declined call (#997).
        for client in [&alice, &bob] {
            wait_until("both signals are stored", || {
                signals(client, &group).len() == 2
            })
            .await;
            let lines = window_call_lines(client, &group).await;
            assert_eq!(lines.len(), 1);
            assert_eq!(lines[0].outcome, CallOutcome::Declined);
            assert_eq!(lines[0].caller, alice.account().to_ascii_lowercase());
            assert!(!lines[0].video);
            assert_eq!(lines[0].duration_secs, None);
        }
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_caller_hears_busy_from_someone_in_another_call() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let alice_bob = group_of_two(&alice, &bob).await;
        let carol_bob = group_of_two(&carol, &bob).await;
        let (alice_calls, bob_calls, carol_calls) =
            (calls_of(&alice), calls_of(&bob), calls_of(&carol));
        let first = alice_calls
            .start_call(&hex(&alice_bob), false)
            .await
            .expect("start");
        ringing(&bob_calls).await;
        bob_calls.accept_call(&first.call_id).await.expect("accept");

        let second = carol_calls
            .start_call(&hex(&carol_bob), false)
            .await
            .expect("start");
        wait_for(&carol_calls, &second.call_id, ended("busy")).await;
        // Nothing rang at Bob, and his call goes on.
        assert_eq!(bob_calls.calls().calls.len(), 1);
        assert_eq!(bob_calls.calls().calls[0].state, CallState::Connecting);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn when_both_call_each_other_at_once_one_call_connects() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let (alice_calls, bob_calls) = (calls_of(&alice), calls_of(&bob));
        let chat = hex(&group);
        let (from_alice, from_bob) = tokio::join!(
            alice_calls.start_call(&chat, false),
            bob_calls.start_call(&chat, false)
        );
        let (from_alice, from_bob) = (
            from_alice.expect("Alice calls"),
            from_bob.expect("Bob calls"),
        );
        let (kept, gave_way) = if from_alice.call_id < from_bob.call_id {
            (from_alice.call_id, from_bob.call_id)
        } else {
            (from_bob.call_id, from_alice.call_id)
        };
        for service in [&alice_calls, &bob_calls] {
            wait_for(service, &kept, CallState::Connecting).await;
            let live: Vec<_> = service
                .calls()
                .calls
                .into_iter()
                .filter(|call| !matches!(call.state, CallState::Ended { .. }))
                .collect();
            assert_eq!(live.len(), 1, "one call goes on");
        }
        let at_its_caller = [&alice_calls, &bob_calls]
            .into_iter()
            .find_map(|service| {
                service.calls().calls.into_iter().find(|call| {
                    call.call_id == gave_way && call.direction == CallDirection::Outgoing
                })
            })
            .expect("the call that gave way");
        assert_eq!(at_its_caller.state, ended("glare"));
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_call_in_a_group_of_three_rings_both_others() {
    // Since the mesh (#1013) a group calls too; tests/call_mesh.rs connects such calls.
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let group = alice.create_group("Three", &[&bob, &carol]).await;
        bob.accept_invite(&group).await;
        carol.accept_invite(&group).await;
        let (alice_calls, carol_calls, bob_calls) =
            (calls_of(&alice), calls_of(&carol), calls_of(&bob));
        let call = bob_calls
            .start_call(&hex(&group), false)
            .await
            .expect("a group call");
        assert!(call.group);
        for service in [&alice_calls, &carol_calls] {
            let rings = ringing(service).await;
            assert_eq!(rings.call_id, call.call_id);
            assert!(rings.group);
            assert_eq!(rings.peer_account_id_hex, bob.account(), "who rang");
        }
        // Nobody is refused: no `unsupported_group` goes out any more.
        assert!(
            signals(&bob, &group)
                .iter()
                .all(|signal| !matches!(signal.body, Body::Reject { .. }))
        );
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_expired_invite_never_rings_and_a_fresh_one_does() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let bob_calls = calls_of(&bob);
        let old = Signal {
            call_id: "old".into(),
            ts_ms: now_ms() - 120_000,
            body: Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        };
        send_raw(&alice, &group, &old).await;
        let fresh = Signal {
            call_id: "fresh".into(),
            ts_ms: now_ms(),
            body: Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        };
        send_raw(&alice, &group, &fresh).await;
        let rings = ringing(&bob_calls).await;
        assert_eq!(rings.call_id, "fresh");
        wait_until("both invites are stored", || {
            signals(&bob, &group).len() == 2
        })
        .await;
        assert!(
            bob_calls
                .calls()
                .calls
                .iter()
                .all(|call| call.call_id != "old")
        );
    })
    .await;
}

/// The call log of `service` once it has `count` rows.
async fn log_of(service: &CallService, query: CallLogQuery, count: usize) -> Vec<CallLogEntry> {
    let mut rows = Vec::new();
    for _ in 0..200 {
        rows = service
            .log_page(query.clone())
            .await
            .expect("read the log")
            .entries;
        if rows.len() == count {
            return rows;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("the log never had {count} rows, but {}", rows.len());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_call_log_reads_every_chats_calls_from_the_stored_signals() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let carol = Client::with_account(&relay).await;
        let with_bob = group_of_two(&alice, &bob).await;
        let with_carol = group_of_two(&carol, &alice).await;
        let (alice_calls, bob_calls, carol_calls) =
            (calls_of(&alice), calls_of(&bob), calls_of(&carol));
        let alice_log = alice_calls.log_changes();
        let bob_log = bob_calls.log_changes();

        // Alice calls Bob with video; he takes it, and she hangs up.
        let answered = alice_calls
            .start_call(&hex(&with_bob), true)
            .await
            .expect("call Bob");
        ringing(&bob_calls).await;
        bob_calls
            .accept_call(&answered.call_id)
            .await
            .expect("accept");
        wait_for(&alice_calls, &answered.call_id, CallState::Connecting).await;
        alice_calls
            .end_call(&answered.call_id)
            .await
            .expect("hang up");
        wait_for(&bob_calls, &answered.call_id, ended("user_hangup")).await;
        // Carol calls Alice in their chat and stops before Alice takes it.
        let missed = carol_calls
            .start_call(&hex(&with_carol), false)
            .await
            .expect("call Alice");
        ringing(&alice_calls).await;
        carol_calls.end_call(&missed.call_id).await.expect("stop");
        wait_for(&alice_calls, &missed.call_id, ended("user_hangup")).await;

        let rows = log_of(&alice_calls, CallLogQuery::default(), 2).await;
        let ids: Vec<&str> = rows.iter().map(|row| row.call_id.as_str()).collect();
        assert_eq!(ids, [missed.call_id.as_str(), answered.call_id.as_str()]);
        let (newest, oldest) = (&rows[0], &rows[1]);
        assert_eq!(newest.group_id_hex, hex(&with_carol));
        assert_eq!(newest.direction, CallDirection::Incoming);
        assert_eq!(newest.outcome, CallLogOutcome::Missed);
        assert_eq!(newest.peer_account_id_hex.as_deref(), Some(carol.account()));
        assert!(!newest.video);
        assert_eq!(oldest.group_id_hex, hex(&with_bob));
        assert_eq!(oldest.direction, CallDirection::Outgoing);
        assert_eq!(oldest.outcome, CallLogOutcome::Answered);
        assert_eq!(oldest.peer_account_id_hex.as_deref(), Some(bob.account()));
        assert!(oldest.video);
        assert!(oldest.duration_secs.is_some());
        assert_eq!(oldest.started_at_ms, answered.invited_at_ms);

        let missed_only = CallLogQuery {
            missed_only: true,
            ..CallLogQuery::default()
        };
        let only = log_of(&alice_calls, missed_only, 1).await;
        assert_eq!(only[0].call_id, missed.call_id);
        let one_chat = CallLogQuery {
            group_id_hex: Some(hex(&with_bob).to_uppercase()),
            ..CallLogQuery::default()
        };
        let one_chat = log_of(&alice_calls, one_chat, 1).await;
        assert_eq!(one_chat[0].call_id, answered.call_id);
        let first = CallLogQuery {
            limit: Some(1),
            ..CallLogQuery::default()
        };
        let page = alice_calls.log_page(first).await.expect("a page");
        assert_eq!(page.entries[0].call_id, missed.call_id);
        let rest = CallLogQuery {
            after: page.next,
            ..CallLogQuery::default()
        };
        assert_eq!(
            log_of(&alice_calls, rest, 1).await[0].call_id,
            answered.call_id
        );

        // Bob's side of the same call: incoming, taken.
        let bobs = log_of(&bob_calls, CallLogQuery::default(), 1).await;
        assert_eq!(bobs[0].direction, CallDirection::Incoming);
        assert_eq!(bobs[0].outcome, CallLogOutcome::Answered);
        assert_eq!(
            bobs[0].peer_account_id_hex.as_deref(),
            Some(alice.account())
        );

        // An invite too old to ring is still a missed call of the log, and the log says it changed.
        let before = *bob_log.borrow();
        let old = Signal {
            call_id: "old".into(),
            ts_ms: now_ms() - 120_000,
            body: Body::Invite {
                video: false,
                group: false,
                in_call: Vec::new(),
            },
        };
        send_raw(&alice, &with_bob, &old).await;
        wait_until("Bob's log changes", || *bob_log.borrow() > before).await;
        let bobs = log_of(&bob_calls, CallLogQuery::default(), 2).await;
        assert_eq!(bobs[1].call_id, "old");
        assert_eq!(bobs[1].outcome, CallLogOutcome::Missed);
        assert!(
            bob_calls
                .calls()
                .calls
                .iter()
                .all(|call| call.call_id != "old")
        );
        // Signals sent from here and received both count on Alice's side: invite, end, and Bob's accept and Carol's
        // invite and end.
        assert!(*alice_log.borrow() >= 4);
    })
    .await;
}

/// The system's side of a call as the commands ask it, scripted: what its microphone answers, and how often it was
/// asked.
#[derive(Default)]
struct Screen {
    microphone: std::sync::Mutex<Option<bool>>,
    asked: std::sync::atomic::AtomicUsize,
}

#[async_trait::async_trait]
impl pc_domain::ports::CallScreen for Screen {
    async fn ask_microphone(&self) -> Option<bool> {
        self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        *self.microphone.lock().expect("microphone")
    }

    fn open_screen_access_settings(&self) -> bool {
        true
    }
}

/// The commands, with the system's side of a call scripted: a refused microphone places and takes no call.
#[tokio::test(flavor = "multi_thread")]
async fn the_commands_ask_the_system_for_the_microphone() {
    use std::sync::{Arc, atomic::Ordering};

    use pc_domain::{
        Core,
        api::{app::AppInfo, calls as commands, subscriptions::activate_account_scope},
        ports::CoreEvent,
    };

    /// A client's core with a scripted system, its account active.
    async fn core_of(
        client: &Client,
        screen: &Arc<Screen>,
    ) -> (Core, pc_domain::api::calls::U64Text) {
        let about = AppInfo {
            version: "1.0.0".into(),
            mdk_version: "1.0.0".into(),
            mdk_commit: "0000000".into(),
        };
        let core = Core::builder(client.owner().clone(), about, Arc::new(|_: CoreEvent| {}))
            .call_screen(screen.clone())
            .build();
        let scope = activate_account_scope(&core, client.account().to_owned())
            .await
            .expect("the account's scope");
        (core, scope.scope_id)
    }

    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = hex(&group_of_two(&alice, &bob).await);
        let (alice_screen, bob_screen) = (Arc::new(Screen::default()), Arc::new(Screen::default()));
        let (alice_core, alice_scope) = core_of(&alice, &alice_screen).await;
        let (bob_core, bob_scope) = core_of(&bob, &bob_screen).await;
        let calls_of = |core: &Core, scope| {
            commands::service(scope, core.runtime(), core.session()).expect("the account's calls")
        };
        let (alice_calls, bob_calls) = (
            calls_of(&alice_core, alice_scope),
            calls_of(&bob_core, bob_scope),
        );
        assert!(commands::open_screen_access_settings(&alice_core));

        // Alice refused the microphone: no call is placed.
        *alice_screen.microphone.lock().expect("microphone") = Some(false);
        assert_eq!(
            refusal(commands::start_call(&alice_core, alice_scope, group.clone(), false).await),
            CallProblem::NoMicrophone
        );
        assert!(alice_calls.calls().calls.is_empty());

        // She allows it: the call is placed, and rings at Bob.
        *alice_screen.microphone.lock().expect("microphone") = Some(true);
        let call = commands::start_call(&alice_core, alice_scope, group.clone(), false)
            .await
            .expect("start the call");
        assert_eq!(call.state, CallState::Offering);
        assert_eq!(alice_screen.asked.load(Ordering::SeqCst), 2);
        let incoming = ringing(&bob_calls).await;

        // Bob refused the microphone: the call is not taken, and keeps ringing.
        *bob_screen.microphone.lock().expect("microphone") = Some(false);
        assert_eq!(
            refusal(commands::accept_call(&bob_core, bob_scope, incoming.call_id.clone()).await),
            CallProblem::NoMicrophone
        );
        assert_eq!(
            wait_for(&bob_calls, &call.call_id, CallState::Ringing)
                .await
                .call_id,
            call.call_id
        );
        // A system that asks by itself: the call is taken.
        *bob_screen.microphone.lock().expect("microphone") = None;
        commands::accept_call(&bob_core, bob_scope, incoming.call_id.clone())
            .await
            .expect("take the call");
        wait_for(&alice_calls, &call.call_id, CallState::Connecting).await;

        // A computer's core holds no call for a system's screen: its loudspeaker is nobody's, and the command goes
        // through for a call that is live.
        commands::set_call_speaker(&alice_core, alice_scope, call.call_id.clone(), true)
            .await
            .expect("the loudspeaker");
        assert!(!*alice_core.phone_calls().held().borrow());
        commands::end_call(&alice_core, alice_scope, call.call_id.clone())
            .await
            .expect("hang up");
        assert_eq!(
            refusal(
                commands::set_call_speaker(&alice_core, alice_scope, call.call_id.clone(), false)
                    .await
            ),
            CallProblem::NotFound
        );
    })
    .await;
}

/// A phone's own call screen, scripted, with the core it belongs to: what the system was told, and what the page was
/// told of a call's sound. The calls run on the scripted media engine, on which a call connects by itself: the build's
/// own needs a microphone, and a call whose media fails is ended (`calls::system`).
mod phone {
    use std::sync::{Arc, Mutex};

    use pc_domain::{
        Core,
        api::{
            app::AppInfo,
            calls::{self as commands, U64Text},
            subscriptions::{activate_account_scope, deactivate_account_scope},
        },
        calls::{
            MediaEngine,
            fake_media::FakeMedia,
            system::{AudioRoute, CallAudio, EndReason, Report, SystemEvent},
        },
        ports::{CoreEvent, call_screen::testing::Scripted},
    };

    use super::*;

    struct Phone {
        core: Core,
        scope: U64Text,
        screen: Arc<Scripted>,
        audio: Arc<Mutex<Vec<CallAudio>>>,
    }

    impl Phone {
        /// A client's core on a phone, started, its account active, its calls on `engine`.
        async fn of(client: &Client, engine: Arc<dyn MediaEngine>) -> Self {
            let about = AppInfo {
                version: "1.0.0".into(),
                mdk_version: "1.0.0".into(),
                mdk_commit: "0000000".into(),
            };
            let (screen, audio) = (
                Arc::new(Scripted::default()),
                Arc::new(Mutex::new(Vec::new())),
            );
            let heard = Arc::clone(&audio);
            let events = Arc::new(move |event: CoreEvent| {
                if let CoreEvent::CallAudioChanged(changed) = event {
                    heard.lock().expect("audio").push(changed.audio);
                }
            });
            let core = Core::builder(client.owner().clone(), about, events)
                .phone_call_screen(screen.clone())
                .media_engine(engine)
                .build();
            core.start();
            let scope = activate_account_scope(&core, client.account().to_owned())
                .await
                .expect("the account's scope")
                .scope_id;
            Self {
                core,
                scope,
                screen,
                audio,
            }
        }

        fn calls(&self) -> std::sync::Arc<CallService> {
            commands::service(self.scope, self.core.runtime(), self.core.session())
                .expect("the account's calls")
        }

        /// What the system was told so far.
        fn told(&self) -> Vec<Report> {
            self.screen.told()
        }

        /// Once the system was told `count` things: all of them.
        async fn told_at_least(&self, count: usize) -> Vec<Report> {
            wait_until("the system is told", || self.told().len() >= count).await;
            self.told()
        }

        /// Whether the system holds a call, once it says `held`.
        async fn holds(&self, held: bool) {
            let follows = self.core.phone_calls().held();
            wait_until("the system holds or lets go", || *follows.borrow() == held).await;
        }

        /// The user does something on the system's screen, once the core listens to it.
        async fn does(&self, event: SystemEvent) {
            wait_until("the core listens to the system's screen", || {
                self.screen.heard.lock().expect("heard").is_some()
            })
            .await;
            assert!(self.screen.tell(event));
        }

        fn audio(&self) -> Vec<CallAudio> {
            self.audio.lock().expect("audio").clone()
        }
    }

    /// Whether `name` is how the system's screen may name `peer` at `client`: by the name this device knows them by,
    /// or by a short npub while it knows none yet. Never by their key.
    async fn names(name: &str, client: &Client, peer: &Client) -> bool {
        let known =
            pc_domain::calls::notice::known_name(client.owner(), client.account(), peer.account())
                .await;
        let short_npub = name.starts_with("npub1") && name.contains('…') && name.len() < 30;
        name != peer.account() && (known.as_deref() == Some(name) || short_npub)
    }

    /// From the first signal to the end: the system hears of a call as it is placed and as it rings, its Answer takes
    /// the call, its Mute and its routes reach the call and the page, the app's Mute and Speaker reach the system, and
    /// its End ends the call on both sides.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_phone_s_call_screen_is_told_of_a_call_from_its_start_and_its_buttons_reach_the_call()
    {
        scenario(async {
            let relay = TestRelay::start().await;
            let alice = Client::with_account(&relay).await;
            let bob = Client::with_account(&relay).await;
            let group = hex(&group_of_two(&alice, &bob).await);
            let network = FakeMedia::network();
            let (alice_phone, bob_phone) = (
                Phone::of(&alice, network.engine()).await,
                Phone::of(&bob, network.engine()).await,
            );
            let (alice_calls, bob_calls) = (alice_phone.calls(), bob_phone.calls());
            assert!(!*alice_phone.core.phone_calls().held().borrow());

            // Alice calls: her system's call list has the call, and Bob's phone rings on the system's screen.
            let call =
                commands::start_call(&alice_phone.core, alice_phone.scope, group.clone(), false)
                    .await
                    .expect("start the call");
            let id = call.call_id.clone();
            let told = alice_phone.told_at_least(1).await;
            let [
                Report::Outgoing {
                    call_id,
                    callee,
                    video: false,
                },
            ] = told.as_slice()
            else {
                panic!("not one outgoing call: {told:?}");
            };
            assert_eq!(call_id, &id);
            assert!(names(callee, &alice, &bob).await, "{callee}");
            alice_phone.holds(true).await;

            let told = bob_phone.told_at_least(1).await;
            let [
                Report::Incoming {
                    call_id,
                    caller,
                    video: false,
                },
            ] = told.as_slice()
            else {
                panic!("not one incoming call: {told:?}");
            };
            assert_eq!(call_id, &id);
            assert!(names(caller, &bob, &alice).await, "{caller}");
            bob_phone.holds(true).await;

            // Answer on Bob's lock screen: the call is taken on both sides. His system hears that the call it rang was
            // answered, hers that the media is on its way, and both that it is up.
            bob_phone
                .does(SystemEvent::Answer {
                    call_id: id.clone(),
                })
                .await;
            wait_for(&bob_calls, &id, CallState::Connecting).await;
            wait_for(&alice_calls, &id, CallState::Connecting).await;
            let connected = Report::Connected {
                call_id: id.clone(),
            };
            assert_eq!(
                bob_phone.told_at_least(3).await[1..],
                [
                    Report::Answered {
                        call_id: id.clone()
                    },
                    connected.clone()
                ]
            );
            assert_eq!(
                alice_phone.told_at_least(3).await[1..],
                [
                    Report::Connecting {
                        call_id: id.clone()
                    },
                    connected
                ]
            );

            // The app's Speaker is the system's to do, and the system answers with the route it took: the page hears.
            commands::set_call_speaker(&alice_phone.core, alice_phone.scope, id.clone(), true)
                .await
                .expect("the loudspeaker");
            assert_eq!(
                alice_phone.told_at_least(4).await[3],
                Report::Speaker {
                    call_id: id.clone(),
                    speaker: true
                }
            );
            alice_phone
                .does(SystemEvent::Route {
                    call_id: id.clone(),
                    route: AudioRoute::Speaker,
                })
                .await;
            assert_eq!(
                alice_phone.audio(),
                [CallAudio {
                    call_id: id.clone(),
                    route: AudioRoute::Speaker,
                    muted: false
                }]
            );

            // The app's Mute shows on the system's screen.
            commands::set_call_muted(&alice_phone.core, alice_phone.scope, id.clone(), true)
                .await
                .expect("mute");
            assert_eq!(
                alice_phone.told_at_least(5).await[4],
                Report::Muted {
                    call_id: id.clone(),
                    muted: true
                }
            );

            // Mute on Bob's system screen: his microphone is off in the call, the page hears, and the system is not
            // told what it said itself.
            bob_phone
                .does(SystemEvent::Muted {
                    call_id: id.clone(),
                    muted: true,
                })
                .await;
            let mut muted = bob_calls.muted_changes();
            wait_until("the call is muted", || {
                muted.borrow_and_update().as_deref() == Some(id.as_str())
            })
            .await;
            assert_eq!(
                bob_phone.audio(),
                [CallAudio {
                    call_id: id.clone(),
                    route: AudioRoute::Earpiece,
                    muted: true
                }]
            );

            // End on Bob's system screen: the call is over on both sides, and neither system holds it.
            bob_phone
                .does(SystemEvent::End {
                    call_id: id.clone(),
                })
                .await;
            let over = Report::Ended {
                call_id: id.clone(),
                reason: EndReason::RemoteEnded,
            };
            // Bob's system was told nothing of the mute it did itself: the end comes right after the connection.
            let told = bob_phone.told_at_least(4).await;
            assert_eq!((told.len(), &told[3]), (4, &over));
            let told = alice_phone.told_at_least(6).await;
            assert_eq!((told.len(), &told[5]), (6, &over));
            alice_phone.holds(false).await;
            bob_phone.holds(false).await;

            // Of a call that is over the system hears nothing.
            assert_eq!(
                refusal(
                    commands::set_call_speaker(&alice_phone.core, alice_phone.scope, id, false)
                        .await
                ),
                CallProblem::NotFound
            );
            assert_eq!(alice_phone.told().len(), 6);
        })
        .await;
    }

    /// A system that takes no call (Do Not Disturb) holds none, and the app rings alone. With "Notify me about calls"
    /// off the system is not asked to ring, and a call taken in the app goes in as one placed here. Calls the system
    /// holds end there when the account's scope does.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_refused_call_a_quiet_account_and_the_end_of_a_scope() {
        scenario(async {
            let relay = TestRelay::start().await;
            let alice = Client::with_account(&relay).await;
            let bob = Client::with_account(&relay).await;
            let group = hex(&group_of_two(&alice, &bob).await);
            let network = FakeMedia::network();
            let (alice_phone, bob_phone) = (
                Phone::of(&alice, network.engine()).await,
                Phone::of(&bob, network.engine()).await,
            );
            let (alice_calls, bob_calls) = (alice_phone.calls(), bob_phone.calls());

            // Bob's phone refuses the call: it rings in the app, and the system holds nothing.
            *bob_phone.screen.refuses.lock().expect("refuses") = true;
            let first =
                commands::start_call(&alice_phone.core, alice_phone.scope, group.clone(), false)
                    .await
                    .expect("start the call")
                    .call_id;
            assert_eq!(ringing(&bob_calls).await.call_id, first);
            let told = bob_phone.told_at_least(1).await;
            assert!(matches!(&told[0], Report::Incoming { call_id, .. } if call_id == &first));
            commands::end_call(&alice_phone.core, alice_phone.scope, first.clone())
                .await
                .expect("hang up");
            // The end is told all the same, and comes after the refusal: the system never held the call.
            assert_eq!(
                bob_phone.told_at_least(2).await[1],
                Report::Ended {
                    call_id: first.clone(),
                    reason: EndReason::RemoteEnded
                }
            );
            assert!(!*bob_phone.core.phone_calls().held().borrow());
            alice_phone.holds(false).await;

            // Bob turns "Notify me about calls" off: the next call rings in the app only.
            *bob_phone.screen.refuses.lock().expect("refuses") = false;
            pc_domain::notify::state::store(bob.owner())
                .expect("the device's choices")
                .set_call_notifications(bob.account(), false)
                .expect("write the choice");
            let second =
                commands::start_call(&alice_phone.core, alice_phone.scope, group.clone(), false)
                    .await
                    .expect("start the call")
                    .call_id;
            wait_for(&bob_calls, &second, CallState::Ringing).await;
            assert_eq!(bob_phone.told().len(), 2);
            // Taken in the app: the system gets it as a call placed here, for its sound, and never rings.
            commands::accept_call(&bob_phone.core, bob_phone.scope, second.clone())
                .await
                .expect("take the call");
            let told = bob_phone.told_at_least(5).await;
            assert!(matches!(&told[2], Report::Outgoing { call_id, .. } if call_id == &second));
            assert_eq!(
                told[3..],
                [
                    Report::Connecting {
                        call_id: second.clone()
                    },
                    Report::Connected {
                        call_id: second.clone()
                    }
                ]
            );
            bob_phone.holds(true).await;
            wait_for(&alice_calls, &second, CallState::Connecting).await;

            // Bob's account goes: what the system holds of its calls ends there.
            deactivate_account_scope(&bob_phone.core)
                .await
                .expect("leave the scope");
            assert_eq!(
                bob_phone.told_at_least(6).await[5],
                Report::Ended {
                    call_id: second,
                    reason: EndReason::Failed
                }
            );
            bob_phone.holds(false).await;
        })
        .await;
    }
}

/// A computer's core, its window in front or behind, and the notifications it gives its page to word.
mod computer {
    use std::sync::{Arc, Mutex};

    use pc_domain::{
        Core,
        api::{
            app::AppInfo, calls as commands, notifications::set_notification_preview_mode,
            people::set_nickname, subscriptions::activate_account_scope,
        },
        calls::fake_media::FakeMedia,
        notify::NotificationPreviewMode,
        ports::{CoreEvent, desktop::testing::Scripted},
    };

    use super::*;

    /// A call that rings while the window is not in front is told by the system, once, under the id its missed call
    /// gets: at once when it starts ringing behind the window, else when the window goes behind while it rings. The
    /// preview mode decides whether it names the caller, who is named as the account named them; with "Notify me
    /// about calls" off nothing is told. The page words it and decides nothing.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_call_that_rings_while_the_window_is_not_in_front_is_told_once() {
        scenario(async {
            let relay = TestRelay::start().await;
            let alice = Client::with_account(&relay).await;
            let bob = Client::with_account(&relay).await;
            let group = hex(&group_of_two(&alice, &bob).await);
            let about = AppInfo {
                version: "1.0.0".into(),
                mdk_version: "1.0.0".into(),
                mdk_commit: "0000000".into(),
            };
            // What the page is given: the id, and the English of the title and the body.
            let due: Arc<Mutex<Vec<[String; 3]>>> = Arc::default();
            let heard = Arc::clone(&due);
            let events = Arc::new(move |event: CoreEvent| {
                if let CoreEvent::DesktopNotificationDue(due) = event {
                    let words = [due.identifier, due.title.english(), due.body.english()];
                    heard.lock().expect("due").push(words);
                }
            });
            let core = Core::builder(bob.owner().clone(), about, events)
                .desktop_shell(Arc::new(Scripted::default()))
                .media_engine(FakeMedia::network().engine())
                .build();
            core.start();
            let scope = activate_account_scope(&core, bob.account().to_owned())
                .await
                .expect("the account's scope")
                .scope_id;
            let bob_calls =
                commands::service(scope, core.runtime(), core.session()).expect("calls");
            let alice_calls = calls_of(&alice);
            let id_of = |call_id: &str| format!("call:{}:{call_id}", bob_calls.account().0);
            // The notices of calls that ring: a missed call's has other words.
            let rings = || -> Vec<[String; 3]> {
                let rang = |words: &&[String; 3]| {
                    words[2] == "Incoming call" || words[2].starts_with("peoples.chat ")
                };
                let due = due.lock().expect("due");
                due.iter().filter(rang).cloned().collect()
            };
            let said = |words: [&str; 3]| words.map(str::to_owned);

            // It rings with the window in front: nothing. The window goes behind while it rings: told, in the words
            // of a device that never chose what to show. In front and behind again: not again.
            core.focus_changed(true);
            let first = alice_calls
                .start_call(&group, false)
                .await
                .expect("start")
                .call_id;
            wait_for(&bob_calls, &first, CallState::Ringing).await;
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            assert_eq!(rings(), Vec::<[String; 3]>::new());
            core.focus_changed(false);
            wait_until("the ringing call is told", || rings().len() == 1).await;
            let generic = said([&id_of(&first), "peoples.chat", "Incoming call"]);
            assert_eq!(rings(), std::slice::from_ref(&generic));
            core.focus_changed(true);
            core.focus_changed(false);
            // Alice stops it: the missed call is told under the same id, and replaces it where the system can.
            alice_calls.end_call(&first).await.expect("end");
            let missed = said([&id_of(&first), "peoples.chat", "Missed call"]);
            wait_until("the missed call is told", || {
                due.lock().expect("due").contains(&missed)
            })
            .await;
            assert_eq!(rings(), std::slice::from_ref(&generic), "once");

            // The device shows who it is, and Bob named Alice: a call that starts ringing behind the window is told at
            // once, by that name.
            set_notification_preview_mode(&core, NotificationPreviewMode::SenderOnly)
                .await
                .expect("the choice");
            let named = set_nickname(
                &core,
                bob.account().to_owned(),
                alice.account().to_owned(),
                "Ali".to_owned(),
            );
            named.await.expect("the name");
            let second = alice_calls
                .start_call(&group, true)
                .await
                .expect("start")
                .call_id;
            wait_until("the second call is told", || rings().len() == 2).await;
            let by_name = said([&id_of(&second), "Ali", "peoples.chat video call"]);
            assert_eq!(rings()[1], by_name);
            alice_calls.end_call(&second).await.expect("end");
            wait_for(&bob_calls, &second, ended("user_hangup")).await;

            // "Notify me about calls" off: the next call rings in the app only. On again: the one after it is told.
            let choices = pc_domain::notify::state::store(bob.owner()).expect("the choices");
            choices
                .set_call_notifications(bob.account(), false)
                .expect("write the choice");
            let quiet = alice_calls
                .start_call(&group, false)
                .await
                .expect("start")
                .call_id;
            wait_for(&bob_calls, &quiet, CallState::Ringing).await;
            alice_calls.end_call(&quiet).await.expect("end");
            wait_for(&bob_calls, &quiet, ended("user_hangup")).await;
            choices
                .set_call_notifications(bob.account(), true)
                .expect("write the choice");
            let last = alice_calls
                .start_call(&group, false)
                .await
                .expect("start")
                .call_id;
            wait_until("the last call is told", || rings().len() == 3).await;
            let told = said([&id_of(&last), "Ali", "peoples.chat voice call"]);
            assert_eq!(rings(), [generic, by_name, told]);
        })
        .await;
    }
}
