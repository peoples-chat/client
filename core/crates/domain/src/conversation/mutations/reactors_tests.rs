// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/MessageReactionsModelTests.swift (what is checked)

use serde_json::json;

use super::*;
use marmot_app::MarmotAppEvent;

use crate::{
    conversation::{follow::touches, mutations::pending::ReactionOperation},
    error::CommandError,
};

const OWN: &str = "own";

fn read(all: &[(&str, &str)]) -> Vec<app::TimelineUserReaction> {
    let reactions: Vec<_> = all
        .iter()
        .enumerate()
        .map(|(at, (sender, emoji))| {
            json!({
                "reaction_message_id_hex": format!("r{at}"),
                "target_message_id_hex": "m",
                "sender": sender,
                "emoji": emoji,
                "reacted_at": at,
            })
        })
        .collect();
    serde_json::from_value(json!(reactions)).expect("reactions")
}

fn mine(emojis: &[&str]) -> BTreeSet<String> {
    emojis.iter().map(|emoji| (*emoji).to_owned()).collect()
}

fn shown(groups: &[EmojiGroup]) -> Vec<(&str, Vec<&str>)> {
    groups
        .iter()
        .map(|group| {
            assert_eq!(group.count as usize, group.senders.len());
            (
                group.emoji.as_str(),
                group.senders.iter().map(String::as_str).collect(),
            )
        })
        .collect()
}

#[test]
fn they_are_grouped_by_emoji_most_first_with_the_account_last() {
    let all = read(&[
        ("ana", "👍"),
        ("bo", "🎉"),
        (OWN, "👍"),
        ("bo", "👍"),
        ("ana", "👍"),
        ("", "🔥"),
        ("cy", ""),
    ]);
    let groups = emoji_groups(&all, OWN, &mine(&["👍"]));
    assert_eq!(
        shown(&groups),
        vec![("👍", vec!["ana", "bo", OWN]), ("🎉", vec!["bo"])]
    );
}

#[test]
fn the_account_s_are_those_on_their_way_whatever_the_read_says() {
    let all = read(&[(OWN, "👍"), ("ana", "🎉")]);
    // Taken back, and another added, and MDK does not have it yet.
    let groups = emoji_groups(&all, OWN, &mine(&["🔥"]));
    assert_eq!(shown(&groups), vec![("🎉", vec!["ana"]), ("🔥", vec![OWN])]);
    assert!(emoji_groups(&read(&[(OWN, "👍")]), OWN, &mine(&[])).is_empty());
}

#[test]
fn the_account_s_on_their_way_are_applied_to_what_mdk_says() {
    let pending = PendingActions::default();
    let begun = pending
        .begin_reaction("chat", "m", ReactionOperation::Add("🔥".to_owned()))
        .expect("begun");
    assert_eq!(
        pending.own_reactions("M", mine(&["👍"])),
        mine(&["👍", "🔥"])
    );
    pending.end_reaction("chat", "m", &begun, true);
    pending
        .begin_reaction("chat", "m", ReactionOperation::RemoveAll)
        .expect("begun");
    assert_eq!(pending.own_reactions("m", mine(&["👍"])), mine(&[]));
    assert_eq!(pending.own_reactions("other", mine(&["👍"])), mine(&["👍"]));
}

#[test]
fn a_read_that_fails_keeps_what_there_was() {
    let busy = || OpenError::Command(CommandError::AccountWorkerBusy);
    let groups = vec![EmojiGroup {
        emoji: "👍".to_owned(),
        senders: vec!["ana".to_owned()],
        count: 1,
    }];
    assert_eq!(
        after_read(&ReactionDetails::Loading, Err(busy())),
        ReactionDetails::Failed { error: busy() }
    );
    assert_eq!(
        after_read(&ReactionDetails::Empty, Err(busy())),
        ReactionDetails::Failed { error: busy() }
    );
    let shown = after_read(&ReactionDetails::Loading, Ok(groups.clone()));
    assert_eq!(
        after_read(&shown, Err(busy())),
        ReactionDetails::Details {
            groups: groups.clone(),
            refresh_failed: true
        }
    );
    assert_eq!(after_read(&shown, Ok(Vec::new())), ReactionDetails::Empty);
}

#[test]
fn only_what_mdk_says_of_the_chat_reads_it_again() {
    let update = |account: &str, group: &str| {
        MarmotAppEvent::ProjectionUpdated(app::RuntimeProjectionUpdate {
            account_id_hex: account.to_owned(),
            account_label: String::new(),
            update: serde_json::from_value(json!({
                "group_id_hex": group,
                "timeline_messages": [],
                "chat_list_row": null,
            }))
            .expect("an update"),
        })
    };
    assert!(touches(&update("OWN", "AB"), OWN, "ab"));
    assert!(!touches(&update(OWN, "cd"), OWN, "ab"));
    assert!(!touches(&update("other", "ab"), OWN, "ab"));
}
