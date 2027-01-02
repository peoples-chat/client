// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests: ChatRowStatusPresentationTests and MessagePreviewBodyTests, as
// src/features/chats/rules.test.ts read them.

use marmot_app as app;

use super::*;
use crate::chats::list::{
    ChatListDraftPreview, ChatListMessageDeliveryState, PresentedChatRow, presented_row,
};

const OWN: &str = "abababababababababababababababababababababababababababababababab";
const OTHER: &str = "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd";

fn names() -> RowNames {
    RowNames::new(OWN, BTreeMap::from([(OTHER.to_owned(), "Mum".to_owned())]))
}

/// A group's row; `change` sets more of MDK's row.
fn row(change: impl FnOnce(&mut app::ChatListRow)) -> ChatListRow {
    let mut native = presented_row("11");
    change(&mut native.row);
    PresentedChatRow::from(native).row
}

fn direct(row: &mut app::ChatListRow) {
    row.conversation_kind = app::ChatConversationKind::Direct;
}

/// A message "Dinner?" from Mor.
fn message() -> ChatListMessagePreview {
    ChatListMessagePreview {
        group_system: None,
        message_id_hex: "ee".repeat(32),
        sender: "ef".repeat(32),
        sender_display_name: Some("Mor".to_owned()),
        plaintext: "Dinner?".to_owned(),
        kind: MARMOT_APP_EVENT_KIND_CHAT,
        sticker: None,
        timeline_at: 1,
        retention_seconds: None,
        retention_expires_at: None,
        deleted: false,
        deletion_source: DeletionSource::Unknown,
        attachment_kind: None,
        attachment_count: 0,
        delivery_state: ChatListMessageDeliveryState::NotApplicable,
        radio: None,
    }
}

/// What a group's row with `last` says.
fn said(mut chat: ChatListRow, last: ChatListMessagePreview) -> RowSaying {
    chat.last_message = Some(last);
    saying_of(&chat, &SelectedChatPreview::Message, &names())
}

fn content(last: ChatListMessagePreview) -> PreviewContent {
    match said(row(direct), last) {
        RowSaying::Message { content, .. } => content,
        other => panic!("not a message: {other:?}"),
    }
}

#[test]
fn the_state_is_an_invitation_before_anything_unread() {
    let badge = |change: fn(&mut app::ChatListRow)| badge_of(&row(change));
    assert_eq!(
        badge(|row| {
            row.pending_confirmation = true;
            row.has_unread = true;
        }),
        Some(RowBadge::Invitation)
    );
    assert_eq!(
        badge(|row| {
            row.has_unread = true;
            row.unread_count = 3;
        }),
        Some(RowBadge::Unread { count: 3 })
    );
    assert_eq!(
        badge(|row| row.manually_marked_unread = true),
        Some(RowBadge::Unread { count: 0 })
    );
    assert_eq!(badge(|_| {}), None);
}

#[test]
fn an_ended_chat_says_so_beside_its_title_and_in_place_of_its_preview() {
    let status = |change: fn(&mut app::ChatListRow)| status_of(&row(change));
    assert_eq!(
        status(|row| {
            row.disbanding = true;
            row.self_membership = app::SelfMembership::Left;
        }),
        Some(RowStatus::Disbanding)
    );
    assert_eq!(
        status(|row| row.lifecycle_state = cgka_traits::GroupLifecycleState::Disbanded),
        Some(RowStatus::Disbanded)
    );
    assert_eq!(
        status(|row| row.leave_requested_at_ms = Some(1)),
        Some(RowStatus::Leaving)
    );
    assert_eq!(
        status(|row| row.self_membership = app::SelfMembership::Left),
        Some(RowStatus::Left)
    );
    assert_eq!(
        status(|row| row.self_membership = app::SelfMembership::DeviceRemoved),
        Some(RowStatus::Removed)
    );
    assert_eq!(status(|row| row.pending_confirmation = true), None);

    // An ended membership before a leave under way and an invitation.
    let left = row(|row| {
        row.self_membership = app::SelfMembership::Left;
        row.leave_requested_at_ms = Some(1);
        row.pending_confirmation = true;
    });
    assert_eq!(said(left, message()), RowSaying::Left);
    let leaving = row(|row| {
        row.leave_requested_at_ms = Some(1);
        row.pending_confirmation = true;
    });
    assert_eq!(said(leaving, message()), RowSaying::Leaving);
    let removed = row(|row| row.self_membership = app::SelfMembership::Removed);
    assert_eq!(said(removed, message()), RowSaying::Removed);
    // Also when MDK selected a message.
    let invited = row(|row| row.pending_confirmation = true);
    assert_eq!(said(invited, message()), RowSaying::Request);
}

#[test]
fn the_sender_is_named_in_a_group_by_the_accounts_name_for_them_first_and_you_are_you() {
    let from = |chat: ChatListRow, last: ChatListMessagePreview| match said(chat, last) {
        RowSaying::Message { from, .. } => from,
        other => panic!("not a message: {other:?}"),
    };
    let member = |name: &str| PreviewSender::Member {
        name: Some(name.to_owned()),
    };
    assert_eq!(from(row(|_| {}), message()), member("Mor"));
    let named = ChatListMessagePreview {
        sender: OTHER.to_uppercase(),
        ..message()
    };
    assert_eq!(from(row(|_| {}), named), member("Mum"));
    let mine = ChatListMessagePreview {
        sender: OWN.to_owned(),
        ..message()
    };
    assert_eq!(from(row(|_| {}), mine), PreviewSender::You);
    let nameless = ChatListMessagePreview {
        sender_display_name: Some(" \u{200b}".to_owned()),
        ..message()
    };
    assert_eq!(
        from(row(|_| {}), nameless),
        PreviewSender::Member { name: None }
    );
    assert_eq!(from(row(direct), message()), PreviewSender::Peer);
}

#[test]
fn the_draft_comes_first_then_nothing_or_the_message() {
    let draft = |text: &str, count, kind| SelectedChatPreview::Draft {
        draft: ChatListDraftPreview {
            text: text.to_owned(),
            text_truncated: false,
            attachment_count: count,
            attachment_kind: kind,
        },
    };
    let mut chat = row(|_| {});
    chat.last_message = Some(message());
    let saying = |preview| saying_of(&chat, &preview, &names());
    assert_eq!(
        saying(draft(" I will\nbe late ", 0, None)),
        RowSaying::Draft {
            text: Some("I will be late".to_owned()),
            attachments: None
        }
    );
    assert_eq!(
        saying(draft("", 2, Some(ChatListAttachmentKind::Photo))),
        RowSaying::Draft {
            text: None,
            attachments: Some(Attachments {
                kind: Some(ChatListAttachmentKind::Photo),
                count: 2
            })
        }
    );
    // A draft with nothing in it is none.
    assert!(matches!(
        saying(draft(" ", 0, None)),
        RowSaying::Message { .. }
    ));
    assert_eq!(saying(SelectedChatPreview::Empty), RowSaying::Empty);
    let nothing = row(|_| {});
    assert_eq!(
        saying_of(&nothing, &SelectedChatPreview::Message, &names()),
        RowSaying::Empty
    );
}

#[test]
fn it_says_what_kind_of_message_it_is_and_never_shows_what_it_cannot() {
    let with = |change: fn(&mut ChatListMessagePreview)| {
        let mut last = message();
        change(&mut last);
        content(last)
    };
    assert_eq!(
        with(|last| {
            last.deleted = true;
            last.attachment_count = 1;
        }),
        PreviewContent::Deleted { by_admin: false }
    );
    assert_eq!(
        with(|last| {
            last.deleted = true;
            last.deletion_source = DeletionSource::Admin;
        }),
        PreviewContent::Deleted { by_admin: true }
    );
    assert_eq!(with(|last| last.kind = 30_023), PreviewContent::Unsupported);
    assert_eq!(
        with(|last| {
            last.kind = MARMOT_APP_EVENT_KIND_POLL;
            last.plaintext = "Friday\nor Saturday?".to_owned();
        }),
        PreviewContent::Poll {
            question: Some("Friday or Saturday?".to_owned())
        }
    );
    assert_eq!(
        with(|last| last.kind = KIND_COMMENT),
        PreviewContent::Text {
            text: Some("Dinner?".to_owned())
        }
    );
    assert_eq!(
        with(|last| {
            last.kind = MARMOT_APP_EVENT_KIND_AGENT_ITEM;
            last.plaintext = r#"{"text":" ","preview":"Reading\nfiles"}"#.to_owned();
        }),
        PreviewContent::Agent {
            text: Some("Reading files".to_owned())
        }
    );
    assert_eq!(
        with(|last| {
            last.kind = MARMOT_APP_EVENT_KIND_AGENT_REQUEST;
            last.plaintext = "not json".to_owned();
        }),
        PreviewContent::Agent { text: None }
    );
    assert_eq!(
        with(|last| {
            last.plaintext = String::new();
            last.sticker = Some(crate::chats::list::StickerRef {
                pack_coordinate: "p".to_owned(),
                shortcode: "s".to_owned(),
                plaintext_sha256: "h".to_owned(),
            });
        }),
        PreviewContent::Sticker
    );
    assert_eq!(
        with(|last| last.plaintext = String::new()),
        PreviewContent::NoText { attachments: None }
    );
    assert_eq!(
        with(|last| {
            last.kind = MARMOT_APP_EVENT_KIND_GROUP_SYSTEM;
            last.plaintext = "{}".to_owned();
        }),
        PreviewContent::GroupSystem {
            event: None,
            sender: "ef".repeat(32)
        }
    );
    assert_eq!(
        with(|last| last.plaintext =
            "https://media.giphy.com/media/abc/giphy.gif\nvia GIPHY".to_owned()),
        PreviewContent::Gif
    );
}

#[test]
fn a_shared_place_or_person_is_said_to_be_one_but_not_a_caption_or_a_deleted_one() {
    let text = |plaintext: &str| {
        content(ChatListMessagePreview {
            plaintext: plaintext.to_owned(),
            ..message()
        })
    };
    let place = "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954";
    assert_eq!(text(place), PreviewContent::Location);
    let npub = PublicKey::from_hex(OTHER)
        .expect("a key")
        .to_bech32()
        .expect("npub");
    assert_eq!(
        text(&format!("nostr:{npub}")),
        PreviewContent::Contact { npub: npub.clone() }
    );
    assert_eq!(
        text(&format!("Here: {place}")),
        PreviewContent::Text {
            text: Some(format!("Here: {place}"))
        }
    );
    let caption = content(ChatListMessagePreview {
        plaintext: place.to_owned(),
        attachment_kind: Some(ChatListAttachmentKind::Photo),
        attachment_count: 1,
        ..message()
    });
    assert!(matches!(caption, PreviewContent::Text { .. }));
    let deleted = content(ChatListMessagePreview {
        plaintext: place.to_owned(),
        deleted: true,
        ..message()
    });
    assert_eq!(deleted, PreviewContent::Deleted { by_admin: false });
}

#[test]
fn a_messages_attachments_are_given_for_its_icon_unless_it_was_deleted() {
    let attachments = |deleted| match said(
        row(direct),
        ChatListMessagePreview {
            attachment_kind: Some(ChatListAttachmentKind::Video),
            attachment_count: 2,
            deleted,
            ..message()
        },
    ) {
        RowSaying::Message { attachments, .. } => attachments,
        other => panic!("not a message: {other:?}"),
    };
    assert_eq!(
        attachments(false),
        Some(Attachments {
            kind: Some(ChatListAttachmentKind::Video),
            count: 2
        })
    );
    assert_eq!(attachments(true), None);
}

#[test]
fn the_title_is_the_accounts_name_for_the_person_then_the_note_to_self_then_mdks() {
    let literal = |text: &str| PresentationText::Literal {
        text: text.to_owned(),
    };
    let title =
        |text: &PresentationText, source, note| title_of(text, source, Some(OTHER), note, &names());
    let named = |name: &str| ChatTitle::Named {
        name: name.to_owned(),
    };
    assert_eq!(
        title(&literal("Astrid"), PresentationSource::PeerProfile, false),
        ChatTitle::Nickname {
            name: "Mum".to_owned()
        }
    );
    // A group is called by its name, whoever it was made with.
    assert_eq!(
        title(&literal("Familien"), PresentationSource::Group, false),
        named("Familien")
    );
    assert_eq!(
        title(&literal("Note to self"), PresentationSource::Group, true),
        ChatTitle::NoteToSelf
    );
    assert_eq!(
        title(&literal(" "), PresentationSource::Group, false),
        ChatTitle::UnnamedGroup
    );
    let stranger = title_of(
        &literal("npub1xyz"),
        PresentationSource::PeerFallback,
        Some("12"),
        false,
        &names(),
    );
    assert_eq!(stranger, ChatTitle::UnknownUser);
    assert_eq!(
        title(
            &PresentationText::UnnamedGroup {
                member_count: Some(3)
            },
            PresentationSource::Group,
            false
        ),
        ChatTitle::UnnamedGroup
    );
    assert_eq!(
        title(
            &PresentationText::UnavailableConversation,
            PresentationSource::Group,
            false
        ),
        ChatTitle::Unavailable
    );
}

#[test]
fn they_go_on_the_wire_as_the_page_reads_them() {
    let value = serde_json::to_value(RowSaying::Message {
        from: PreviewSender::Member { name: None },
        content: PreviewContent::Deleted { by_admin: true },
        attachments: None,
    })
    .expect("serialise");
    assert_eq!(
        value,
        serde_json::json!({
            "type": "message",
            "from": { "type": "member", "name": null },
            "content": { "type": "deleted", "byAdmin": true },
            "attachments": null
        })
    );
    let badge = serde_json::to_value(RowBadge::Unread { count: 2 }).expect("serialise");
    assert_eq!(badge, serde_json::json!({ "type": "unread", "count": 2 }));
}
