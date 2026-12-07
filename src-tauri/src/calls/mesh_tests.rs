// SPDX-License-Identifier: AGPL-3.0-only
//! Group calls as a mesh (#1013): several machines, one per member, each hearing what the others send to the group.

use super::*;

const GROUP: &str = "0909";
const PEOPLE: [&str; 5] = ["a1", "b2", "c3", "d4", "e5"];
const T: i64 = 1_800_000_000_000;

fn ended(reason: &str) -> CallState {
    CallState::Ended {
        reason: reason.to_owned(),
    }
}

fn joinable(reason: &str) -> CallState {
    CallState::Joinable {
        reason: reason.to_owned(),
    }
}

fn types(effects: &Effects) -> Vec<&'static str> {
    effects
        .send
        .iter()
        .map(|out| out.signal.body.message_type())
        .collect()
}

fn offer(to: Option<&str>, sdp: &str) -> Body {
    Body::Offer {
        to: to.map(str::to_owned),
        sdp: sdp.to_owned(),
        candidates: vec![],
    }
}

struct Mesh {
    machines: Vec<(&'static str, Machine)>,
}

impl Mesh {
    /// A group of the first `n` of `PEOPLE`, each knowing the others.
    fn of(n: usize) -> Self {
        let machines = PEOPLE[..n]
            .iter()
            .map(|&me| {
                let mut machine = Machine::new(me);
                let others: Vec<&str> = PEOPLE[..n].iter().copied().filter(|p| *p != me).collect();
                machine.members(GROUP, &others, true, T);
                (me, machine)
            })
            .collect();
        Self { machines }
    }

    fn at(&mut self, who: &str) -> &mut Machine {
        &mut self
            .machines
            .iter_mut()
            .find(|(me, _)| *me == who)
            .expect("a member")
            .1
    }

    fn call(&self, who: &str) -> Call {
        self.machines
            .iter()
            .find(|(me, _)| *me == who)
            .expect("a member")
            .1
            .calls()
            .into_iter()
            .find(|call| call.call_id == "g1")
            .expect("the call")
    }

    fn in_call(&self, who: &str) -> Vec<String> {
        self.call(who)
            .participants
            .into_iter()
            .map(|p| p.account_id_hex)
            .collect()
    }

    /// Everyone else hears what `from` sent, and what they answer goes round too.
    fn deliver(&mut self, from: &str, effects: Effects, now: i64) {
        let mut queue: Vec<(String, Outgoing)> = effects
            .send
            .into_iter()
            .map(|out| (from.to_owned(), out))
            .collect();
        while !queue.is_empty() {
            let (sender, out) = queue.remove(0);
            for (me, machine) in &mut self.machines {
                if *me == sender {
                    continue;
                }
                let answered =
                    machine.received(&out.group_id_hex, &sender, out.signal.clone(), now);
                queue.extend(answered.send.into_iter().map(|o| ((*me).to_owned(), o)));
            }
        }
    }

    fn start(&mut self, who: &'static str, now: i64) {
        let others: Vec<&str> = self
            .machines
            .iter()
            .map(|(me, _)| *me)
            .filter(|me| *me != who)
            .collect();
        let (_, effects) = self
            .at(who)
            .start("g1".into(), GROUP, &others, true, now)
            .unwrap();
        self.deliver(who, effects, now);
    }

    fn accept(&mut self, who: &'static str, now: i64) -> Result<(), CallProblem> {
        let effects = self.at(who).accept("g1", now)?;
        self.deliver(who, effects, now);
        Ok(())
    }

    /// Each pair in the call sends its offer and its answer, as the media engine does, until nothing is left to send.
    /// Answers how many offers went out.
    fn negotiate(&mut self, now: i64) -> usize {
        let mut offers = 0;
        loop {
            let mut progress = false;
            let people: Vec<&'static str> = self.machines.iter().map(|(me, _)| *me).collect();
            for who in people {
                let Some(call) = self.at(who).calls().into_iter().find(|c| c.call_id == "g1")
                else {
                    continue;
                };
                if call.state != CallState::Connecting {
                    continue;
                }
                for p in call.participants {
                    let to = p.account_id_hex.as_str();
                    let sdp = format!("offer {who}");
                    if let Ok(effects) = self.at(who).media("g1", offer(Some(to), &sdp), now) {
                        offers += 1;
                        progress = true;
                        self.deliver(who, effects, now);
                    }
                    if p.remote.sdp.is_some() {
                        let answer = Body::Answer {
                            to: Some(to.to_owned()),
                            sdp: format!("answer {who}"),
                            candidates: vec![],
                        };
                        if let Ok(effects) = self.at(who).media("g1", answer, now) {
                            progress = true;
                            self.deliver(who, effects, now);
                        }
                    }
                }
            }
            if !progress {
                return offers;
            }
        }
    }

    /// Whether each of `people` has the description of each of the others: the mesh is complete.
    fn complete(&self, people: &[&str]) -> bool {
        people.iter().all(|who| {
            let call = self.call(who);
            people.iter().filter(|other| *other != who).all(|other| {
                call.participants
                    .iter()
                    .any(|p| p.account_id_hex == *other && p.remote.sdp.is_some())
            })
        })
    }
}

#[test]
fn three_people_each_connect_to_the_other_two_with_one_offer_per_pair() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    assert!(mesh.call("b2").group);
    assert_eq!(mesh.call("b2").state, CallState::Ringing);
    assert_eq!(mesh.call("c3").peer_account_id_hex, "a1", "who rang");
    mesh.accept("b2", T + 100).unwrap();
    mesh.accept("c3", T + 200).unwrap();
    assert_eq!(mesh.in_call("a1"), ["b2", "c3"]);
    assert_eq!(mesh.in_call("b2"), ["a1", "c3"]);
    assert_eq!(mesh.in_call("c3"), ["a1", "b2"]);
    // Three pairs, one offer each: of each pair the one who joined first offers.
    assert_eq!(mesh.negotiate(T + 300), 3);
    assert!(mesh.complete(&["a1", "b2", "c3"]));
    let offered = |sdp: &Option<String>| sdp.as_deref().unwrap().starts_with("offer");
    assert!(
        mesh.call("c3")
            .participants
            .iter()
            .all(|p| offered(&p.remote.sdp))
    );
    assert!(
        mesh.call("a1")
            .participants
            .iter()
            .all(|p| !offered(&p.remote.sdp))
    );
}

#[test]
fn media_signals_are_for_the_member_they_name_only() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    mesh.accept("c3", T + 200).unwrap();
    // An offer from A to B is heard by C too, who takes nothing from it.
    let effects = mesh
        .at("a1")
        .media("g1", offer(Some("b2"), "for b"), T + 300)
        .unwrap();
    mesh.deliver("a1", effects, T + 300);
    assert!(
        mesh.call("c3")
            .participants
            .iter()
            .all(|p| p.remote.sdp.is_none())
    );
    let at_b = mesh.call("b2");
    let from_a = at_b
        .participants
        .iter()
        .find(|p| p.account_id_hex == "a1")
        .unwrap();
    assert_eq!(from_a.remote.sdp.as_deref(), Some("for b"));
    // In a group a media signal names its member, who is in the call.
    for to in [None, Some("zz")] {
        assert_eq!(
            mesh.at("a1").media("g1", offer(to, "?"), T).unwrap_err(),
            CallProblem::WrongState
        );
    }
}

#[test]
fn four_people_and_one_who_joins_after_it_stopped_ringing() {
    let mut mesh = Mesh::of(4);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    mesh.accept("c3", T + 200).unwrap();
    mesh.negotiate(T + 300);
    // D did not answer: it rings out for D, and goes on without D, who can still join.
    let rang_out = mesh.at("d4").tick(T + RING_TIMEOUT_MS);
    assert!(rang_out.changed && rang_out.send.is_empty());
    assert_eq!(mesh.call("d4").state, joinable(reason::TIMEOUT));
    assert_eq!(mesh.in_call("d4"), ["a1", "b2", "c3"]);
    assert!(!mesh.at("d4").is_live("g1"), "another call can ring");
    for who in ["a1", "b2", "c3"] {
        assert!(mesh.at(who).tick(T + RING_TIMEOUT_MS).send.is_empty());
        assert_eq!(mesh.call(who).state, CallState::Connecting);
    }
    // D joins late: each of the three offers to D.
    mesh.accept("d4", T + 40_000).unwrap();
    assert_eq!(mesh.negotiate(T + 40_100), 3);
    assert!(mesh.complete(&["a1", "b2", "c3", "d4"]));
    assert_eq!(mesh.in_call("a1"), ["b2", "c3", "d4"]);
}

#[test]
fn a_fifth_person_cannot_join() {
    let mut mesh = Mesh::of(5);
    mesh.start("a1", T);
    for (who, at) in [("b2", 100), ("c3", 200), ("d4", 300)] {
        mesh.accept(who, T + at).unwrap();
    }
    assert_eq!(MAX_IN_CALL, 4);
    assert_eq!(
        mesh.at("e5").accept("g1", T + 400).unwrap_err(),
        CallProblem::Full
    );
    assert_eq!(mesh.call("e5").state, CallState::Ringing, "nothing changed");
    assert_eq!(
        mesh.in_call("e5"),
        ["a1", "b2", "c3", "d4"],
        "E sees who is in it"
    );
}

#[test]
fn of_two_who_join_at_once_the_later_one_is_out_when_the_call_is_full() {
    let mut mesh = Mesh::of(5);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    mesh.accept("c3", T + 200).unwrap();
    // D and E accept before either hears the other: E's accept is the later one, though the others hear it first.
    let d = mesh.at("d4").accept("g1", T + 300).unwrap();
    let e = mesh.at("e5").accept("g1", T + 301).unwrap();
    mesh.deliver("e5", e, T + 302);
    mesh.deliver("d4", d, T + 302);
    assert_eq!(mesh.call("e5").state, ended(reason::FULL));
    for who in ["a1", "b2", "c3", "d4"] {
        assert_eq!(mesh.in_call(who).len(), 3, "{who} has the other three");
        assert!(!mesh.in_call(who).contains(&"e5".to_owned()));
    }
    assert_eq!(mesh.negotiate(T + 400), 6, "six pairs of four");
    assert!(mesh.complete(&["a1", "b2", "c3", "d4"]));
}

#[test]
fn leaving_a_group_call_leaves_it_to_the_others_and_the_last_ends_it() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    mesh.accept("c3", T + 200).unwrap();
    // A, who rang, leaves: B and C go on, and A can join again.
    let left = mesh.at("a1").hang_up("g1", T + 1_000).unwrap();
    assert_eq!(types(&left), ["call.end"]);
    assert_eq!(mesh.call("a1").state, joinable(reason::USER_HANGUP));
    mesh.deliver("a1", left, T + 1_000);
    assert_eq!(mesh.in_call("b2"), ["c3"]);
    assert_eq!(mesh.call("b2").state, CallState::Connecting);
    assert_eq!(mesh.in_call("a1"), ["b2", "c3"]);
    // C leaves: B is alone and nobody else can answer, so B's call ends, and so does the one A could join.
    let left = mesh.at("c3").hang_up("g1", T + 2_000).unwrap();
    mesh.deliver("c3", left, T + 2_000);
    assert_eq!(mesh.call("b2").state, ended(reason::USER_HANGUP));
    assert_eq!(mesh.call("a1").state, ended(reason::USER_HANGUP));
}

#[test]
fn declining_a_group_call_leaves_it_joinable() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    let declined = mesh.at("c3").decline("g1", T + 200).unwrap();
    assert_eq!(types(&declined), ["call.reject"]);
    mesh.deliver("c3", declined, T + 200);
    assert_eq!(mesh.call("c3").state, joinable(reason::DECLINED));
    assert_eq!(mesh.call("a1").state, CallState::Connecting);
    // C changes their mind.
    mesh.accept("c3", T + 5_000).unwrap();
    mesh.negotiate(T + 5_100);
    assert!(mesh.complete(&["a1", "b2", "c3"]));
}

#[test]
fn a_group_call_that_everyone_declines_ends_for_the_caller() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    for who in ["b2", "c3"] {
        let declined = mesh.at(who).decline("g1", T + 100).unwrap();
        assert_eq!(
            mesh.call(who).state,
            joinable(reason::DECLINED),
            "A is in it"
        );
        mesh.deliver(who, declined, T + 100);
    }
    // A is alone and nobody can answer: A's call ends, and with it the call B and C could have joined.
    for who in ["a1", "b2", "c3"] {
        assert_eq!(mesh.call(who).state, ended(reason::DECLINED), "{who}");
    }
}

#[test]
fn a_caller_alone_once_it_stopped_ringing_ends_the_call_for_those_it_rang() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    let left = mesh.at("b2").hang_up("g1", T + 1_000).unwrap();
    mesh.deliver("b2", left, T + 1_000);
    // C may still answer: A waits.
    assert_eq!(mesh.call("a1").state, CallState::Connecting);
    assert_eq!(mesh.call("c3").state, CallState::Ringing);
    let effects = mesh.at("a1").tick(T + RING_TIMEOUT_MS);
    assert_eq!(mesh.call("a1").state, ended(reason::USER_HANGUP));
    assert_eq!(types(&effects), ["call.end"]);
    mesh.deliver("a1", effects, T + RING_TIMEOUT_MS);
    assert!(matches!(mesh.call("c3").state, CallState::Ended { .. }));
}

#[test]
fn a_member_removed_from_the_group_is_dropped_and_ends_their_own_call() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    mesh.accept("c3", T + 200).unwrap();
    mesh.negotiate(T + 300);
    for (who, other) in [("a1", "b2"), ("b2", "a1")] {
        let effects = mesh.at(who).members(GROUP, &[other], true, T + 1_000);
        assert!(effects.changed && effects.send.is_empty());
        assert_eq!(mesh.call(who).state, CallState::Connecting);
        assert_eq!(mesh.in_call(who), [other]);
    }
    let removed = mesh
        .at("c3")
        .members(GROUP, &["a1", "b2"], false, T + 1_000);
    assert!(removed.changed && removed.send.is_empty());
    assert_eq!(mesh.call("c3").state, ended(reason::REMOVED));
    // What C still sends is not heard.
    let late = Signal {
        call_id: "g1".into(),
        ts_ms: T + 1_100,
        body: Body::Accept,
    };
    assert_eq!(
        mesh.at("a1").received(GROUP, "c3", late, T + 1_100),
        Effects::default()
    );
}

#[test]
fn a_ringing_group_call_whose_caller_stopped_ends_as_missed() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    let stopped = mesh.at("a1").hang_up("g1", T + 1_000).unwrap();
    assert_eq!(
        mesh.call("a1").state,
        ended(reason::USER_HANGUP),
        "nobody was in it"
    );
    mesh.deliver("a1", stopped, T + 1_000);
    assert_eq!(mesh.call("b2").state, ended(reason::USER_HANGUP));
}

#[test]
fn a_joiner_whose_clock_is_behind_still_joins_after_those_in_the_call() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    // B's clock is ten seconds behind A's.
    mesh.accept("b2", T - 10_000).unwrap();
    assert!(mesh.call("a1").participants[0].joined_at_ms > T);
    assert_eq!(mesh.negotiate(T), 1, "A offers, B answers");
    assert!(mesh.complete(&["a1", "b2"]));
}

#[test]
fn a_joinable_call_cannot_be_joined_during_another_call() {
    let mut mesh = Mesh::of(3);
    mesh.start("a1", T);
    mesh.accept("b2", T + 100).unwrap();
    mesh.at("c3").tick(T + RING_TIMEOUT_MS);
    let (_, _) = mesh
        .at("c3")
        .start("other".into(), "0a0a", &["zz"], false, T + RING_TIMEOUT_MS)
        .unwrap();
    assert_eq!(
        mesh.at("c3").accept("g1", T + RING_TIMEOUT_MS).unwrap_err(),
        CallProblem::Busy
    );
}
