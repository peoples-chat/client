// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: the tests of crates/marmot-uniffi/src/conversions/timeline.rs and
// conversions/conversation_window.rs, and conversions/conversation_window/tests.rs.
//! Rows, and the cache of converted rows.

use serde_json::{Value, json};

use super::*;
use crate::conversation::{cache::ConversionCache, media::tests::imeta_tag};

pub(in crate::conversation) fn record(id: &str) -> app::TimelineMessageRecord {
    serde_json::from_value(json!({
        "message_id_hex": id, "direction": "received", "group_id_hex": "11", "sender": "alice",
        "plaintext": "**unchanged** message", "kind": 9, "tags": [], "timeline_at": 1, "received_at": 1,
        "reactions": { "by_emoji": {}, "user_reactions": [] }, "deleted": false,
    }))
    .expect("a row")
}

/// The row as it is without a cache.
fn fresh(row: &app::TimelineMessageRecord, trusted: bool) -> TimelineMessageRecord {
    let body = message_body(row.kind, &row.tags, &row.plaintext);
    presented(row, trusted, body, sticker(row), None)
}

fn wire(row: &TimelineMessageRecord) -> Value {
    serde_json::to_value(row).expect("serialise")
}

fn shown(row: &app::TimelineMessageRecord) -> Value {
    wire(&fresh(row, false))
}

fn sticker_tags(shortcode: &str) -> Vec<Vec<String>> {
    vec![vec![
        "sticker".to_owned(),
        format!("30031:{}:cats", "ab".repeat(32)),
        shortcode.to_owned(),
        "11".repeat(32),
    ]]
}

fn reply_preview(kind: u64, tags: Vec<Vec<String>>, deleted: bool) -> app::TimelineReplyPreview {
    app::TimelineReplyPreview {
        message_id_hex: "parent".to_owned(),
        reply_to_message_id_hex: None,
        sender: "bob".to_owned(),
        plaintext: "original **text**".to_owned(),
        kind,
        tags,
        source_epoch: Some(3),
        retention_seconds: None,
        retention_expires_at: None,
        media: None,
        deleted,
        deletion_source: Default::default(),
        invalidation_status: Some("LosingBranch".to_owned()),
        thread: None,
    }
}

fn system_row() -> app::TimelineMessageRecord {
    let mut row = record("system");
    row.kind = 1210;
    row.direction = "system".into();
    row.plaintext =
        r#"{"v":1,"system_type":"admin_added","text":"added","data":{"actor":"aa"}}"#.into();
    row.tags = vec![vec!["system".to_owned(), "admin_added".to_owned()]];
    row.group_system =
        app::group_system_event_from_message(1210, &row.plaintext).map(|mut event| {
            event.provenance = app::GroupSystemEventProvenance::AuthenticatedGroupState;
            event
        });
    assert!(row.group_system.is_some());
    row
}

#[test]
fn a_row_is_named_as_marmotkits_and_in_camel_case() {
    let mut row = record("id");
    row.client_token = Some("token".into());
    row.source_epoch = Some(u64::MAX);
    row.thread = Some(app::TimelineThreadRef {
        root_message_id_hex: "root".into(),
        parent_message_id_hex: "parent".into(),
    });
    row.has_reports = true;
    row.edit = Some(app::TimelineEditSummary {
        edit_count: 2,
        latest_edit_message_id_hex: "edit".into(),
        edited_at: 5,
    });
    let value = shown(&row);
    assert_eq!(value["messageIdHex"], "id");
    assert_eq!(value["clientToken"], "token");
    assert_eq!(value["sourceEpoch"], u64::MAX.to_string(), "exact as text");
    assert_eq!(value["hasReports"], true);
    assert_eq!(
        value["thread"],
        json!({ "rootMessageIdHex": "root", "parentMessageIdHex": "parent" })
    );
    assert_eq!(
        value["edit"],
        json!({ "editCount": 2, "latestEditMessageIdHex": "edit", "editedAt": 5 })
    );
    assert_eq!(value["body"]["blocks"][0]["runs"][0]["bold"], true);
    assert_eq!(value["deletionSource"], "unknown");
    for absent in ["media_json", "mediaJson", "reactions"] {
        assert!(value.get(absent).is_none(), "{absent}");
    }
}

#[test]
fn retention_keeps_unknown_off_and_unbounded_apart() {
    let mut row = record("id");
    let state = |row: &app::TimelineMessageRecord| {
        let value = shown(row);
        (
            value["retentionSeconds"].clone(),
            value["retentionExpiresAt"].clone(),
        )
    };
    assert_eq!(state(&row), (Value::Null, Value::Null));
    row.retention_seconds = Some(0);
    assert_eq!(state(&row), (json!(0), Value::Null));
    row.retention_seconds = Some(300);
    assert_eq!(state(&row), (json!(300), Value::Null));
    row.retention_expires_at = Some(301);
    assert_eq!(state(&row), (json!(300), json!(301)));
}

#[test]
fn a_reply_keeps_what_it_quotes_with_its_own_epoch() {
    let mut preview = reply_preview(9, Vec::new(), false);
    preview.media = Some(json!({ "imeta": [imeta_tag(0x22, "video/mp4", "clip.mp4")] }));
    let mut row = record("id");
    row.source_epoch = Some(7);
    row.reply_to_message_id_hex = Some("parent".into());
    row.reply_preview = Some(preview);
    let value = &shown(&row)["replyPreview"];
    assert_eq!(value["messageIdHex"], "parent");
    assert_eq!(value["invalidationStatus"], "LosingBranch");
    assert_eq!(value["media"][0]["reference"]["fileName"], "clip.mp4");
    assert_eq!(value["media"][0]["reference"]["sourceEpoch"], "3");
    assert_eq!(value["body"]["blocks"][0]["runs"][1]["bold"], true);
}

#[test]
fn a_broken_attachment_keeps_its_place_and_the_text() {
    let malformed = vec!["imeta".to_owned(), "v encrypted-media-v1".to_owned()];
    let mut row = record("id");
    row.source_epoch = Some(7);
    row.media = Some(json!({ "imeta": [imeta_tag(0x11, "image/png", "ok.png"), malformed] }));
    let value = shown(&row);
    assert_eq!(value["plaintext"], "**unchanged** message");
    assert_eq!(value["media"][0]["reference"]["fileName"], "ok.png");
    assert_eq!(value["media"][1]["rejection"]["kind"], "missingField");
}

#[test]
fn a_text_draws_the_pictures_of_its_custom_emoji_among_its_words() {
    let mut row = record("id");
    row.source_epoch = Some(7);
    row.plaintext = "hi :wave: and :gone:".into();
    let address = |byte: u8| format!("https://media.example/{}.bin", hex::encode([byte; 32]));
    row.media = Some(json!({ "imeta": [
        imeta_tag(0x11, "text/plain", "notes.txt"),
        imeta_tag(0x22, "image/png", "wave.png"),
        imeta_tag(0x33, "image/png", "party.png"),
    ] }));
    row.tags = [
        ("wave", 0x22),
        ("gone", 0x44),
        ("notes", 0x11),
        ("party", 0x33),
    ]
    .iter()
    .map(|(shortcode, byte)| vec!["emoji".to_owned(), (*shortcode).to_owned(), address(*byte)])
    .collect();
    let value = shown(&row);
    assert_eq!(
        value["textRuns"],
        json!([
            { "type": "text", "text": "hi " },
            { "type": "emoji", "shortcode": "wave", "attachment": 1 },
            { "type": "text", "text": " and :gone:" },
        ])
    );
    // A picture the text does not name is still an emoji's, and the file is no picture.
    assert_eq!(value["emojiPictures"], json!([1, 2]));
    row.deleted = true;
    assert_eq!(shown(&row)["textRuns"], Value::Null);
    row.deleted = false;
    row.plaintext = "no emoji".into();
    assert_eq!(shown(&row)["textRuns"], Value::Null);
}

#[test]
fn a_sticker_is_of_a_live_chat_message_only() {
    for (kind, tags, deleted, expected) in [
        (9, sticker_tags("wave"), false, json!("wave")),
        (7, sticker_tags("wave"), false, Value::Null),
        (9, Vec::new(), false, Value::Null),
        (9, sticker_tags("wave"), true, Value::Null),
    ] {
        let mut row = record("id");
        row.kind = kind;
        row.tags = tags.clone();
        row.deleted = deleted;
        row.reply_preview = Some(reply_preview(kind, tags, deleted));
        let value = shown(&row);
        assert_eq!(value["sticker"]["shortcode"], expected);
        assert_eq!(value["replyPreview"]["sticker"]["shortcode"], expected);
        assert_eq!(value["tags"], json!([]));
    }
}

#[test]
fn only_what_mdk_recorded_is_a_change_of_the_group() {
    let mut row = system_row();
    row.reactions
        .by_emoji
        .insert("👍".into(), vec!["aa".repeat(32); 5000]);
    let untrusted = wire(&fresh(&row, false));
    assert_eq!(untrusted["groupSystem"], Value::Null);
    assert_eq!(untrusted["tags"], json!([]));
    assert_eq!(untrusted["plaintext"], row.plaintext.as_str());
    assert_eq!(untrusted["body"]["blocks"], json!([]));
    let trusted = wire(&fresh(&row, true));
    assert_eq!(trusted["groupSystem"]["systemType"], "admin_added");
    assert_eq!(
        trusted["groupSystem"]["provenance"],
        "authenticatedGroupState"
    );
}

#[test]
fn a_poll_keeps_its_tally_and_this_accounts_vote() {
    let mut row = record("id");
    row.kind = 1068;
    row.poll = Some(app::PollProjection {
        question: "Which?".into(),
        options: vec![app::PollOptionResult {
            id: "up".into(),
            label: "Up".into(),
            votes: u64::MAX,
        }],
        poll_type: app::PollType::MultipleChoice,
        participants: 1,
        local_selection: vec!["up".into()],
        creator: "alice".into(),
        ends_at: Some(9),
        open: true,
    });
    assert_eq!(
        shown(&row)["poll"],
        json!({
            "question": "Which?",
            "options": [{ "id": "up", "label": "Up", "votes": u32::MAX }],
            "pollType": "multipleChoice",
            "participants": 1,
            "localSelection": ["up"],
            "creator": "alice",
            "endsAt": 9,
            "open": true,
            "pendingSelection": null,
        })
    );
    assert_eq!(
        serde_json::to_value(PollType::from(app::PollType::SingleChoice)).expect("wire"),
        "singleChoice"
    );
}

#[test]
fn imported_rows_say_where_they_came_from() {
    let mut row = record("id");
    row.imported_from = Some(app::HistoryImportSource {
        device_slot_id_hex: "77".repeat(32),
        device_label: "Phone".into(),
    });
    row.history_import_provenance = Some(app::HistoryImportProvenance::Device([0x12; 32]));
    let value = shown(&row);
    assert_eq!(
        value["importedFrom"],
        json!({ "deviceSlotIdHex": "77".repeat(32), "deviceLabel": "Phone" })
    );
    assert_eq!(
        value["historyImportProvenance"],
        json!({ "type": "device", "deviceSlotIdHex": "12".repeat(32) })
    );
    row.imported_from = None;
    row.history_import_provenance = Some(app::HistoryImportProvenance::Backup(
        app::BackupHistorySource {
            recovery_public_key: vec![2; 32],
            backup_id: [3; 16],
            head_sha256: [4; 32],
            written_at: 41,
        },
    ));
    let value = shown(&row);
    assert_eq!(value["importedFrom"], Value::Null);
    assert_eq!(
        value["historyImportProvenance"],
        json!({ "type": "backup", "source": {
            "recoveryPublicKeyHex": "02".repeat(32),
            "backupIdHex": "03".repeat(16),
            "headSha256Hex": "04".repeat(32),
            "writtenAt": 41,
        } })
    );
}

#[test]
fn chat_rows_keep_only_emoji_tags_and_custom_events_all() {
    let emoji = vec!["emoji".to_owned(), "party".into(), "https://blob/x".into()];
    let mut row = record("id");
    row.tags = vec![
        vec!["imeta".into(), "url https://blob/x".into()],
        vec!["p".into(), "ab".repeat(32)],
        vec!["emoji".into(), "short".into()],
        emoji.clone(),
    ];
    assert_eq!(shown(&row)["tags"], json!([{ "values": emoji }]));
    row.kind = cgka_traits::app_event::MARMOT_APP_EVENT_KIND_REACTION;
    assert_eq!(shown(&row)["tags"], json!([]));
    row.kind = 30402;
    assert_eq!(shown(&row)["tags"].as_array().map(Vec::len), Some(4));
    row.deleted = true;
    assert_eq!(shown(&row)["tags"], json!([]));
}

/// Converts a row, changes it, and says that the cache noticed.
fn noticed(
    cache: &mut ConversionCache,
    row: &mut app::TimelineMessageRecord,
    parsed_again: bool,
    change: impl FnOnce(&mut app::TimelineMessageRecord),
) {
    cache.row(row, false);
    let parses = cache.parses;
    change(row);
    let (cached, changed) = cache.row(row, false);
    assert!(changed);
    assert!(*cached == fresh(row, false), "the same as without a cache");
    assert_eq!(cache.parses - parses, usize::from(parsed_again));
    assert!(!cache.row(row, false).1, "and only once");
}

#[test]
fn every_visible_change_of_a_row_is_noticed_and_text_is_parsed_once() {
    let mut cache = ConversionCache::default();
    let mut row = record("id");
    let changes: [fn(&mut app::TimelineMessageRecord); 17] = [
        |row| row.client_token = Some("token".into()),
        |row| row.recipient_confirmed = true,
        |row| row.source_message_id_hex = Some("22".repeat(32)),
        |row| row.source_epoch = Some(2),
        |row| row.retention_seconds = Some(0),
        |row| row.retention_expires_at = Some(401),
        |row| row.timeline_at = 2,
        |row| row.reply_preview = Some(reply_preview(9, Vec::new(), false)),
        |row| row.media = Some(json!({ "imeta": [imeta_tag(1, "image/png", "a.png")] })),
        |row| {
            row.edit = Some(app::TimelineEditSummary {
                edit_count: 1,
                latest_edit_message_id_hex: "edit".into(),
                edited_at: 2,
            });
        },
        |row| row.has_reports = true,
        |row| row.has_reports = false,
        |row| row.deletion_source = app::DeletionSource::Admin,
        |row| row.invalidation_status = Some("LosingBranch".into()),
        |row| row.deleted = true,
        |row| {
            row.imported_from = Some(app::HistoryImportSource {
                device_slot_id_hex: "77".into(),
                device_label: "Phone".into(),
            });
        },
        |row| row.history_import_provenance = Some(app::HistoryImportProvenance::Device([1; 32])),
    ];
    for change in changes {
        noticed(&mut cache, &mut row, false, change);
    }
    noticed(&mut cache, &mut row, true, |row| {
        row.plaintext = "**edited**".into();
    });
    assert_eq!(cache.conversions, changes.len() + 2);
}

#[test]
fn a_renamed_device_and_a_moved_vote_are_noticed() {
    let mut cache = ConversionCache::default();
    let mut row = record("id");
    row.imported_from = Some(app::HistoryImportSource {
        device_slot_id_hex: "77".into(),
        device_label: "Phone".into(),
    });
    noticed(&mut cache, &mut row, false, |row| {
        row.imported_from.as_mut().expect("a device").device_label = "Old phone".into();
    });
    let mut poll = record("poll");
    poll.kind = 1068;
    poll.poll = Some(app::PollProjection {
        question: "Which?".into(),
        options: Vec::new(),
        poll_type: app::PollType::SingleChoice,
        participants: 0,
        local_selection: Vec::new(),
        creator: "alice".into(),
        ends_at: None,
        open: true,
    });
    noticed(&mut cache, &mut poll, false, |row| {
        row.poll.as_mut().expect("a poll").participants = 1;
    });
}

#[test]
fn what_a_window_does_not_show_is_neither_kept_nor_noticed() {
    let mut cache = ConversionCache::default();
    let mut rows: Vec<_> = (0..200).map(|id| record(&id.to_string())).collect();
    for row in &rows {
        assert!(cache.row(row, false).1);
    }
    assert_eq!((cache.conversions, cache.parses), (200, 200));
    rows[0]
        .reactions
        .by_emoji
        .insert("👍".into(), vec!["alice".into(); 5000]);
    rows[0].tags.push(vec!["irrelevant".into()]);
    for row in &rows {
        assert!(!cache.row(row, false).1);
    }
    assert_eq!((cache.conversions, cache.parses), (200, 200));
    rows[0].has_reports = true;
    cache.row(&rows[0], false);
    let kept = cache.source("0").expect("kept");
    assert!(kept.tags.is_empty() && kept.reactions.by_emoji.is_empty());

    cache.retain(&["0"].into());
    assert!(cache.source("0").is_some() && cache.source("1").is_none());
}

#[test]
fn a_row_that_stops_being_trusted_stops_being_a_change_of_the_group() {
    let row = system_row();
    let mut cache = ConversionCache::default();
    assert!(cache.row(&row, false).0.group_system.is_none());
    let (trusted, changed) = cache.row(&row, true);
    assert!(changed && trusted.group_system.is_some());
    let (untrusted, changed) = cache.row(&row, false);
    assert!(changed && untrusted.group_system.is_none());
    assert_eq!(cache.parses, 1);
}

#[test]
fn a_sticker_that_changes_or_goes_is_noticed() {
    let mut cache = ConversionCache::default();
    let mut row = record("id");
    row.tags = sticker_tags("wave");
    noticed(&mut cache, &mut row, false, |row| {
        row.tags = sticker_tags("nod");
    });
    noticed(&mut cache, &mut row, false, |row| row.tags.clear());
    let mut listing = record("listing");
    listing.kind = 30402;
    listing.tags = vec![vec!["price".into(), "100".into()]];
    noticed(&mut cache, &mut listing, false, |row| {
        row.tags[0][1] = "90".into();
    });
}

#[test]
fn nothing_private_is_in_debug_output() {
    let mut row = record("PRIVATE");
    row.client_token = Some("PRIVATE".into());
    row.plaintext = "PRIVATE".into();
    row.reply_preview = Some(reply_preview(9, sticker_tags("PRIVATE"), false));
    row.thread = Some(app::TimelineThreadRef {
        root_message_id_hex: "PRIVATE".into(),
        parent_message_id_hex: "PRIVATE".into(),
    });
    let shown = fresh(&row, false);
    let text = format!(
        "{shown:?} {:?} {:?} {:?}",
        shown.reply_preview, shown.body, shown.thread
    );
    assert!(
        !text.contains("PRIVATE") && !text.contains("original"),
        "{text}"
    );
}
