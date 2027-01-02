// SPDX-License-Identifier: AGPL-3.0-only

use std::sync::{
    Mutex,
    atomic::{AtomicI64, Ordering},
};

use tokio::sync::mpsc;

use super::*;
use crate::{
    chats::list::{EpochMs, presented_row},
    subscriptions::Revision,
};

const HOUR: i64 = 60 * 60 * 1000;
const DAY: i64 = 24 * HOUR;
const NOW: i64 = 1_800_000_000_000;

fn invite(state: InviteState, made_at: i64) -> Invite {
    Invite {
        token: format!("{state:?}"),
        link: "https://on.peoples.chat/npub1x#t".to_owned(),
        for_name: None,
        made_at_ms: EpochMs(made_at),
        expires_at_ms: EpochMs(made_at + 7 * DAY),
        state,
        used_by_account_id_hex: None,
        group_id_hex: None,
    }
}

fn days_left(card: &PeopleCard) -> Option<u32> {
    match card {
        PeopleCard::Out { days_left, .. } => Some(*days_left),
        _ => None,
    }
}

#[test]
fn the_card_brings_people_says_an_invite_is_out_with_its_days_left_and_brings_more_once_one_was_used()
 {
    use InviteState::{Expired, Off, Open, Used};
    assert!(people_card(&[], NOW) == (PeopleCard::Bring, None));
    let (out, next) = people_card(&[invite(Open, NOW)], NOW);
    assert_eq!(days_left(&out), Some(7));
    assert_eq!(
        next,
        Some(NOW + HOUR),
        "the days left are counted again within the hour"
    );
    let (late, next) = people_card(&[invite(Open, NOW - 7 * DAY + HOUR / 2)], NOW);
    assert_eq!(days_left(&late), Some(1));
    assert_eq!(next, Some(NOW + HOUR / 2), "and when it runs out");
    // Run out, though the file said open when it was read: no longer out.
    assert!(people_card(&[invite(Open, NOW - 7 * DAY)], NOW).0 == PeopleCard::Bring);
    assert!(people_card(&[invite(Expired, NOW), invite(Off, NOW)], NOW).0 == PeopleCard::Bring);
    assert!(people_card(&[invite(Used, NOW)], NOW).0 == PeopleCard::More);
    assert!(people_card(&[invite(Off, NOW), invite(Used, NOW)], NOW).0 == PeopleCard::More);
    // A new link that is out says so, also after somebody joined with an earlier one.
    let (again, _) = people_card(&[invite(Open, NOW), invite(Used, NOW)], NOW);
    assert_eq!(days_left(&again), Some(7));
}

#[test]
fn the_note_to_self_is_not_counted_and_three_is_enough() {
    let rows = |names: &[&str]| -> Vec<(String, String)> {
        names
            .iter()
            .enumerate()
            .map(|(index, name)| (format!("c{index}"), (*name).to_owned()))
            .collect()
    };
    let note = |_: &str, name: &str| name == "Note to self";
    assert_eq!(others(&rows(&[]), note), 0);
    assert_eq!(others(&rows(&["Note to self"]), note), 0);
    assert_eq!(others(&rows(&["Note to self", "Ana"]), note), 1);
    assert_eq!(others(&rows(&["A", "B", "C", "D", "E"]), note), 3);
}

#[test]
fn it_goes_on_the_wire_as_the_page_reads_it() {
    let first = FirstDays {
        others: Some(1),
        card: Some(PeopleCard::Out {
            invite: invite(InviteState::Open, NOW),
            days_left: 7,
        }),
    };
    let value = serde_json::to_value(first).expect("json");
    assert_eq!(value["others"], 1);
    assert_eq!(value["card"]["type"], "out");
    assert_eq!(value["card"]["daysLeft"], 7);
    assert_eq!(value["card"]["invite"]["state"], "open");
    let none = FirstDays {
        others: None,
        card: None,
    };
    assert_eq!(
        serde_json::to_value(none).expect("json"),
        serde_json::json!({ "others": null, "card": null })
    );
}

fn window(sequence: u64, names: &[&str]) -> Snapshot {
    let rows = names
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let mut row = presented_row(&format!("{sequence}{index}"));
            row.row.group_name = (*name).to_owned();
            row
        })
        .collect();
    Snapshot {
        subscription_generation: "counted".into(),
        sequence,
        view: marmot_app::ChatListView::Chats,
        rows,
        has_more_before: false,
        has_more_after: false,
        anchor: marmot_app::ChatListAnchorOutcome::Top,
    }
}

struct Replacements(mpsc::UnboundedReceiver<Snapshot>);

impl SubscriptionSource for Replacements {
    type Item = Snapshot;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Snapshot> {
        self.0
            .recv()
            .await
            .map_or(Received::Ended(None), Received::Item)
    }

    fn revision(item: &Snapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.subscription_generation.clone(),
            sequence: item.sequence,
        })
    }
}

/// A source over two windows the test feeds, the invites it holds, and a clock it moves.
struct Fed {
    source: FirstDaysSource<Replacements>,
    first: FirstDays,
    chats: mpsc::UnboundedSender<Snapshot>,
    archived: mpsc::UnboundedSender<Snapshot>,
    invite_changes: broadcast::Sender<String>,
    invites: Arc<Mutex<Vec<Invite>>>,
    clock: Arc<AtomicI64>,
}

async fn fed(chats: &[&str], archived: &[&str], invites: Vec<Invite>) -> Fed {
    let (chats_sender, chats_receiver) = mpsc::unbounded_channel();
    let (archived_sender, archived_receiver) = mpsc::unbounded_channel();
    let (invite_changes, followed) = broadcast::channel(4);
    let invites = Arc::new(Mutex::new(invites));
    let clock = Arc::new(AtomicI64::new(NOW));
    let held = invites.clone();
    let time = clock.clone();
    let reads = Reads {
        others: Arc::new(|rows| {
            Box::pin(async move { others(&rows, |_: &str, name: &str| name == "Note to self") })
        }),
        invites: Arc::new(move || {
            let invites = held.lock().expect("invites").clone();
            Box::pin(async move { invites })
        }),
        now: Arc::new(move || time.load(Ordering::SeqCst)),
    };
    let (source, first) = FirstDaysSource::new(
        (Replacements(chats_receiver), window(1, chats)),
        (Replacements(archived_receiver), window(1, archived)),
        followed,
        "aa11".to_owned(),
        reads,
    )
    .await;
    Fed {
        source,
        first,
        chats: chats_sender,
        archived: archived_sender,
        invite_changes,
        invites,
        clock,
    }
}

async fn next(source: &mut FirstDaysSource<Replacements>) -> FirstDays {
    match source.recv().await {
        Received::Item(state) => state,
        _ => panic!("no state"),
    }
}

#[tokio::test(start_paused = true)]
async fn the_card_shows_until_three_chats_besides_the_note_archived_ones_too() {
    let mut fed = fed(&["Note to self"], &[], Vec::new()).await;
    assert!(
        fed.first
            == FirstDays {
                others: Some(0),
                card: Some(PeopleCard::Bring)
            }
    );
    fed.chats
        .send(window(2, &["Note to self", "Ana", "Bo"]))
        .expect("sent");
    let state = next(&mut fed.source).await;
    assert_eq!(state.others, Some(2));
    assert!(state.card == Some(PeopleCard::Bring));
    fed.archived.send(window(2, &["Cy"])).expect("sent");
    let state = next(&mut fed.source).await;
    assert_eq!(state.others, Some(3));
    assert!(state.card.is_none(), "three chats: no card");
}

#[tokio::test(start_paused = true)]
async fn the_accounts_invites_are_read_again_when_they_change_and_the_same_state_is_not_given_twice()
 {
    let mut fed = fed(&[], &[], Vec::new()).await;
    // Another account's change, and then a row that changes nothing that is shown.
    fed.invite_changes.send("bb22".to_owned()).expect("told");
    fed.chats.send(window(2, &[])).expect("sent");
    *fed.invites.lock().expect("invites") = vec![invite(InviteState::Used, NOW)];
    fed.invite_changes.send("AA11".to_owned()).expect("told");
    let state = next(&mut fed.source).await;
    assert!(state.card == Some(PeopleCard::More));
}

#[tokio::test(start_paused = true)]
async fn an_invite_out_counts_down_and_the_card_changes_when_it_runs_out() {
    let made = NOW - 7 * DAY + 90 * 60 * 1000;
    let mut fed = fed(&[], &[], vec![invite(InviteState::Open, made)]).await;
    assert_eq!(fed.first.card.as_ref().and_then(days_left), Some(1));
    // An hour on: still one day left, which is not given again. Half an hour later it ran out.
    let clock = fed.clock.clone();
    let moving = tokio::spawn(async move {
        for _ in 0..6 {
            tokio::time::sleep(Duration::from_secs(30 * 60)).await;
            clock.fetch_add(30 * 60 * 1000, Ordering::SeqCst);
        }
    });
    let state = next(&mut fed.source).await;
    assert!(state.card == Some(PeopleCard::Bring));
    assert!(fed.clock.load(Ordering::SeqCst) >= made + 7 * DAY);
    moving.abort();
}

#[tokio::test(start_paused = true)]
async fn it_ends_when_a_window_ends() {
    let mut fed = fed(&[], &[], Vec::new()).await;
    drop(fed.archived);
    assert!(matches!(fed.source.recv().await, Received::Ended(_)));
}
