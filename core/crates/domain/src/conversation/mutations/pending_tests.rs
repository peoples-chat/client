// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/MessageDeletionTests.swift and ReactionPruneTests.swift
// (what is checked)

use serde_json::json;

use super::*;

const OWN: &str = "own";
const CHAT: &str = "ab";
const ID: &str = "cd";

fn row(text: &str, deleted: bool, latest_edit: Option<&str>) -> app::TimelineMessageRecord {
    let mut row: app::TimelineMessageRecord = serde_json::from_value(json!({
        "message_id_hex": ID,
        "direction": "sent",
        "group_id_hex": CHAT,
        "sender": OWN,
        "plaintext": text,
        "kind": 9,
        "tags": [],
        "timeline_at": 1,
        "received_at": 1,
        "reactions": { "by_emoji": {}, "user_reactions": [] },
        "deleted": deleted,
    }))
    .expect("a row");
    row.edit = latest_edit.map(|id| app::TimelineEditSummary {
        edit_count: 1,
        latest_edit_message_id_hex: id.to_owned(),
        edited_at: 2,
    });
    row
}

fn reaction(emoji: &str, count: usize, mine: bool) -> presentation::ConversationReaction {
    let mut reactors = vec!["other".to_owned()];
    if mine {
        reactors.push(OWN.to_owned());
    }
    presentation::ConversationReaction {
        emoji: emoji.to_owned(),
        count,
        reactors,
        viewer_reacted: mine,
        reaction_message_id_hex: None,
    }
}

fn references(
    items: Vec<presentation::ConversationReaction>,
) -> presentation::ConversationMessageReferences {
    let total_count = items.iter().map(|item| item.count).sum();
    presentation::ConversationMessageReferences {
        message_id_hex: ID.to_owned(),
        sender: Some(OWN.to_owned()),
        reply_author: None,
        mentions: Vec::new(),
        mentions_truncated: false,
        mentions_viewer: false,
        reply_mentions: Vec::new(),
        reply_mentions_truncated: false,
        system: None,
        reactions: presentation::ConversationReactions {
            total_count,
            total_kinds: items.len(),
            items,
            omitted_kinds: 0,
        },
    }
}

/// What a window shows of the row and its reactions.
fn shown(
    pending: &PendingActions,
    row: &app::TimelineMessageRecord,
    items: Vec<presentation::ConversationReaction>,
) -> (String, bool, Vec<(String, usize, bool)>) {
    let mut references = references(items);
    let changed = pending.applied(row, &mut references, OWN);
    let row = changed.as_ref().unwrap_or(row);
    let reactions = references
        .reactions
        .items
        .iter()
        .map(|item| (item.emoji.clone(), item.count, item.viewer_reacted))
        .collect();
    (row.plaintext.clone(), row.deleted, reactions)
}

fn actions() -> (PendingActions, broadcast::Receiver<String>) {
    let changes = broadcast::Sender::new(16);
    let told = changes.subscribe();
    (PendingActions::new(changes), told)
}

#[test]
fn a_deletion_shows_until_the_row_says_so_and_a_refusal_takes_it_back() {
    let (pending, mut told) = actions();
    pending.deleting(CHAT, ID, true);
    assert_eq!(told.try_recv().as_deref(), Ok(CHAT));
    assert!(pending.is_deleting(ID));
    let (_, deleted, _) = shown(&pending, &row("Hi", false, None), Vec::new());
    assert!(deleted);
    // Refused.
    pending.deleting(CHAT, ID, false);
    assert!(!shown(&pending, &row("Hi", false, None), Vec::new()).1);

    pending.deleting(CHAT, ID, true);
    assert!(shown(&pending, &row("Hi", true, None), Vec::new()).1);
    // The row says so: nothing is kept.
    assert!(!pending.is_deleting(ID));
    assert!(!shown(&pending, &row("Hi", false, None), Vec::new()).1);
}

#[test]
fn an_edit_shows_until_the_row_has_it_or_a_newer_one() {
    let (pending, _told) = actions();
    pending.edit(CHAT, ID, "Hello".to_owned());
    let mut references = references(Vec::new());
    let changed = pending
        .applied(&row("Hi", false, None), &mut references, OWN)
        .expect("edited");
    assert_eq!(changed.plaintext, "Hello");
    assert!(changed.edit.is_some(), "it says Edited");
    // Still before MDK has it.
    assert_eq!(
        shown(&pending, &row("Hi", false, None), Vec::new()).0,
        "Hello"
    );
    // MDK's row has it.
    assert_eq!(
        shown(&pending, &row("Hello", false, Some("e1")), Vec::new()).0,
        "Hello"
    );
    assert_eq!(shown(&pending, &row("Hi", false, None), Vec::new()).0, "Hi");

    // A newer edit of another device's ends it too.
    pending.edit(CHAT, ID, "Mine".to_owned());
    assert_eq!(
        shown(&pending, &row("Hi", false, Some("e1")), Vec::new()).0,
        "Mine"
    );
    assert_eq!(
        shown(&pending, &row("Theirs", false, Some("e2")), Vec::new()).0,
        "Theirs"
    );
    assert_eq!(
        shown(&pending, &row("Hi", false, Some("e1")), Vec::new()).0,
        "Hi"
    );

    // Refused: unless a later one is on its way.
    pending.edit(CHAT, ID, "Mine".to_owned());
    pending.edit(CHAT, ID, "Later".to_owned());
    pending.edit_refused(CHAT, ID, "Mine");
    assert_eq!(
        shown(&pending, &row("Hi", false, None), Vec::new()).0,
        "Later"
    );
    pending.edit_refused(CHAT, ID, "Later");
    assert_eq!(shown(&pending, &row("Hi", false, None), Vec::new()).0, "Hi");
}

#[test]
fn reactions_show_at_once_and_go_when_the_row_has_them() {
    let (pending, _told) = actions();
    let added = pending
        .begin_reaction(CHAT, ID, ReactionOperation::Add("👍".to_owned()))
        .expect("begun");
    let other = pending
        .begin_reaction(CHAT, ID, ReactionOperation::Add("🎉".to_owned()))
        .expect("additions overlap");
    let message = row("Hi", false, None);
    assert_eq!(
        shown(&pending, &message, vec![reaction("👍", 1, false)]).2,
        vec![("👍".to_owned(), 2, true), ("🎉".to_owned(), 1, true)]
    );
    pending.end_reaction(CHAT, ID, &added, false);
    pending.end_reaction(CHAT, ID, &other, false);
    // The row has one of them.
    assert_eq!(
        shown(&pending, &message, vec![reaction("👍", 2, true)]).2,
        vec![("👍".to_owned(), 2, true), ("🎉".to_owned(), 1, true)]
    );
    // And then the other: nothing is kept, so a later change of the row shows as it is.
    shown(
        &pending,
        &message,
        vec![reaction("👍", 2, true), reaction("🎉", 1, true)],
    );
    assert_eq!(
        shown(&pending, &message, vec![reaction("👍", 1, false)]).2,
        vec![("👍".to_owned(), 1, false)]
    );
}

#[test]
fn a_refused_reaction_takes_back_only_what_it_changed() {
    let (pending, _told) = actions();
    let message = row("Hi", false, None);
    let thumbs = pending
        .begin_reaction(CHAT, ID, ReactionOperation::Add("👍".to_owned()))
        .expect("begun");
    let party = pending
        .begin_reaction(CHAT, ID, ReactionOperation::Add("🎉".to_owned()))
        .expect("begun");
    pending.end_reaction(CHAT, ID, &thumbs, true);
    assert_eq!(
        shown(&pending, &message, Vec::new()).2,
        vec![("🎉".to_owned(), 1, true)]
    );
    pending.end_reaction(CHAT, ID, &party, false);
    assert_eq!(
        shown(&pending, &message, Vec::new()).2,
        vec![("🎉".to_owned(), 1, true)]
    );
}

#[test]
fn taking_back_takes_all_own_reactions_and_overlaps_nothing() {
    let (pending, _told) = actions();
    let message = row("Hi", false, None);
    let mine = || {
        vec![
            reaction("👍", 2, true),
            reaction("🎉", 1, true),
            reaction("😂", 1, false),
        ]
    };
    let back = pending
        .begin_reaction(CHAT, ID, ReactionOperation::RemoveAll)
        .expect("begun");
    assert!(
        pending
            .begin_reaction(CHAT, ID, ReactionOperation::Add("👍".to_owned()))
            .is_none()
    );
    assert!(
        pending
            .begin_reaction(CHAT, ID, ReactionOperation::RemoveAll)
            .is_none()
    );
    assert_eq!(
        shown(&pending, &message, mine()).2,
        vec![("👍".to_owned(), 1, false), ("😂".to_owned(), 1, false)]
    );
    // Refused: all is as before it.
    pending.end_reaction(CHAT, ID, &back, true);
    assert_eq!(shown(&pending, &message, mine()).2.len(), 3);

    let back = pending
        .begin_reaction(CHAT, ID, ReactionOperation::RemoveAll)
        .expect("begun");
    let adding = pending.begin_reaction(CHAT, ID, ReactionOperation::Add("👍".to_owned()));
    assert!(adding.is_none(), "nothing while one is taken back");
    shown(&pending, &message, mine());
    pending.end_reaction(CHAT, ID, &back, false);
    // This device knew none of them: what MDK says the account has stays.
    pending.reconciled(CHAT, ID, &BTreeSet::from(["🎉".to_owned()]));
    assert_eq!(
        shown(&pending, &message, mine()).2,
        vec![
            ("👍".to_owned(), 1, false),
            ("🎉".to_owned(), 1, true),
            ("😂".to_owned(), 1, false)
        ]
    );

    // And when no window showed the taking back yet.
    let back = pending
        .begin_reaction(CHAT, ID, ReactionOperation::RemoveAll)
        .expect("begun");
    pending.end_reaction(CHAT, ID, &back, false);
    pending.reconciled(
        CHAT,
        ID,
        &BTreeSet::from(["👍".to_owned(), "🎉".to_owned()]),
    );
    assert_eq!(
        shown(&pending, &message, mine()).2,
        mine()
            .into_iter()
            .map(|item| (item.emoji, item.count, item.viewer_reacted))
            .collect::<Vec<_>>()
    );
}

#[test]
fn own_reactions_are_read_by_sender() {
    let read: Vec<app::TimelineUserReaction> = serde_json::from_value(json!([
        { "reaction_message_id_hex": "r1", "target_message_id_hex": ID, "sender": "OWN", "emoji": "👍", "reacted_at": 1 },
        { "reaction_message_id_hex": "r2", "target_message_id_hex": ID, "sender": "other", "emoji": "🎉", "reacted_at": 2 },
    ]))
    .expect("reactions");
    assert_eq!(own_emojis_of(&read, OWN), BTreeSet::from(["👍".to_owned()]));
}

#[test]
fn the_totals_count_what_is_on_its_way() {
    let reactions = presentation::ConversationReactions {
        total_count: 7,
        total_kinds: 3,
        items: vec![reaction("👍", 2, true), reaction("🎉", 1, false)],
        omitted_kinds: 1,
    };
    let change = ReactionChange {
        added: BTreeSet::from(["🎉".to_owned(), "🔥".to_owned()]),
        removed: BTreeSet::from(["👍".to_owned()]),
        remove_all: false,
    };
    let changed = with_change(&reactions, &change, OWN);
    assert_eq!((changed.total_count, changed.total_kinds), (8, 4));
    assert_eq!(
        changed.items[1].reactors,
        vec!["other".to_owned(), OWN.to_owned()]
    );
    assert_eq!(changed.items[2].reactors, vec![OWN.to_owned()]);
}

// Votes in a poll, after whitenoise-mac/whitenoise-macTests/PollTests.swift (the view model) and the page's tests of
// src/features/polls/model.ts before they moved.

fn poll_row(selection: &[&str]) -> app::TimelineMessageRecord {
    let mut row = row("When?", false, None);
    row.poll = Some(
        serde_json::from_value(json!({
            "question": "When?",
            "options": [],
            "poll_type": "single_choice",
            "participants": 0,
            "local_selection": selection,
            "creator": OWN,
            "ends_at": null,
            "open": true,
        }))
        .expect("a poll"),
    );
    row
}

fn ids(all: &[&str]) -> Vec<String> {
    all.iter().map(|id| (*id).to_owned()).collect()
}

/// What a window shows of the vote, after it laid what is on its way over `row`.
fn shown_vote(pending: &PendingActions, row: &app::TimelineMessageRecord) -> Option<Vec<String>> {
    pending.applied(row, &mut references(Vec::new()), OWN);
    pending.vote_of(ID)
}

#[test]
fn a_vote_shows_until_the_row_has_it() {
    let pending = PendingActions::default();
    let number = pending.begin_vote(CHAT, ID, ids(&["1"]));
    assert_eq!(shown_vote(&pending, &poll_row(&[])), Some(ids(&["1"])));
    pending.end_vote(CHAT, ID, number, false);
    assert_eq!(shown_vote(&pending, &poll_row(&[])), Some(ids(&["1"])));
    assert_eq!(shown_vote(&pending, &poll_row(&["1"])), None);
    assert!(pending.lock().is_empty());
}

#[test]
fn the_newest_vote_shows_and_a_refused_one_leaves_the_one_before() {
    let pending = PendingActions::default();
    let older = pending.begin_vote(CHAT, ID, ids(&["0"]));
    let newer = pending.begin_vote(CHAT, ID, ids(&["1"]));
    assert_eq!(pending.vote_of(ID), Some(ids(&["1"])));
    pending.end_vote(CHAT, ID, newer, true);
    assert_eq!(pending.vote_of(ID), Some(ids(&["0"])));
    // It may still be counted: it shows until the row has it.
    pending.end_vote(CHAT, ID, older, false);
    assert_eq!(shown_vote(&pending, &poll_row(&[])), Some(ids(&["0"])));
}

#[test]
fn nothing_is_left_when_all_are_refused() {
    let pending = PendingActions::default();
    let older = pending.begin_vote(CHAT, ID, ids(&["0"]));
    let newer = pending.begin_vote(CHAT, ID, ids(&["1"]));
    pending.end_vote(CHAT, ID, older, true);
    assert_eq!(pending.vote_of(ID), Some(ids(&["1"])));
    pending.end_vote(CHAT, ID, newer, true);
    assert_eq!(pending.vote_of(ID), None);
    assert!(pending.lock().is_empty());
}

#[test]
fn a_vote_back_to_what_is_counted_ends_once_a_window_shows_the_row() {
    let pending = PendingActions::default();
    let away = pending.begin_vote(CHAT, ID, ids(&["1"]));
    let back = pending.begin_vote(CHAT, ID, ids(&["0"]));
    pending.end_vote(CHAT, ID, away, true);
    pending.end_vote(CHAT, ID, back, false);
    // MDK's row had it all along: no row of it comes, and the window shows the row again for the change.
    assert_eq!(shown_vote(&pending, &poll_row(&["0"])), None);
}

#[test]
fn a_taken_vote_ends_those_before_it() {
    let pending = PendingActions::default();
    let older = pending.begin_vote(CHAT, ID, ids(&["0"]));
    let newer = pending.begin_vote(CHAT, ID, ids(&["1"]));
    pending.end_vote(CHAT, ID, newer, false);
    // The older one, refused after, takes nothing back.
    pending.end_vote(CHAT, ID, older, true);
    assert_eq!(pending.vote_of(ID), Some(ids(&["1"])));
}
