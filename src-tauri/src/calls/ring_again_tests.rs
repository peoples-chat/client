// SPDX-License-Identifier: AGPL-3.0-only
//! "Ring again" in a group call's "Add people" sheet (#1067): the invite again under the same call id, which rings the
//! members who are not in the call, and lets a member added to the group since connect with everyone in it.

use super::*;

const GROUP: &str = "0909";
const T: i64 = 1_800_000_000_000;

fn joinable(reason: &str) -> CallState {
    CallState::Joinable {
        reason: reason.to_owned(),
    }
}

fn offer(to: &str, sdp: &str) -> Body {
    Body::Offer {
        to: Some(to.to_owned()),
        sdp: sdp.to_owned(),
        candidates: vec![],
    }
}

fn answer(to: &str, sdp: &str) -> Body {
    Body::Answer {
        to: Some(to.to_owned()),
        sdp: sdp.to_owned(),
        candidates: vec![],
    }
}

/// One machine per member, each hearing what the others send to the group; `hears` says who can read the group's
/// messages (a member added later cannot read what was sent before, as MLS).
struct Group {
    machines: Vec<(&'static str, Machine)>,
    hears: Vec<&'static str>,
}

impl Group {
    fn of(people: &[&'static str]) -> Self {
        let mut group = Self {
            machines: people.iter().map(|&me| (me, Machine::new(me))).collect(),
            hears: people.to_vec(),
        };
        group.rosters(people, T);
        group
    }

    /// The group's members are now `people`, and each of them knows so.
    fn rosters(&mut self, people: &[&'static str], now: i64) {
        for &me in people {
            if !self.machines.iter().any(|(who, _)| *who == me) {
                self.machines.push((me, Machine::new(me)));
            }
            if !self.hears.contains(&me) {
                self.hears.push(me);
            }
            let others: Vec<&str> = people.iter().copied().filter(|p| *p != me).collect();
            let effects = self.at(me).members(GROUP, &others, true, now);
            self.deliver(me, effects, now);
        }
    }

    fn at(&mut self, who: &str) -> &mut Machine {
        &mut self
            .machines
            .iter_mut()
            .find(|(me, _)| *me == who)
            .expect("a member")
            .1
    }

    fn call(&self, who: &str) -> Option<Call> {
        self.machines
            .iter()
            .find(|(me, _)| *me == who)
            .expect("a member")
            .1
            .calls()
            .into_iter()
            .find(|call| call.call_id == "g1")
    }

    fn state(&self, who: &str) -> CallState {
        self.call(who).expect("the call").state
    }

    fn in_call(&self, who: &str) -> Vec<String> {
        self.call(who)
            .expect("the call")
            .participants
            .into_iter()
            .map(|p| p.account_id_hex)
            .collect()
    }

    fn deliver(&mut self, from: &str, effects: Effects, now: i64) {
        let mut queue: Vec<(String, Outgoing)> = effects
            .send
            .into_iter()
            .map(|out| (from.to_owned(), out))
            .collect();
        while !queue.is_empty() {
            let (sender, out) = queue.remove(0);
            for (me, machine) in &mut self.machines {
                if *me == sender || !self.hears.contains(me) {
                    continue;
                }
                let answered =
                    machine.received(&out.group_id_hex, &sender, out.signal.clone(), now);
                queue.extend(answered.send.into_iter().map(|o| ((*me).to_owned(), o)));
            }
        }
    }

    fn start(&mut self, who: &'static str, now: i64) {
        let others: Vec<String> = self
            .hears
            .iter()
            .filter(|me| **me != who)
            .map(|me| (*me).to_owned())
            .collect();
        let others: Vec<&str> = others.iter().map(String::as_str).collect();
        let (_, effects) = self
            .at(who)
            .start("g1".into(), GROUP, &others, true, now)
            .unwrap();
        self.deliver(who, effects, now);
    }

    fn accept(&mut self, who: &str, now: i64) {
        let effects = self.at(who).accept("g1", now).unwrap();
        self.deliver(who, effects, now);
    }

    fn decline(&mut self, who: &str, now: i64) {
        let effects = self.at(who).decline("g1", now).unwrap();
        self.deliver(who, effects, now);
    }

    fn ring_again(&mut self, who: &str, now: i64) -> Result<Effects, CallProblem> {
        let effects = self.at(who).ring_again("g1", now)?;
        let sent = Effects {
            send: effects.send.clone(),
            changed: effects.changed,
        };
        self.deliver(who, effects, now);
        Ok(sent)
    }

    /// Each pair in the call sends its offer and its answer until nothing is left to send.
    fn negotiate(&mut self, now: i64) {
        loop {
            let mut progress = false;
            let people: Vec<&'static str> = self.machines.iter().map(|(me, _)| *me).collect();
            for who in people {
                let Some(call) = self.call(who) else { continue };
                if call.state != CallState::Connecting {
                    continue;
                }
                for p in call.participants {
                    let to = p.account_id_hex.as_str();
                    if let Ok(effects) = self.at(who).media("g1", offer(to, who), now) {
                        progress = true;
                        self.deliver(who, effects, now);
                    }
                    if p.remote.sdp.is_some()
                        && let Ok(effects) = self.at(who).media("g1", answer(to, who), now)
                    {
                        progress = true;
                        self.deliver(who, effects, now);
                    }
                }
            }
            if !progress {
                return;
            }
        }
    }

    fn complete(&self, people: &[&str]) -> bool {
        people.iter().all(|who| {
            let call = self.call(who).expect("the call");
            people.iter().filter(|other| *other != who).all(|other| {
                call.participants
                    .iter()
                    .any(|p| p.account_id_hex == *other && p.remote.sdp.is_some())
            })
        })
    }
}

#[test]
fn ring_again_rings_those_who_declined_or_let_it_ring_out_under_the_same_call() {
    let mut group = Group::of(&["a1", "b2", "c3", "d4"]);
    group.start("a1", T);
    group.accept("b2", T + 100);
    group.decline("c3", T + 200);
    for who in ["a1", "b2", "c3", "d4"] {
        group.at(who).tick(T + RING_TIMEOUT_MS);
    }
    assert_eq!(group.state("c3"), joinable(reason::DECLINED));
    assert_eq!(group.state("d4"), joinable(reason::TIMEOUT));

    let now = T + 40_000;
    let sent = group.ring_again("b2", now).unwrap();
    let [out] = sent.send.as_slice() else {
        panic!("one signal");
    };
    assert_eq!(out.signal.call_id, "g1", "the same call");
    assert_eq!(
        out.signal.body,
        Body::Invite {
            video: true,
            group: true,
            in_call: vec![
                InCall {
                    id: "b2".into(),
                    at: T + 100,
                },
                InCall {
                    id: "a1".into(),
                    at: T,
                },
            ],
        },
        "everyone in the call, the sender first"
    );
    for who in ["c3", "d4"] {
        let call = group.call(who).unwrap();
        assert_eq!(call.state, CallState::Ringing, "{who} rings again");
        assert_eq!(call.direction, CallDirection::Incoming);
        assert_eq!(call.peer_account_id_hex, "b2", "who rang again");
    }
    assert_eq!(
        group.state("a1"),
        CallState::Connecting,
        "those in it go on"
    );
    assert_eq!(group.state("b2"), CallState::Connecting);

    group.accept("c3", now + 1_000);
    group.negotiate(now + 1_100);
    assert!(group.complete(&["a1", "b2", "c3"]));
    assert_eq!(group.in_call("a1"), ["b2", "c3"]);

    // It rings for another 30 s from the ring again; then it goes on without d4 as before, still joinable.
    group.at("d4").tick(now + RING_TIMEOUT_MS - 1);
    assert_eq!(group.state("d4"), CallState::Ringing);
    group.at("d4").tick(now + RING_TIMEOUT_MS);
    assert_eq!(group.state("d4"), joinable(reason::TIMEOUT));
}

#[test]
fn the_caller_alone_keeps_the_call_while_it_rings_again() {
    let mut group = Group::of(&["a1", "b2", "c3"]);
    group.start("a1", T);
    group.accept("b2", T + 100);
    group.decline("c3", T + 200);
    let now = T + 20_000;
    group.ring_again("a1", now).unwrap();
    assert_eq!(group.state("c3"), CallState::Ringing);
    // b2 leaves: a1 is alone, but c3 may still answer the ring again, so the call goes on.
    let left = group.at("b2").hang_up("g1", now + 100).unwrap();
    group.deliver("b2", left, now + 100);
    group.at("a1").tick(T + RING_TIMEOUT_MS);
    assert_eq!(group.state("a1"), CallState::Connecting);
    group.accept("c3", now + 1_000);
    group.negotiate(now + 1_100);
    assert!(group.complete(&["a1", "c3"]));
}

#[test]
fn a_member_added_during_the_call_rings_on_ring_again_and_connects_with_everyone_in_it() {
    let mut group = Group::of(&["a1", "b2", "c3"]);
    group.start("a1", T);
    group.accept("b2", T + 100);
    group.accept("c3", T + 200);
    group.negotiate(T + 300);
    assert!(group.complete(&["a1", "b2", "c3"]));

    // An admin adds d4 (#924). d4 cannot read the first invite: nothing rings there yet.
    let now = T + 60_000;
    group.rosters(&["a1", "b2", "c3", "d4"], now);
    assert!(group.call("d4").is_none());

    group.ring_again("c3", now + 1_000).unwrap();
    let call = group.call("d4").expect("the call rings for the new member");
    assert_eq!(call.state, CallState::Ringing);
    assert!(call.group);
    assert_eq!(call.peer_account_id_hex, "c3");
    assert_eq!(
        group.in_call("d4"),
        ["a1", "b2", "c3"],
        "in the order they joined"
    );

    group.accept("d4", now + 2_000);
    group.negotiate(now + 2_100);
    assert!(
        group.complete(&["a1", "b2", "c3", "d4"]),
        "d4 connects with each of them"
    );
}

#[test]
fn a_new_member_who_lets_it_ring_out_can_join_through_the_banner() {
    let mut group = Group::of(&["a1", "b2", "c3"]);
    group.start("a1", T);
    group.accept("b2", T + 100);
    group.accept("c3", T + 200);
    let now = T + 60_000;
    group.rosters(&["a1", "b2", "c3", "d4"], now);
    group.ring_again("a1", now).unwrap();
    group.at("d4").tick(now + RING_TIMEOUT_MS);
    assert_eq!(
        group.state("d4"),
        joinable(reason::TIMEOUT),
        "the banner's Join"
    );
    group.accept("d4", now + RING_TIMEOUT_MS + 1_000);
    group.negotiate(now + RING_TIMEOUT_MS + 1_100);
    assert!(group.complete(&["a1", "b2", "c3", "d4"]));
}

#[test]
fn ring_again_is_refused_where_nobody_can_be_rung() {
    // A call of two.
    let mut two = Group::of(&["a1", "b2"]);
    two.start("a1", T);
    assert_eq!(
        two.ring_again("a1", T + 1).err(),
        Some(CallProblem::WrongState)
    );
    // While it rings here, this account is not in the call.
    let mut group = Group::of(&["a1", "b2", "c3"]);
    group.start("a1", T);
    assert_eq!(
        group.ring_again("b2", T + 1).err(),
        Some(CallProblem::WrongState)
    );
    // Everyone in the group is in the call.
    group.accept("b2", T + 100);
    group.accept("c3", T + 200);
    assert_eq!(
        group.ring_again("a1", T + 300).err(),
        Some(CallProblem::WrongState)
    );
    // A call that is not this account's, or is over.
    assert_eq!(
        group.at("a1").ring_again("nope", T + 300).err(),
        Some(CallProblem::NotFound)
    );
    // Four in the call: it is full.
    let mut four = Group::of(&["a1", "b2", "c3", "d4", "e5"]);
    four.start("a1", T);
    for (i, who) in ["b2", "c3", "d4"].into_iter().enumerate() {
        four.accept(who, T + 100 * (i as i64 + 1));
    }
    assert_eq!(
        four.ring_again("a1", T + 500).err(),
        Some(CallProblem::Full)
    );
}

#[test]
fn an_old_invite_again_or_a_ring_again_during_another_call_rings_nothing() {
    let mut group = Group::of(&["a1", "b2", "c3"]);
    group.start("a1", T);
    group.accept("b2", T + 100);
    group.decline("c3", T + 200);
    // The first invite again (MDK delivers it twice): nothing rings.
    let first = Signal {
        call_id: "g1".into(),
        ts_ms: T,
        body: Body::Invite {
            video: true,
            group: true,
            in_call: Vec::new(),
        },
    };
    let effects = group.at("c3").received(GROUP, "a1", first, T + 300);
    assert_eq!(effects, Effects::default());
    assert_eq!(group.state("c3"), joinable(reason::DECLINED));

    // c3 is in another call: the ring again leaves this one joinable, and says nothing.
    group.at("c3").members("other", &["e5"], true, T + 400);
    let (_, _) = group
        .at("c3")
        .start("x".into(), "other", &["e5"], false, T + 400)
        .unwrap();
    let sent = group.at("a1").ring_again("g1", T + 500).unwrap();
    let again = sent.send[0].signal.clone();
    let effects = group.at("c3").received(GROUP, "a1", again.clone(), T + 500);
    assert!(effects.send.is_empty());
    assert_eq!(group.state("c3"), joinable(reason::DECLINED));

    // The same ring again twice rings once.
    let mut other = Group::of(&["a1", "b2", "c3"]);
    other.start("a1", T);
    other.accept("b2", T + 100);
    other.decline("c3", T + 200);
    assert!(
        other
            .at("c3")
            .received(GROUP, "a1", again.clone(), T + 500)
            .changed
    );
    other.at("c3").decline("g1", T + 600).unwrap();
    assert!(!other.at("c3").received(GROUP, "a1", again, T + 700).changed);
    assert_eq!(other.state("c3"), joinable(reason::DECLINED));
}
