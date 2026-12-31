// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-macTests/PollVotesViewModelTests.swift (what is checked)

use std::{cell::RefCell, rc::Rc};

use super::*;
use crate::{conversation::PollType, error::CommandError};

fn vote(voter: &str, options: &[&str], at: u64) -> PollVote {
    PollVote {
        voter_account_id_hex: voter.to_owned(),
        option_ids: options.iter().map(|id| (*id).to_owned()).collect(),
        voted_at: at,
    }
}

/// MDK's pages of `all`, `size` at a time, after a cursor; `fail` makes the next read fail.
struct Pages {
    all: Vec<PollVote>,
    size: usize,
    reads: Rc<RefCell<usize>>,
    fail: Rc<RefCell<bool>>,
}

impl Pages {
    fn new(all: Vec<PollVote>, size: usize) -> Self {
        Self {
            all,
            size,
            reads: Rc::default(),
            fail: Rc::default(),
        }
    }

    fn page(
        &self,
    ) -> impl FnMut(Option<Cursor>, usize) -> std::future::Ready<Result<PollVotePage, OpenError>> + '_
    {
        |after, _limit| {
            *self.reads.borrow_mut() += 1;
            if std::mem::take(&mut *self.fail.borrow_mut()) {
                return std::future::ready(Err(OpenError::Command(
                    CommandError::AccountWorkerBusy,
                )));
            }
            let start = after.map_or(0, |(at, voter)| {
                self.all
                    .iter()
                    .position(|vote| vote.voted_at == at && vote.voter_account_id_hex == voter)
                    .map_or(self.all.len(), |at| at + 1)
            });
            let votes: Vec<PollVote> = self
                .all
                .iter()
                .skip(start)
                .take(self.size)
                .cloned()
                .collect();
            std::future::ready(Ok(PollVotePage {
                has_more_after: start + votes.len() < self.all.len(),
                votes,
            }))
        }
    }
}

fn voters(votes: &Votes) -> Vec<&str> {
    votes
        .votes
        .iter()
        .map(|vote| vote.voter_account_id_hex.as_str())
        .collect()
}

#[tokio::test]
async fn votes_come_a_page_at_a_time_and_a_refresh_reads_as_many_again() {
    let pages = Pages::new(
        vec![
            vote("a", &["0"], 1),
            vote("b", &["1"], 2),
            vote("c", &["0"], 3),
        ],
        2,
    );
    let first = Votes::default();
    let (after, target) = first.target(&Operation::First);
    let read = read_pages(pages.page(), after, target).await.expect("read");
    let shown = first.after(&Operation::First, read);
    assert_eq!(voters(&shown), ["a", "b"]);
    assert!(shown.has_more_after && shown.has_loaded);

    let next = Operation::Next(shown.cursor.clone().expect("a cursor"));
    let (after, target) = shown.target(&next);
    let read = read_pages(pages.page(), after, target).await.expect("read");
    let shown = shown.after(&next, read);
    assert_eq!(voters(&shown), ["a", "b", "c"]);
    assert!(!shown.has_more_after);

    // From the start, as many as there were, and a page at least.
    *pages.reads.borrow_mut() = 0;
    let (after, target) = shown.target(&Operation::Refresh);
    assert_eq!((after.clone(), target), (None, PAGE));
    let read = read_pages(pages.page(), after, target).await.expect("read");
    assert_eq!(
        voters(&shown.after(&Operation::Refresh, read)),
        ["a", "b", "c"]
    );
    assert_eq!(*pages.reads.borrow(), 2);
}

#[tokio::test]
async fn a_voter_is_counted_once_and_a_refresh_stops_after_its_pages() {
    let mut all = vec![vote("a", &["0"], 1), vote("a", &["1"], 2)];
    all.extend((0..100).map(|at| vote(&format!("v{at}"), &["0"], 10 + at)));
    let pages = Pages::new(all, 1);
    let read = read_pages(pages.page(), None, 1_000).await.expect("read");
    assert_eq!(*pages.reads.borrow(), MAX_REFRESH_PAGES);
    assert_eq!(
        read.votes
            .iter()
            .filter(|vote| vote.voter_account_id_hex == "a")
            .count(),
        1
    );
    assert!(read.has_more_after);
}

#[tokio::test]
async fn a_read_that_fails_is_an_error_and_keeps_nothing_of_its_own() {
    let pages = Pages::new(vec![vote("a", &["0"], 1)], 2);
    *pages.fail.borrow_mut() = true;
    assert!(read_pages(pages.page(), None, 1).await.is_err());
    assert_eq!(
        voters(&read_pages(pages.page(), None, 1).await.expect("read")),
        ["a"]
    );
}

fn poll() -> PollProjection {
    PollProjection {
        question: "Lunch?".to_owned(),
        options: ["Pizza", "Soup", "Salad"]
            .iter()
            .enumerate()
            .map(|(id, label)| PollOptionResult {
                id: id.to_string(),
                label: (*label).to_owned(),
                votes: 0,
            })
            .collect(),
        poll_type: PollType::MultipleChoice,
        participants: 2,
        local_selection: Vec::new(),
        pending_selection: None,
        creator: "a".to_owned(),
        ends_at: None,
        open: true,
    }
}

#[test]
fn every_option_shows_with_who_chose_it_and_who_is_blocked() {
    let votes = Votes {
        votes: vec![vote("A", &["0", "1"], 1), vote("b", &["0"], 2)],
        has_loaded: true,
        ..Votes::default()
    };
    let shown = shown(
        &Known::Poll(poll()),
        &votes,
        &BTreeSet::from(["a".to_owned()]),
        false,
        false,
    );
    let by_option: Vec<(&str, Vec<(&str, bool)>)> = shown
        .groups
        .iter()
        .map(|group| {
            (
                group.option.label.as_str(),
                group
                    .voters
                    .iter()
                    .map(|voter| (voter.account_id_hex.as_str(), voter.blocked))
                    .collect(),
            )
        })
        .collect();
    assert_eq!(
        by_option,
        vec![
            ("Pizza", vec![("A", true), ("b", false)]),
            ("Soup", vec![("A", true)]),
            ("Salad", vec![])
        ]
    );
    assert_eq!(shown.voters, 2);
}

#[test]
fn a_poll_that_is_gone_shows_nothing() {
    let votes = Votes {
        votes: vec![vote("a", &["0"], 1)],
        has_loaded: true,
        has_more_after: true,
        ..Votes::default()
    };
    let gone = shown(&Known::Gone, &votes, &BTreeSet::new(), true, true);
    assert!(gone.gone && gone.poll.is_none() && gone.groups.is_empty());
    assert!(!gone.has_more_after && !gone.loading && !gone.failed);
}

#[test]
fn a_poll_not_read_yet_is_not_gone() {
    let waiting = shown(
        &Known::Nothing,
        &Votes::default(),
        &BTreeSet::new(),
        false,
        true,
    );
    assert!(!waiting.gone && waiting.poll.is_none() && waiting.groups.is_empty());
    assert!(waiting.failed && !waiting.has_loaded);
}
