// SPDX-License-Identifier: AGPL-3.0-only
//! What a message is, whose it is and how far it got. The cases are those of the page's tests of `messageKind`,
//! `deliveryState`, `agentEvent` and `unsupportedEvent` (src/features/conversation/messages/rules.test.ts) before they moved.

use serde_json::json;

use super::*;
use crate::conversation::timeline::tests::record;

const ALICE: &str = "3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d";

fn row(kind: u64, plaintext: &str) -> app::TimelineMessageRecord {
    let mut row = record(&"ab".repeat(32));
    row.kind = kind;
    row.plaintext = plaintext.to_owned();
    row
}

fn of(row: &app::TimelineMessageRecord) -> MessageContent {
    content(&Row::of(row, false))
}

#[test]
fn a_kind_is_what_the_page_draws_and_never_a_number() {
    assert_eq!(of(&row(9, "hello")), MessageContent::Text);
    assert_eq!(of(&row(1068, "Lunch?")), MessageContent::Poll);
    assert_eq!(of(&row(1210, "")), MessageContent::System);
    assert_eq!(of(&row(10, "{}")), MessageContent::Call);
    for control in [5, 7, 1009] {
        assert_eq!(of(&row(control, "")), MessageContent::Hidden, "{control}");
    }
    // A comment is a message of a thread, or one MDK read as a chat message's; another app's is not.
    let mut comment = row(1111, "an answer");
    assert!(matches!(
        of(&comment),
        MessageContent::Unsupported { kind: 1111, .. }
    ));
    assert_eq!(content(&Row::of(&comment, true)), MessageContent::Text);
    comment.thread = Some(
        serde_json::from_value(
            json!({ "root_message_id_hex": "aa", "parent_message_id_hex": "aa" }),
        )
        .expect("a thread"),
    );
    assert_eq!(of(&comment), MessageContent::Text);
}

#[test]
fn what_is_deleted_says_so_and_a_line_stays_a_line() {
    for kind in [9, 1068, 30023, 1201] {
        let mut gone = row(kind, "");
        gone.deleted = true;
        assert_eq!(of(&gone), MessageContent::Deleted, "{kind}");
    }
    let mut gone = row(1210, "");
    gone.deleted = true;
    assert_eq!(of(&gone), MessageContent::System);
    let mut gone = row(1202, "");
    gone.deleted = true;
    assert_eq!(of(&gone), MessageContent::Hidden);
}

#[test]
fn a_text_that_is_a_place_a_person_or_a_gif_says_which() {
    assert_eq!(
        of(&row(
            9,
            "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954"
        )),
        MessageContent::Location {
            latitude: "52.520008".into(),
            longitude: "13.404954".into()
        }
    );
    let npub = PublicKey::from_hex(ALICE).unwrap().to_bech32().unwrap();
    assert_eq!(
        of(&row(9, &format!("nostr:{npub}"))),
        MessageContent::Contact {
            account_id_hex: ALICE.into(),
            npub: npub.clone()
        }
    );
    assert_eq!(
        of(&row(
            9,
            "https://media.giphy.com/media/x/giphy.gif\nvia GIPHY · Ana"
        )),
        MessageContent::RemoteGif {
            url: "https://media.giphy.com/media/x/giphy.gif".into(),
            attribution: Some("Ana".into()),
            playable: true
        }
    );
    assert_eq!(
        of(&row(9, &format!("Say hi to nostr:{npub}"))),
        MessageContent::Text
    );
    // Only a chat message is read so.
    assert!(matches!(
        of(&row(30023, &format!("nostr:{npub}"))),
        MessageContent::Unsupported { .. }
    ));
}

#[test]
fn an_agent_says_what_it_does_in_a_line_and_how_far_it_got() {
    let activity = |payload: serde_json::Value| of(&row(1201, &payload.to_string()));
    assert_eq!(
        activity(json!({ "text": "Reading the docs", "status": " Thinking " })),
        MessageContent::AgentActivity {
            text: "Reading the docs".into(),
            status: AgentStatus::Thinking
        }
    );
    assert_eq!(
        activity(json!({ "text": "  ", "preview": "Plan\nnext", "status": "in_progress" })),
        MessageContent::AgentActivity {
            text: "Plan next".into(),
            status: AgentStatus::Working {
                label: Some("In Progress".into())
            }
        }
    );
    assert_eq!(
        activity(json!({ "text": "Done it", "status": "completed" })),
        MessageContent::AgentActivity {
            text: "Done it".into(),
            status: AgentStatus::Done
        }
    );
    assert_eq!(
        activity(json!({ "text": "Hm", "status": "waiting_for_input" })),
        MessageContent::AgentActivity {
            text: "Hm".into(),
            status: AgentStatus::Other {
                label: Some("Waiting For Input".into())
            }
        }
    );
    // Nothing to say, or no object: nothing is drawn.
    assert_eq!(
        activity(json!({ "status": "done" })),
        MessageContent::Hidden
    );
    assert_eq!(of(&row(1201, "not json")), MessageContent::Hidden);
    assert_eq!(of(&row(1201, "[1]")), MessageContent::Hidden);
    assert_eq!(
        of(&row(
            1201,
            &format!("{{\"text\":\"{}\"}}", "a".repeat(64 * 1024))
        )),
        MessageContent::Hidden
    );

    let operation = |payload: serde_json::Value| of(&row(1202, &payload.to_string()));
    assert_eq!(
        operation(json!({ "text": "Ran tests", "name": "run_tests", "event_type": "tool_call" })),
        MessageContent::AgentOperation {
            text: "Ran tests".into(),
            label: Some("run tests".into()),
            operation: AgentOperation::ToolCall
        }
    );
    assert_eq!(
        operation(json!({ "text": "Asked", "event_type": "needs_review" })),
        MessageContent::AgentOperation {
            text: "Asked".into(),
            label: Some("Needs Review".into()),
            operation: AgentOperation::Other
        }
    );
}

#[test]
fn another_app_s_event_says_its_kind_title_and_summary_and_shows_itself() {
    let mut event = row(30023, "Long \"form\"\n");
    event.sender = ALICE.into();
    event.timeline_at = 1_700_000_000;
    event.tags = vec![
        vec!["title".into(), "A  title".into()],
        vec!["subject".into(), "The subject".into()],
        vec!["alt".into(), "An article".into()],
        vec!["d".into()],
    ];
    let MessageContent::Unsupported {
        kind,
        title,
        summary,
        json,
    } = of(&event)
    else {
        panic!("an event of another app");
    };
    assert_eq!(
        (kind, title.as_deref(), summary.as_deref()),
        (30023, Some("The subject"), Some("An article"))
    );
    assert_eq!(
        json,
        format!(
            "{{\n  \"id\": \"{id}\",\n  \"pubkey\": \"{ALICE}\",\n  \"created_at\": 1700000000,\n  \"kind\": 30023,\n  \"tags\": [\n    [\"title\", \"A  title\"],\n    [\"subject\", \"The subject\"],\n    [\"alt\", \"An article\"],\n    [\"d\"]\n  ],\n  \"content\": \"Long \\\"form\\\"\\n\"\n}}",
            id = "ab".repeat(32)
        )
    );
    event.tags.clear();
    let MessageContent::Unsupported { title, json, .. } = of(&event) else {
        panic!("an event of another app");
    };
    assert_eq!(title, None);
    assert!(json.contains("\"tags\": [],"));
}

#[test]
fn a_send_a_recipient_confirmed_is_sent_also_when_it_failed() {
    let mut sent = row(9, "hi");
    sent.direction = "sent".into();
    sent.sender = ALICE.into();
    assert_eq!(delivery(&sent, Some(ALICE)), Delivery::Sending);
    sent.source_message_id_hex = Some("cd".repeat(32));
    assert_eq!(delivery(&sent, Some(ALICE)), Delivery::Sent);
    sent.source_message_id_hex = None;
    sent.invalidation_status = Some("local_publish_failed".into());
    assert_eq!(delivery(&sent, Some(ALICE)), Delivery::Failed);
    // Question Q4: the confirmation wins.
    sent.recipient_confirmed = true;
    assert_eq!(delivery(&sent, Some(ALICE)), Delivery::Sent);
    sent.invalidation_status = None;
    assert_eq!(delivery(&sent, Some(ALICE)), Delivery::Sent);

    // What another device of the account sent is the account's, and sent unless it was invalidated.
    let mut elsewhere = row(9, "hi");
    elsewhere.sender = ALICE.to_uppercase();
    assert!(is_mine(
        &elsewhere.direction,
        &elsewhere.sender,
        Some(ALICE)
    ));
    assert_eq!(delivery(&elsewhere, Some(ALICE)), Delivery::Sent);
    elsewhere.invalidation_status = Some("LosingBranch".into());
    assert_eq!(delivery(&elsewhere, Some(ALICE)), Delivery::Received);
    assert_eq!(delivery(&elsewhere, None), Delivery::Received);
    assert!(!is_mine("received", "bob", Some(ALICE)));
}
