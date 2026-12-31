// SPDX-License-Identifier: AGPL-3.0-only
//! What a message allows. The cases are those of the page's tests of `availableActions`, `canEdit`, `deleteCapability`,
//! `canCopy`, `canForward` and `offersReply` (src/features/conversation/actions/rules.test.ts, forward/rules.test.ts)
//! before they moved.

use marmot_app as app;
use serde_json::json;

use super::*;
use crate::conversation::{
    media::tests::imeta_tag,
    timeline::{tests::record, timeline_record},
};

const ME: &str = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

fn id(byte: u8) -> String {
    hex::encode([byte; 32])
}

/// A received chat message of somebody else's that reached the group.
fn theirs() -> app::TimelineMessageRecord {
    let mut row = record(&id(0xab));
    row.plaintext = "hello".into();
    row.source_message_id_hex = Some(id(0xcd));
    row
}

/// The account's own chat message that reached the group.
fn mine() -> app::TimelineMessageRecord {
    let mut row = theirs();
    row.direction = "sent".into();
    row.sender = ME.into();
    row
}

fn of(row: &app::TimelineMessageRecord) -> MessageActions {
    timeline_record(row, Some(ME)).actions
}

fn in_thread(row: &mut app::TimelineMessageRecord) {
    row.thread = Some(
        serde_json::from_value(
            json!({ "root_message_id_hex": id(1), "parent_message_id_hex": id(1) }),
        )
        .expect("a thread"),
    );
}

#[test]
fn a_message_of_somebody_else_is_answered_forwarded_copied_and_moderated() {
    assert_eq!(
        of(&theirs()),
        MessageActions {
            retry: false,
            reply: true,
            forward: true,
            copy: true,
            edit: false,
            delete: Deletion::Moderated,
            vote: false,
        }
    );
    // What did not reach the group is deleted from this device only.
    let mut invalid = theirs();
    invalid.invalidation_status = Some("LosingBranch".into());
    assert_eq!(of(&invalid).delete, Deletion::ForMe);
    // A poll is no chat message: it is not moderated, forwarded or edited.
    let mut poll = theirs();
    poll.kind = 1068;
    let actions = of(&poll);
    assert_eq!(actions.delete, Deletion::ForMe);
    assert!(!actions.forward && actions.reply && actions.copy);
}

#[test]
fn the_account_edits_and_retracts_its_own_and_discards_what_never_left() {
    let own = of(&mine());
    assert!(own.edit && own.reply && own.forward && !own.retry);
    assert_eq!(own.delete, Deletion::Own);
    // From another device of the account.
    let mut elsewhere = theirs();
    elsewhere.sender = ME.to_uppercase();
    assert!(of(&elsewhere).edit);
    assert_eq!(of(&elsewhere).delete, Deletion::Own);

    let mut failed = mine();
    failed.source_message_id_hex = None;
    failed.invalidation_status = Some("local_publish_failed".into());
    let actions = of(&failed);
    assert!(actions.retry && !actions.edit);
    assert_eq!(actions.delete, Deletion::Discard);
    // Somebody reacted to it, so it arrived: it is deleted for everyone, and not edited, as MDK refuses it.
    failed.recipient_confirmed = true;
    let actions = of(&failed);
    assert!(!actions.retry && !actions.edit);
    assert_eq!(actions.delete, Deletion::Own);
}

#[test]
fn a_thread_message_is_answered_in_its_thread_and_never_edited_or_moderated() {
    let mut row = mine();
    in_thread(&mut row);
    let actions = of(&row);
    assert!(!actions.reply && !actions.edit && actions.forward);
    assert_eq!(actions.delete, Deletion::Own);
    let mut row = theirs();
    in_thread(&mut row);
    assert_eq!(of(&row).delete, Deletion::ForMe);
}

#[test]
fn what_is_deleted_or_no_message_of_mdk_s_allows_nothing() {
    let mut gone = mine();
    gone.deleted = true;
    assert_eq!(of(&gone), MessageActions::default());
    // A radio row MDK does not have yet is copied, and nothing else.
    let mut radio = theirs();
    radio.message_id_hex = "radio-1".into();
    assert_eq!(
        of(&radio),
        MessageActions {
            copy: true,
            ..MessageActions::default()
        }
    );
}

#[test]
fn a_text_without_words_is_forwarded_for_its_attachments_but_not_its_emoji() {
    let mut row = theirs();
    row.plaintext = "  ".into();
    row.source_epoch = Some(7);
    assert!(!of(&row).forward && !of(&row).copy);
    row.media = Some(json!({ "imeta": [imeta_tag(0x11, "image/png", "photo.png")] }));
    assert!(of(&row).forward);
    // The picture of a custom emoji is not forwarded.
    row.tags = vec![vec![
        "emoji".into(),
        "wave".into(),
        format!("https://media.example/{}.bin", id(0x11)),
    ]];
    assert!(!of(&row).forward);
}

#[test]
fn another_app_s_event_is_copied_as_a_whole() {
    let mut event = theirs();
    event.kind = 30023;
    event.plaintext = String::new();
    let actions = of(&event);
    assert!(actions.copy && !actions.forward);
    assert_eq!(actions.delete, Deletion::ForMe);
}

/// A poll of somebody else's that reached the group.
fn poll(open: bool) -> app::TimelineMessageRecord {
    let mut row = theirs();
    row.kind = 1068;
    row.poll = Some(app::PollProjection {
        question: "Tea?".into(),
        options: Vec::new(),
        poll_type: app::PollType::SingleChoice,
        participants: 0,
        local_selection: Vec::new(),
        creator: id(0xab),
        ends_at: None,
        open,
    });
    row
}

#[test]
fn a_poll_is_voted_in_while_it_is_open_once_it_reached_the_group() {
    assert!(of(&poll(true)).vote);
    assert!(!of(&poll(false)).vote, "closed");
    assert!(!of(&theirs()).vote, "no poll");
    let mut gone = poll(true);
    gone.deleted = true;
    assert!(!of(&gone).vote);

    let mut own = poll(true);
    own.direction = "sent".into();
    own.sender = ME.into();
    assert!(of(&own).vote);
    own.source_message_id_hex = None;
    assert!(!of(&own).vote, "on its way");
    own.invalidation_status = Some("local_publish_failed".into());
    assert!(!of(&own).vote, "it never left");
    // A recipient confirmed it: it reached the group (question Q4).
    own.recipient_confirmed = true;
    assert!(of(&own).vote);
}
