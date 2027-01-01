// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/conversation_window/tests.rs
// (participation, anchors, redaction).
//! What a window has beside its rows. Whole windows are in command_tests.rs: only MDK can make one.

use serde_json::{Value, json};

use super::*;

fn wire(value: impl Serialize) -> Value {
    serde_json::to_value(value).expect("serialise")
}

#[test]
fn every_participation_keeps_its_name() {
    use presentation::ConversationParticipation as Native;
    for (native, expected) in [
        (Native::PendingInvitation, "pendingInvitation"),
        (Native::Active, "active"),
        (Native::Leaving, "leaving"),
        (Native::Left, "left"),
        (Native::Removed, "removed"),
        (Native::Disbanded, "disbanded"),
        (Native::Unavailable, "unavailable"),
        (Native::DeviceRemoved, "deviceRemoved"),
    ] {
        assert_eq!(wire(ConversationParticipation::from(native)), expected);
    }
}

#[test]
fn every_anchor_outcome_keeps_its_place() {
    use app::ConversationOpenAnchorOutcome as Native;
    for (native, kind, index) in [
        (Native::Empty, "empty", Value::Null),
        (Native::Latest { index: 4 }, "latest", json!(4)),
        (Native::FirstUnread { index: 0 }, "firstUnread", json!(0)),
        (Native::Message { index: 199 }, "message", json!(199)),
        (Native::Retained { index: 2 }, "retained", json!(2)),
        (
            Native::RecoveredNext { index: 1 },
            "recoveredNext",
            json!(1),
        ),
        (
            Native::RecoveredPrevious { index: 0 },
            "recoveredPrevious",
            json!(0),
        ),
    ] {
        assert_eq!(
            wire(ConversationAnchorOutcome::from(native)),
            json!({ "kind": kind, "index": index })
        );
    }
}

#[test]
fn targets_are_parsed_and_bad_ones_refused() {
    let native = |target: Value| {
        let target: ConversationOpenTarget = serde_json::from_value(target).expect("a target");
        app::ConversationOpenTarget::try_from(target).map_err(|error| error.code())
    };
    assert!(native(json!({ "type": "automatic" })) == Ok(app::ConversationOpenTarget::Automatic));
    assert!(native(json!({ "type": "latest" })) == Ok(app::ConversationOpenTarget::Latest));
    let message = |id: &str| native(json!({ "type": "message", "messageIdHex": id }));
    assert!(
        message(&format!(" {} ", "AB".repeat(32)))
            == Ok(app::ConversationOpenTarget::Message("ab".repeat(32)))
    );
    assert!(message(" ") == Err("ConversationWindowInvalidTarget"));
    assert!(message("zz") == Err("InvalidHex"));
    assert!(message("abcd") == Err("InvalidHex"));
}

#[test]
fn references_keep_the_bounded_reactions_and_the_people() {
    let references = presentation::ConversationMessageReferences {
        message_id_hex: "PRIVATE id".into(),
        sender: Some("alice".into()),
        reply_author: None,
        mentions: vec!["bob".into()],
        mentions_truncated: true,
        mentions_viewer: false,
        reply_mentions: Vec::new(),
        reply_mentions_truncated: false,
        system: Some(presentation::ConversationSystemReferences {
            system_type: "member_added".into(),
            actor: Some("alice".into()),
            subject: None,
        }),
        reactions: presentation::ConversationReactions {
            total_count: 5000,
            total_kinds: 9,
            items: vec![presentation::ConversationReaction {
                emoji: "👍".into(),
                count: usize::MAX,
                reactors: vec!["alice".into(), "bob".into()],
                viewer_reacted: true,
                reaction_message_id_hex: Some("reaction".into()),
            }],
            omitted_kinds: 1,
        },
    };
    let shown = ConversationMessageReferences::from(references);
    assert!(!format!("{shown:?} {:?} {:?}", shown.system, shown.reactions).contains("alice"));
    assert_eq!(
        wire(shown),
        json!({
            "messageIdHex": "PRIVATE id",
            "sender": "alice",
            "replyAuthor": null,
            "mentions": ["bob"],
            "mentionsTruncated": true,
            "replyMentions": [],
            "replyMentionsTruncated": false,
            "system": { "systemType": "member_added", "actor": "alice", "subject": null },
            "reactions": {
                "totalCount": 5000,
                "totalKinds": 9,
                "items": [{
                    "emoji": "👍",
                    "count": u32::MAX,
                    "reactors": ["alice", "bob"],
                    "viewerReacted": true,
                    "reactionMessageIdHex": "reaction",
                    // Others are not shown: taking it back may take one of them too.
                    "press": "details",
                }],
                "omittedKinds": 1,
            },
        })
    );
}

#[test]
fn the_read_state_and_a_draft_keep_their_fields() {
    let state = ConversationOpenReadState::from(app::ConversationOpenReadState {
        initialized: true,
        last_read_message_id_hex: Some("PRIVATE".into()),
        last_read_timeline_at: Some(7),
        manually_marked_unread: false,
        unread_count: u64::MAX,
        unread_mention_count: 1,
        first_unread_message_id_hex: None,
    });
    assert_eq!(format!("{state:?}"), "ConversationOpenReadState { .. }");
    let value = wire(state);
    assert_eq!(value["unreadCount"], u32::MAX, "a count saturates");
    assert_eq!(value["lastReadTimelineAt"], 7);

    let content = SelectedMessageDraftContent::from(app::SelectedMessageDraftContent {
        group_id_hex: "11".into(),
        content: "PRIVATE".into(),
        reply_to_message_id_hex: None,
        media_attachments: vec![app::SelectedMessageDraftAttachment {
            id: "voice".into(),
            file_name: "PRIVATE.ogg".into(),
            media_type: "audio/ogg".into(),
            plaintext_size: 3,
            dim: None,
            thumbhash: None,
            duration_seconds: Some(1.5),
            waveform_samples: vec![0.25, 0.5],
            file_backed: true,
        }],
        created_at_ms: 1_700_000_000_123,
        updated_at_ms: 1_700_000_000_124,
    });
    let text = format!("{content:?} {:?}", content.media_attachments);
    assert!(!text.contains("PRIVATE"), "{text}");
    let value = wire(content);
    assert_eq!(value["createdAtMs"], 1_700_000_000_123_i64);
    assert_eq!(
        value["mediaAttachments"][0],
        json!({
            "id": "voice",
            "fileName": "PRIVATE.ogg",
            "mediaType": "audio/ogg",
            "plaintextSize": 3,
            "dim": null,
            "thumbhash": null,
            "durationSeconds": 1.5,
            "waveformSamples": [0.25, 0.5],
            "fileBacked": true,
            "kind": "audio",
        })
    );
}

#[test]
fn the_composer_says_why_nothing_can_be_written() {
    use ConversationParticipation as P;
    let capabilities = |participation, can_send| ConversationCapabilities {
        participation,
        is_self_admin: false,
        is_last_admin: false,
        can_send,
        can_invite: false,
        can_edit_group: false,
        can_leave: false,
        requires_self_demote_before_leave: false,
        can_cancel_leave: false,
        can_enable_disbanding: false,
        can_disband: false,
        can_moderate: false,
    };
    let stable = GroupLifecycleState::Stable;
    let closed = |reason| Composer::Closed { reason };
    let active = capabilities(P::Active, true);
    assert_eq!(
        composer(&active, false, true, stable, false, false),
        Composer::Open
    );
    assert_eq!(
        composer(&active, true, true, stable, false, false),
        Composer::Invitation
    );
    let invited = capabilities(P::PendingInvitation, false);
    assert_eq!(
        composer(&invited, false, true, stable, false, false),
        Composer::Invitation
    );
    let waiting = capabilities(P::Active, false);
    assert_eq!(
        composer(&waiting, false, false, stable, false, false),
        Composer::GettingReady
    );
    for (participation, live, lifecycle, disbanding, unrecoverable, expected) in [
        (
            P::Disbanded,
            false,
            stable,
            false,
            false,
            closed(ComposerClosed::Ended),
        ),
        (
            P::Active,
            true,
            GroupLifecycleState::Disbanded,
            false,
            false,
            closed(ComposerClosed::Ended),
        ),
        // Without the live state the lifecycle says nothing.
        (
            P::Active,
            false,
            GroupLifecycleState::Disbanded,
            false,
            false,
            Composer::GettingReady,
        ),
        (
            P::Active,
            true,
            stable,
            true,
            false,
            closed(ComposerClosed::Ending),
        ),
        (
            P::Leaving,
            true,
            stable,
            false,
            true,
            closed(ComposerClosed::Leaving),
        ),
        (
            P::Active,
            true,
            stable,
            false,
            true,
            closed(ComposerClosed::RejoinRequired),
        ),
        (
            P::Left,
            true,
            stable,
            false,
            false,
            closed(ComposerClosed::Left),
        ),
        (
            P::Removed,
            true,
            stable,
            false,
            false,
            closed(ComposerClosed::Inactive),
        ),
        (
            P::DeviceRemoved,
            true,
            stable,
            false,
            false,
            closed(ComposerClosed::Inactive),
        ),
        (
            P::Unavailable,
            true,
            stable,
            false,
            false,
            closed(ComposerClosed::Inactive),
        ),
    ] {
        let state = capabilities(participation, false);
        assert_eq!(
            composer(&state, false, live, lifecycle, disbanding, unrecoverable),
            expected,
            "{participation:?} {lifecycle:?}"
        );
    }
    assert_eq!(
        wire(closed(ComposerClosed::RejoinRequired)),
        json!({ "state": "closed", "reason": "rejoinRequired" })
    );
}

#[test]
fn a_message_counts_the_answers_whose_parent_it_is_and_not_those_deleted() {
    let row = |id: &str, parent: Option<&str>, deleted: bool| {
        let mut row = crate::conversation::timeline::tests::record(id);
        row.deleted = deleted;
        row.thread = parent.map(|parent| app::TimelineThreadRef {
            root_message_id_hex: "root".to_owned(),
            parent_message_id_hex: parent.to_owned(),
        });
        row
    };
    let rows = [
        row("root", None, false),
        row("a", Some("root"), false),
        row("b", Some("root"), true),
        row("c", Some("a"), false),
        row("d", Some("root"), false),
    ];
    let counts = replies(rows.iter());
    assert_eq!(counts.get("root"), Some(&2));
    assert_eq!(counts.get("a"), Some(&1));
    assert_eq!(counts.get("c"), None);
}
