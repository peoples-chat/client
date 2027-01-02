// SPDX-License-Identifier: AGPL-3.0-only
// Tests translated from White Noise: whitenoise-ios/whitenoise-iosTests (LocalNotificationProjection,
// NotificationPreviewMode and ApplicationBadgeCount tests), as behaviour, not line by line.

use marmot_app::NotificationTrigger;

use super::*;
use crate::notify::fixtures::{ALICE, ME, no_nickname, update};

use NotificationPreviewMode::{Generic, SenderAndMessage, SenderOnly};

fn alice() -> NotificationName {
    NotificationName::Name("Alice".into())
}

fn text(value: &str) -> NotificationPreview {
    NotificationPreview::Text(value.into())
}

fn climbers() -> NotificationText {
    NotificationText::GroupName {
        name: "Climbers".into(),
    }
}

fn present(update: &NotificationUpdate, mode: NotificationPreviewMode) -> NotificationPresentation {
    make_presentation(update, &no_nickname, mode).expect("a presentation")
}

#[test]
fn the_account_s_own_messages_never_notify() {
    let mut own = update("g1", "m1", 1);
    own.is_from_self = true;
    assert_eq!(
        make_presentation(&own, &no_nickname, SenderAndMessage),
        None
    );
}

#[test]
fn a_group_message_shows_the_group_the_sender_and_the_text() {
    let shown = present(&update("g1", "m1", 1_000), SenderAndMessage);
    assert_eq!(shown.title, climbers());
    assert_eq!(
        shown.body,
        NotificationText::SenderSaid {
            sender: alice(),
            preview: text("see you at the wall")
        }
    );
    assert_eq!(shown.identifier, "key-g1-m1");
    assert_eq!(shown.thread_identifier, "conv-g1");
    assert_eq!(shown.route.message_id_hex.as_deref(), Some("m1"));
    assert_eq!(shown.timestamp, EpochMs(1_000));
    assert_eq!(shown.category, Some(NotificationCategory::Message));
    assert_eq!(shown.sender_name, Some(alice()));
    assert_eq!(shown.sender_account_id_hex.as_deref(), Some(ALICE));
    assert_eq!(
        shown.sender_picture_url.as_deref(),
        Some("https://example.com/alice.png")
    );
    assert!(shown.is_group_conversation);
    assert_eq!(shown.account_id_hex, ME);
}

#[test]
fn a_mention_says_so_and_a_group_without_a_name_is_a_group_message() {
    let mut mention = update("g1", "m1", 1);
    mention.is_mention = true;
    mention.group_name = Some(" \u{200B} ".into());
    let shown = present(&mention, SenderAndMessage);
    assert_eq!(shown.title, NotificationText::GroupMessage);
    assert_eq!(
        shown.body,
        NotificationText::MentionedYouWith {
            sender: alice(),
            preview: text("see you at the wall")
        }
    );
    assert!(shown.is_mention);
    assert_eq!(
        present(&mention, SenderOnly).body,
        NotificationText::MentionedYou { sender: alice() }
    );
}

#[test]
fn a_direct_message_is_titled_with_the_sender() {
    let mut direct = update("g1", "m1", 1);
    direct.is_dm = true;
    let shown = present(&direct, SenderAndMessage);
    assert_eq!(shown.title, NotificationText::Person { name: alice() });
    assert_eq!(
        shown.body,
        NotificationText::Preview {
            preview: text("see you at the wall")
        }
    );
    assert!(!shown.is_group_conversation);
    assert_eq!(
        present(&direct, SenderOnly).body,
        NotificationText::NewEncryptedMessage
    );
}

#[test]
fn sender_only_hides_the_text_and_generic_hides_everything() {
    let message = update("g1", "m1", 1);
    let sender_only = present(&message, SenderOnly);
    assert_eq!(sender_only.title, climbers());
    assert_eq!(
        sender_only.body,
        NotificationText::SentAMessage { sender: alice() }
    );
    assert_eq!(sender_only.sender_name, Some(alice()));

    let generic = present(&message, Generic);
    assert_eq!(
        (generic.title, generic.body),
        (
            NotificationText::AppName,
            NotificationText::NewEncryptedMessage
        )
    );
    assert_eq!(generic.sender_name, None);
    assert_eq!(generic.sender_account_id_hex, None);
    assert_eq!(generic.sender_picture_url, None);
    assert!(!generic.is_group_conversation);
    // Still routed to its chat, and still a mention or not.
    assert_eq!(generic.route.group_id_hex, "g1");
}

#[test]
fn a_reaction_names_the_emoji_and_the_message_it_is_for() {
    let mut reaction = update("g1", "m1", 1);
    reaction.reaction_emoji = Some(" 🔥 ".into());
    reaction.reacted_to_preview = Some("the route".into());
    assert_eq!(
        present(&reaction, SenderAndMessage).body,
        NotificationText::SenderReactedTo {
            sender: alice(),
            emoji: "🔥".into(),
            target: text("the route")
        }
    );
    reaction.reacted_to_preview = None;
    assert_eq!(
        present(&reaction, SenderAndMessage).body,
        NotificationText::SenderReacted {
            sender: alice(),
            emoji: "🔥".into()
        }
    );
    reaction.is_dm = true;
    assert_eq!(
        present(&reaction, SenderAndMessage).body,
        NotificationText::Reacted {
            emoji: "🔥".into()
        }
    );
    // Without the text, a reaction is a message like any other.
    assert_eq!(
        present(&reaction, SenderOnly).body,
        NotificationText::NewEncryptedMessage
    );
    reaction.reaction_emoji = Some("\u{200B}".into());
    assert_eq!(
        present(&reaction, SenderAndMessage).body,
        NotificationText::Preview {
            preview: text("see you at the wall")
        }
    );
}

#[test]
fn invites_and_membership_notices_have_their_own_words_and_no_actions_or_picture() {
    let mut invite = update("g1", "m1", 1);
    invite.trigger = NotificationTrigger::GroupInvite;
    let shown = present(&invite, SenderAndMessage);
    assert_eq!(
        (shown.title, shown.body),
        (
            NotificationText::GroupInvite,
            NotificationText::InvitationTo {
                group: "Climbers".into()
            }
        )
    );
    assert_eq!(shown.category, None);
    assert_eq!(shown.sender_picture_url, None);
    invite.group_name = None;
    assert_eq!(
        present(&invite, SenderAndMessage).body,
        NotificationText::OpenToViewInvite
    );

    for (trigger, body) in [
        (
            NotificationTrigger::RemovedFromGroup,
            NotificationText::RemovedFromChat,
        ),
        (NotificationTrigger::MadeAdmin, NotificationText::NowAdmin),
        (
            NotificationTrigger::RemovedAsAdmin,
            NotificationText::NoLongerAdmin,
        ),
    ] {
        let mut notice = update("g1", "m1", 1);
        notice.trigger = trigger;
        let shown = present(&notice, SenderAndMessage);
        assert_eq!((shown.title, shown.body), (climbers(), body.clone()));
        notice.group_name = None;
        assert_eq!(
            present(&notice, SenderAndMessage).title,
            NotificationText::AppName
        );
    }
}

#[test]
fn previews_are_one_line_of_240_and_stickers_gifs_and_times_are_shown_as_such() {
    let mut message = update("g1", "m1", 1);
    message.preview_text = Some(format!("line one\n\nline two {}", "x".repeat(400)));
    let NotificationText::SenderSaid {
        preview: NotificationPreview::Text(preview),
        ..
    } = present(&message, SenderAndMessage).body
    else {
        panic!("a text preview");
    };
    assert!(preview.starts_with("line one line two"));
    assert_eq!(preview.chars().count(), MAX_PREVIEW_LENGTH);

    message.preview_text = Some(String::new());
    message.sticker = Some(marmot_app::AppStickerRef {
        pack_coordinate: String::new(),
        shortcode: String::new(),
        plaintext_sha256: String::new(),
    });
    assert_eq!(
        present(&message, SenderAndMessage).body,
        NotificationText::SenderSaid {
            sender: alice(),
            preview: NotificationPreview::Sticker
        }
    );

    message.sticker = None;
    message.preview_text = Some("https://media.giphy.com/media/a/giphy.gif\nvia GIPHY".into());
    assert_eq!(
        present(&message, SenderAndMessage).body,
        NotificationText::SenderSaid {
            sender: alice(),
            preview: NotificationPreview::Gif
        }
    );

    message.preview_text = Some("at <t:0:t>".into());
    assert_eq!(
        present(&message, SenderAndMessage).body,
        NotificationText::SenderSaid {
            sender: alice(),
            preview: text("at 1970-01-01 00:00 UTC")
        }
    );
}

/// Design audit P3: a shared location or person reads as what it is, never as its maps link or key.
#[test]
fn a_shared_location_or_contact_is_named_not_shown_as_its_link() {
    use nostr::prelude::{PublicKey, ToBech32};
    let mut message = update("g1", "m1", 1);
    message.preview_text =
        Some("Location: https://maps.google.com/maps?q=52.520008,13.404954".into());
    assert_eq!(
        present(&message, SenderAndMessage).body,
        NotificationText::SenderSaid {
            sender: alice(),
            preview: NotificationPreview::Location
        }
    );
    message.is_dm = true;
    message.preview_text =
        Some("https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954".into());
    let shown = present(&message, SenderAndMessage);
    assert_eq!(
        shown.body,
        NotificationText::Preview {
            preview: NotificationPreview::Location
        }
    );
    assert_eq!(shown.body.english(), "Location");

    let npub = PublicKey::from_hex(ALICE).unwrap().to_bech32().unwrap();
    message.preview_text = Some(format!("nostr:{npub}"));
    // Without a name of the user's own for the person, the notification says only that it is a contact.
    let shown = present(&message, SenderAndMessage);
    assert_eq!(
        shown.body,
        NotificationText::Preview {
            preview: NotificationPreview::Contact
        }
    );
    assert_eq!(shown.body.english(), "Contact");
    let nickname = |receiver: &str, person: &str| {
        (receiver == ME && person == ALICE).then(|| "Ali".to_owned())
    };
    let shown = make_presentation(&message, &nickname, SenderAndMessage).unwrap();
    assert_eq!(
        shown.body,
        NotificationText::Preview {
            preview: NotificationPreview::ContactNamed("Ali".into())
        }
    );
    assert_eq!(shown.body.english(), "Contact: Ali");

    // A reaction to one names it too.
    message.is_dm = false;
    message.preview_text = None;
    message.reaction_emoji = Some("👍".into());
    message.reacted_to_preview = Some("https://maps.apple.com/?ll=52.5,13.4".into());
    assert_eq!(
        present(&message, SenderAndMessage).body,
        NotificationText::SenderReactedTo {
            sender: alice(),
            emoji: "👍".into(),
            target: NotificationPreview::Location
        }
    );

    // Words with the link are a message like any other.
    message.reaction_emoji = None;
    message.preview_text = Some("Here: https://maps.apple.com/?ll=52.5,13.4".into());
    assert_eq!(
        present(&message, SenderAndMessage).body,
        NotificationText::SenderSaid {
            sender: alice(),
            preview: text("Here: https://maps.apple.com/?ll=52.5,13.4")
        }
    );
}

#[test]
fn a_nickname_wins_over_the_profile_name_and_a_sender_without_one_is_a_short_npub() {
    let message = update("g1", "m1", 1);
    let nickname = |receiver: &str, sender: &str| {
        (receiver == ME && sender == ALICE).then(|| "Ali (climbing)".to_owned())
    };
    let shown = make_presentation(&message, &nickname, SenderOnly).unwrap();
    assert_eq!(
        shown.sender_name,
        Some(NotificationName::Name("Ali (climbing)".into()))
    );

    let invisible = |_: &str, _: &str| Some("\u{200B} \u{2060}".to_owned());
    assert_eq!(
        make_presentation(&message, &invisible, SenderOnly)
            .unwrap()
            .sender_name,
        Some(alice()),
        "a nickname of nothing gives way to the profile name"
    );

    let mut nameless = update("g1", "m1", 1);
    nameless.sender.display_name = None;
    let Some(NotificationName::Npub(npub)) = present(&nameless, SenderOnly).sender_name else {
        panic!("an npub");
    };
    assert!(npub.starts_with("npub1"));

    nameless.sender.account_id_hex = "not a key".into();
    assert_eq!(
        present(&nameless, SenderOnly).sender_name,
        Some(NotificationName::Someone)
    );
}

#[test]
fn only_a_public_https_picture_of_a_message_sender_is_passed_on() {
    let mut message = update("g1", "m1", 1);
    message.sender.picture_url = Some("http://example.com/a.png".into());
    assert_eq!(present(&message, SenderAndMessage).sender_picture_url, None);
    message.sender.picture_url = Some("https://192.168.0.1/a.png".into());
    assert_eq!(present(&message, SenderAndMessage).sender_picture_url, None);
    // As before a fetch (Q5): special-purpose IPv6 blocks, a backslash and a space are refused too.
    for refused in [
        "https://[100::1]/a.png",
        "https://[64:ff9b:1::1]/a.png",
        "https://cdn.example\\@127.0.0.1/a.png",
        "https://cdn.example/a b.png",
    ] {
        message.sender.picture_url = Some(refused.into());
        let shown = present(&message, SenderAndMessage).sender_picture_url;
        assert_eq!(shown, None, "{refused}");
    }
    message.sender.picture_url = Some(" https://cdn.example/a.png ".into());
    assert_eq!(
        present(&message, SenderAndMessage)
            .sender_picture_url
            .as_deref(),
        Some("https://cdn.example/a.png")
    );
}

#[test]
fn ids_fall_back_to_account_chat_and_message_or_time() {
    let mut message = update("g1", "m1", 77);
    message.notification_key.clear();
    message.conversation_key.clear();
    assert_eq!(notification_identifier(&message), "me:g1:m1");
    assert_eq!(thread_identifier(&message), "me:g1");
    message.message_id_hex = None;
    assert_eq!(notification_identifier(&message), "me:g1:77");
    let shown = present(&message, SenderAndMessage);
    assert_eq!(shown.category, None);
    assert_eq!(shown.route.notification_key, "me:g1:77");
}

#[test]
fn the_badge_adds_accounts_counts_one_for_unread_without_count_and_does_not_overflow() {
    let totals = |unread_count, attention_only_conversations, has_unread| UnreadTotals {
        unread_count,
        attention_only_conversations,
        has_unread,
    };
    assert_eq!(application_badge_count([]), 0);
    assert_eq!(
        application_badge_count([totals(3, 1, true), totals(0, 0, true), totals(0, 0, false)]),
        5
    );
    assert_eq!(
        application_badge_count([totals(u64::MAX, 1, true), totals(5, 0, true)]),
        u64::MAX
    );
}
