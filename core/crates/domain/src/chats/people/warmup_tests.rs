// SPDX-License-Identifier: AGPL-3.0-only

use super::*;
use crate::chats::list::presented_row;

const MINUTE: i64 = 60_000;

fn direct(id: &str, peer: Option<&str>, source: app::PresentationSource) -> app::PresentedChatRow {
    let mut row = presented_row(id);
    row.row.conversation_kind = app::ChatConversationKind::Direct;
    row.presentation.title_source = source;
    row.presentation.peer_id = peer.map(str::to_owned);
    row
}

#[test]
fn it_waits_a_minute_then_twice_as_long_each_time_at_most_an_hour() {
    let waits: Vec<i64> = (0..9).map(cooldown_ms).collect();
    assert_eq!(
        waits,
        [1, 1, 2, 4, 8, 16, 32, 60, 60].map(|minutes| minutes * MINUTE)
    );
    assert_eq!(cooldown_ms(u32::MAX), 60 * MINUTE);
}

#[test]
fn only_the_other_person_of_a_direct_chat_that_mdk_could_not_name_is_asked_for_once() {
    let mut group = presented_row("g1");
    group.presentation.title_source = app::PresentationSource::PeerFallback;
    group.presentation.peer_id = Some("cc".to_owned());
    let rows = [
        direct("d1", Some("AA"), app::PresentationSource::PeerFallback),
        direct("d2", Some("bb"), app::PresentationSource::PeerProfile),
        group,
        direct("d3", None, app::PresentationSource::PeerFallback),
        direct("d4", Some("aa"), app::PresentationSource::PeerFallback),
    ];
    assert_eq!(peers_to_warm(&rows), ["aa"]);
}

#[test]
fn a_profile_being_fetched_or_just_not_found_is_not_asked_for_again() {
    let warmup = Warmup::default();
    assert!(warmup.begin("aa", 0));
    assert!(!warmup.begin("aa", 0), "it is being fetched");
    warmup.done("aa", Fetched::NotFound, 0);
    assert!(!warmup.begin("aa", MINUTE - 1));
    assert!(warmup.begin("aa", MINUTE));
    warmup.done("aa", Fetched::NotFound, MINUTE);
    assert!(!warmup.begin("aa", 3 * MINUTE - 1), "then two minutes");
    assert!(warmup.begin("aa", 3 * MINUTE));
    warmup.done("aa", Fetched::NotFound, 3 * MINUTE);
    assert!(!warmup.begin("aa", 7 * MINUTE - 1), "then four");
    assert!(warmup.begin("aa", 7 * MINUTE));
    warmup.done("aa", Fetched::Found, 7 * MINUTE);
    assert!(
        warmup.begin("aa", 7 * MINUTE),
        "found: nothing is held back"
    );
    warmup.done("aa", Fetched::Failed, 7 * MINUTE);
    assert!(
        warmup.begin("aa", 7 * MINUTE),
        "nobody could be asked: nothing is held back"
    );
}

#[test]
fn it_remembers_at_most_so_many_not_found_dropping_those_whose_wait_ends_first() {
    let warmup = Warmup::default();
    let count = MAXIMUM_COOLDOWN_ENTRIES + 2;
    for at in 0..count {
        let (id, now) = (format!("{at:04}"), i64::try_from(at).expect("small"));
        assert!(warmup.begin(&id, now));
        warmup.done(&id, Fetched::NotFound, now);
    }
    let state = warmup.0.lock().expect("state");
    assert_eq!(state.cooldowns.len(), MAXIMUM_COOLDOWN_ENTRIES);
    assert!(!state.cooldowns.contains_key("0000"));
    assert!(!state.cooldowns.contains_key("0001"));
    assert!(state.cooldowns.contains_key(&format!("{:04}", count - 1)));
}
