// SPDX-License-Identifier: AGPL-3.0-only
// The cases of whitenoise-ios/whitenoise-iosTests/ForegroundNotificationBatchTests.swift,
// LocalNotificationSuppressionPolicyTests.swift, NotificationPreviewModeTests.swift and AppNotificationsRefreshTests.swift
// (read cleanup, bounded routes) that concern what the phone is told.

use std::{
    cell::{Cell, RefCell},
    collections::HashSet,
};

use marmot_app::{NotificationTrigger, NotificationUpdate};
use tauri_plugin_notify::{Delivered, LocalNotification, NativeEvent, Route};

use super::*;
use crate::notify::{
    ChatNotifyMode, NotificationPreviewMode,
    fixtures::update,
    preferences::{MdkMute, StoredPreferences, chat_key},
};

/// MDK's storage as a test wants it. `None` is a read that fails.
struct Reads {
    enabled: Option<bool>,
    mute: Option<MdkMute>,
    chats: Option<Vec<(String, bool)>>,
    chat_reads: Cell<u32>,
    asked: RefCell<Vec<&'static str>>,
}

impl Default for Reads {
    fn default() -> Self {
        Self {
            enabled: Some(true),
            mute: Some(MdkMute::default()),
            chats: Some(Vec::new()),
            chat_reads: Cell::new(0),
            asked: RefCell::new(Vec::new()),
        }
    }
}

impl WakeReads for Reads {
    fn local_notifications_enabled(&self, _account_ref: &str) -> Option<bool> {
        self.asked.borrow_mut().push("enabled");
        self.enabled
    }

    fn chat_mute(&self, _account_ref: &str, _group_id_hex: &str) -> Option<MdkMute> {
        self.asked.borrow_mut().push("mute");
        self.mute
    }

    fn chats(&self, _account_ref: &str) -> Option<Vec<(String, bool)>> {
        self.chat_reads.set(self.chat_reads.get() + 1);
        self.asked.borrow_mut().push("chats");
        self.chats.clone()
    }
}

fn preferences(preview_mode: NotificationPreviewMode) -> PreferencesSnapshot {
    PreferencesSnapshot(Some(StoredPreferences {
        preview_mode,
        ..StoredPreferences::default()
    }))
}

fn shown() -> PreferencesSnapshot {
    preferences(NotificationPreviewMode::SenderAndMessage)
}

fn present(
    presenter: &mut Presenter,
    update: &NotificationUpdate,
    now_ms: i64,
) -> Option<LocalNotification> {
    presenter.present(update, &shown(), &Reads::default(), now_ms)
}

fn ids(list: &[&str]) -> HashSet<String> {
    list.iter().map(|id| (*id).to_owned()).collect()
}

// Show and replace.

#[test]
fn a_message_becomes_a_notification_under_its_chats_id_after_the_window() {
    let mut presenter = Presenter::default();
    let shown = present(&mut presenter, &update("g1", "m1", 100), 1_000).expect("shown");
    assert_eq!(shown.id, "foreground-chat:2:me:g1");
    assert_eq!(shown.thread_id, "conv-g1");
    assert_eq!(shown.title, "Climbers");
    assert_eq!(shown.body, "Alice: see you at the wall");
    assert_eq!(shown.delay_ms, 2_000);
    assert_eq!(shown.timestamp_ms, 100);
    assert!(shown.is_message);
    assert!(!shown.is_mention);
    assert_eq!(shown.public_title, "peoples.chat");
    assert_eq!(shown.public_body, "New encrypted message");
    assert_eq!(
        (shown.channel_id.as_str(), shown.channel_name.as_str()),
        ("messages_group", "Group messages")
    );
    assert_eq!(
        shown.route,
        Route {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
            notification_key: "foreground-chat:2:me:g1".into(),
            message_id_hex: Some("m1".into()),
        }
    );
}

#[test]
fn a_second_message_replaces_the_first_and_counts_them() {
    let mut presenter = Presenter::default();
    let first = present(&mut presenter, &update("g1", "m1", 100), 1_000).unwrap();
    let second = present(&mut presenter, &update("g1", "m2", 200), 1_500).unwrap();
    assert_eq!(second.id, first.id);
    assert_eq!(second.body, "2 new messages");
    assert_eq!(second.delay_ms, 1_500);
    assert_eq!(second.route.message_id_hex.as_deref(), Some("m2"));
    // Another chat has its own.
    let other = present(&mut presenter, &update("g2", "m3", 300), 1_600).unwrap();
    assert_ne!(other.id, first.id);
    assert_eq!(other.body, "Alice: see you at the wall");
}

#[test]
fn an_invite_is_shown_at_once_without_a_message_and_in_its_channel() {
    let mut presenter = Presenter::default();
    let mut invite = update("g1", "m1", 100);
    invite.trigger = NotificationTrigger::GroupInvite;
    invite.message_id_hex = None;
    let shown = present(&mut presenter, &invite, 0).unwrap();
    assert_eq!(shown.delay_ms, 0);
    assert!(!shown.is_message);
    assert_eq!(shown.id, "key-g1-m1");
    assert_eq!(
        (shown.title.as_str(), shown.body.as_str()),
        ("Group invite", "Request to join Climbers")
    );
    assert_eq!(shown.channel_id, "invites_v2");
}

#[test]
fn channels_follow_reaction_mention_direct_and_group() {
    let mut reaction = update("g", "m", 1);
    reaction.reaction_emoji = Some("👍".into());
    reaction.is_mention = true;
    let mut mention = update("g", "m", 1);
    mention.is_mention = true;
    let mut direct = update("g", "m", 1);
    direct.is_dm = true;
    let mut removed = update("g", "m", 1);
    removed.trigger = NotificationTrigger::RemovedFromGroup;
    let cases = [
        (reaction, "reactions_v2"),
        (mention, "mentions"),
        (direct, "messages_dm"),
        (update("g", "m", 1), "messages_group"),
        (removed, "group_membership_v1"),
    ];
    for (update, channel) in cases {
        assert_eq!(NotificationChannel::of(&update).id(), channel);
    }
}

// Preview modes.

#[test]
fn preview_modes_decide_what_the_notification_reveals() {
    let mut direct = update("g1", "m1", 100);
    direct.is_dm = true;
    let words = |mode| {
        let shown = Presenter::default()
            .present(&direct, &preferences(mode), &Reads::default(), 0)
            .unwrap();
        (shown.title, shown.body, shown.is_group_conversation)
    };
    assert_eq!(
        words(NotificationPreviewMode::SenderAndMessage),
        ("Alice".into(), "see you at the wall".into(), false)
    );
    assert_eq!(
        words(NotificationPreviewMode::SenderOnly),
        ("Alice".into(), "New encrypted message".into(), false)
    );
    assert_eq!(
        words(NotificationPreviewMode::Generic),
        ("peoples.chat".into(), "New encrypted message".into(), false)
    );
    let group = |mode| {
        Presenter::default()
            .present(
                &update("g1", "m1", 1),
                &preferences(mode),
                &Reads::default(),
                0,
            )
            .unwrap()
    };
    assert_eq!(
        group(NotificationPreviewMode::SenderOnly).body,
        "Alice sent a message"
    );
    assert!(group(NotificationPreviewMode::SenderOnly).is_group_conversation);
    assert!(!group(NotificationPreviewMode::Generic).is_group_conversation);
}

#[test]
fn generic_previews_keep_the_generic_words_when_messages_are_counted() {
    let mut presenter = Presenter::default();
    let generic = preferences(NotificationPreviewMode::Generic);
    let reads = Reads::default();
    presenter.present(&update("g1", "m1", 1), &generic, &reads, 0);
    let second = presenter
        .present(&update("g1", "m2", 2), &generic, &reads, 10)
        .unwrap();
    assert_eq!(
        (second.title.as_str(), second.body.as_str()),
        ("peoples.chat", "New encrypted message")
    );
}

#[test]
fn unreadable_preferences_reveal_nothing_and_mute_every_chat() {
    let mut presenter = Presenter::default();
    let unreadable = PreferencesSnapshot(None);
    assert_eq!(
        presenter.present(&update("g1", "m1", 1), &unreadable, &Reads::default(), 0),
        None
    );
    let mut mention = update("g2", "m2", 1);
    mention.is_mention = true;
    // Mentions do not break through either.
    assert_eq!(
        presenter.present(&mention, &unreadable, &Reads::default(), 0),
        None
    );
}

// Which are shown.

#[test]
fn the_accounts_own_messages_are_not_shown_and_nothing_is_read_for_them() {
    let mut own = update("g1", "m1", 1);
    own.is_from_self = true;
    let reads = Reads::default();
    assert_eq!(
        Presenter::default().present(&own, &shown(), &reads, 0),
        None
    );
    assert!(reads.asked.borrow().is_empty());
}

#[test]
fn the_accounts_switch_and_archived_chats_hold_notifications_back() {
    let off = Reads {
        enabled: Some(false),
        ..Reads::default()
    };
    assert_eq!(
        Presenter::default().present(&update("g1", "m1", 1), &shown(), &off, 0),
        None
    );
    let archived = Reads {
        chats: Some(vec![("g1".into(), true), ("g2".into(), false)]),
        ..Reads::default()
    };
    let mut presenter = Presenter::default();
    assert_eq!(
        presenter.present(&update("g1", "m1", 1), &shown(), &archived, 0),
        None
    );
    assert!(
        presenter
            .present(&update("g2", "m2", 1), &shown(), &archived, 0)
            .is_some()
    );
}

#[test]
fn a_switch_or_chat_list_that_cannot_be_read_still_shows() {
    let unreadable = Reads {
        enabled: None,
        chats: None,
        ..Reads::default()
    };
    assert!(
        Presenter::default()
            .present(&update("g1", "m1", 1), &shown(), &unreadable, 0)
            .is_some()
    );
}

#[test]
fn archived_chats_are_read_once_for_two_seconds() {
    let reads = Reads::default();
    let mut presenter = Presenter::default();
    presenter.present(&update("g1", "m1", 1), &shown(), &reads, 0);
    presenter.present(&update("g1", "m2", 2), &shown(), &reads, 1_999);
    assert_eq!(reads.chat_reads.get(), 1);
    presenter.present(&update("g1", "m3", 3), &shown(), &reads, 2_000);
    assert_eq!(reads.chat_reads.get(), 2);
}

#[test]
fn a_muted_chat_lets_only_mentions_through_and_an_unreadable_mute_is_a_mute() {
    for mute in [
        Some(MdkMute {
            muted: true,
            muted_until_ms: None,
        }),
        None,
    ] {
        let reads = Reads {
            mute,
            ..Reads::default()
        };
        let mut presenter = Presenter::default();
        assert_eq!(
            presenter.present(&update("g1", "m1", 1), &shown(), &reads, 0),
            None
        );
        let mut mention = update("g1", "m2", 2);
        mention.is_mention = true;
        let through = presenter.present(&mention, &shown(), &reads, 0).unwrap();
        assert!(through.is_mention);
        assert_eq!(through.channel_id, "mentions");
        // Unless the device keeps mentions out of muted chats.
        let closed = PreferencesSnapshot(Some(StoredPreferences {
            mentions_break_through_mute: false,
            ..StoredPreferences::default()
        }));
        assert_eq!(
            Presenter::default().present(&mention, &closed, &reads, 0),
            None
        );
    }
    // A mute for a while that ran out is no mute.
    let ran_out = Reads {
        mute: Some(MdkMute {
            muted: true,
            muted_until_ms: Some(5),
        }),
        ..Reads::default()
    };
    assert!(
        Presenter::default()
            .present(&update("g1", "m1", 1), &shown(), &ran_out, 10)
            .is_some()
    );
}

#[test]
fn mentions_only_passes_mentions_only() {
    let update = update("g1", "m1", 1);
    let key = chat_key(&update.account_id_hex, "g1").unwrap();
    let mentions_only = PreferencesSnapshot(Some(StoredPreferences {
        preview_mode: NotificationPreviewMode::SenderAndMessage,
        chat_modes: [(key, ChatNotifyMode::MentionsOnly)].into(),
        ..StoredPreferences::default()
    }));
    let reads = Reads::default();
    assert_eq!(
        Presenter::default().present(&update, &mentions_only, &reads, 0),
        None
    );
    let mut mention = update.clone();
    mention.is_mention = true;
    assert!(
        Presenter::default()
            .present(&mention, &mentions_only, &reads, 0)
            .is_some()
    );
}

#[test]
fn the_chat_on_screen_is_not_notified_while_the_app_is_in_front() {
    let mut presenter = Presenter::default();
    presenter.set_focus(NotificationFocus {
        app_active: true,
        account_ref: Some("me".into()),
        group_id_hex: Some("g1".into()),
    });
    assert_eq!(present(&mut presenter, &update("g1", "m1", 1), 0), None);
    assert!(present(&mut presenter, &update("g2", "m2", 1), 0).is_some());
    presenter.set_focus(NotificationFocus {
        app_active: false,
        account_ref: Some("me".into()),
        group_id_hex: Some("g1".into()),
    });
    assert!(present(&mut presenter, &update("g1", "m3", 1), 0).is_some());
}

#[test]
fn opening_a_chat_takes_its_waiting_notification_away() {
    let mut presenter = Presenter::default();
    let waiting = present(&mut presenter, &update("g1", "m1", 1), 0).unwrap();
    present(&mut presenter, &update("g2", "m2", 1), 0);
    let focus = |app_active, group: &str| NotificationFocus {
        app_active,
        account_ref: Some("me".into()),
        group_id_hex: Some(group.into()),
    };
    assert!(presenter.set_focus(focus(false, "g1")).is_empty());
    assert_eq!(presenter.set_focus(focus(true, "g1")), [waiting.id]);
    assert!(presenter.set_focus(NotificationFocus::default()).is_empty());
}

// Removed on read.

#[test]
fn a_read_takes_away_the_waiting_notification_of_the_message_read() {
    let mut presenter = Presenter::default();
    let waiting = present(&mut presenter, &update("g1", "m2", 2), 0).unwrap();
    assert!(
        presenter
            .pending_after_read("me", "g1", &HashSet::new(), Some(false))
            .is_empty()
    );
    assert!(
        presenter
            .pending_after_read("me", "g1", &ids(&["m1"]), Some(true))
            .is_empty()
    );
    assert!(
        presenter
            .pending_after_read("me", "g2", &ids(&["m2"]), Some(true))
            .is_empty()
    );
    assert_eq!(
        presenter.pending_after_read("me", "g1", &ids(&["m2"]), Some(true)),
        [waiting.id]
    );
}

#[test]
fn a_chat_read_to_the_end_loses_all_its_waiting_notifications() {
    let mut presenter = Presenter::default();
    let waiting = present(&mut presenter, &update("g1", "m2", 2), 0).unwrap();
    assert_eq!(
        presenter.pending_after_read("me", "g1", &ids(&["m1"]), Some(false)),
        [waiting.id]
    );
}

fn delivered(
    id: &str,
    group: &str,
    message: Option<&str>,
    is_message: bool,
    is_action_failure: bool,
) -> Delivered {
    Delivered {
        id: id.into(),
        route: Some(Route {
            account_ref: "me".into(),
            group_id_hex: group.into(),
            notification_key: id.into(),
            message_id_hex: message.map(Into::into),
        }),
        is_message,
        is_action_failure,
    }
}

#[test]
fn a_read_takes_away_the_delivered_notifications_of_the_messages_read() {
    let list = [
        delivered("a", "g1", Some("m1"), true, false),
        delivered("b", "g1", Some("m2"), true, false),
        delivered("c", "g2", Some("m1"), true, false),
        delivered("d", "g1", Some("m1"), false, false),
        delivered("e", "g1", Some("m1"), true, true),
        Delivered {
            id: "f".into(),
            route: None,
            is_message: true,
            is_action_failure: false,
        },
        delivered("g", "g1", None, true, false),
    ];
    assert_eq!(
        delivered_after_read(&list, "me", "g1", &ids(&["m1"]), false),
        ["a"]
    );
    assert_eq!(
        delivered_after_read(&list, "me", "g1", &ids(&["m1"]), true),
        ["a", "b", "g"]
    );
    assert!(delivered_after_read(&list, "me", "g1", &HashSet::new(), true).is_empty());
    assert!(delivered_after_read(&list, "other", "g1", &ids(&["m1"]), true).is_empty());
}

#[test]
fn an_account_that_leaves_loses_its_waiting_notifications() {
    let mut presenter = Presenter::default();
    let waiting = present(&mut presenter, &update("g1", "m1", 1), 0).unwrap();
    assert!(presenter.account_left("other").is_empty());
    assert_eq!(presenter.account_left("me"), [waiting.id]);
}

#[test]
fn a_new_preview_mode_takes_away_every_waiting_notification() {
    let mut presenter = Presenter::default();
    let first = present(&mut presenter, &update("g1", "m1", 1), 0).unwrap();
    let mut other = update("g2", "m2", 1);
    other.account_ref = "you".into();
    let second = present(&mut presenter, &other, 0).unwrap();
    let mut ended = presenter.preview_changed();
    ended.sort();
    assert_eq!(ended, [first.id, second.id]);
    // The next message of the chat starts a new notification rather than counting the one taken away.
    let next = present(&mut presenter, &update("g1", "m3", 2), 10).unwrap();
    assert_eq!(next.body, "Alice: see you at the wall");
    assert!(presenter.preview_changed().len() == 1);
}

// Taps.

#[test]
fn taps_wait_for_the_page_and_only_the_newest_thirty_two_are_kept() {
    let mut presenter = Presenter::default();
    for tap in 0..40 {
        presenter.tapped(route_of(Route {
            account_ref: "me".into(),
            group_id_hex: format!("g{tap}"),
            notification_key: format!("k{tap}"),
            message_id_hex: Some(String::new()),
        }));
    }
    let routes = presenter.take_routes();
    assert_eq!(routes.len(), MAX_PENDING_ROUTES);
    assert_eq!(routes[0].group_id_hex, "g8");
    assert_eq!(routes[31].group_id_hex, "g39");
    assert_eq!(routes[0].message_id_hex, None);
    assert!(presenter.take_routes().is_empty());
}

/// The shapes the Swift and Kotlin sides read and write.
#[test]
fn the_native_sides_get_and_give_camel_case_json() {
    let mut presenter = Presenter::default();
    let shown = present(&mut presenter, &update("g1", "m1", 100), 0).unwrap();
    let json = serde_json::to_value(&shown).unwrap();
    for key in [
        "id",
        "threadId",
        "title",
        "body",
        "delayMs",
        "timestampMs",
        "accountIdHex",
        "isMention",
        "isMessage",
        "isGroupConversation",
        "publicTitle",
        "publicBody",
        "channelId",
        "channelName",
        "isActionFailure",
    ] {
        assert!(json.get(key).is_some(), "{key}");
    }
    assert_eq!(json["route"]["notificationKey"], "foreground-chat:2:me:g1");
    assert_eq!(json["route"]["messageIdHex"], "m1");

    let tapped: NativeEvent = serde_json::from_str(
        r#"{"type":"tapped","route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"k"}}"#,
    )
    .unwrap();
    let NativeEvent::Tapped { route } = tapped else {
        panic!("a tap");
    };
    assert_eq!(route.message_id_hex, None);
    // What both native sides send for an action.
    let action: NativeEvent = serde_json::from_str(
        r#"{"type":"action","id":"a1","kind":"reply","text":" hi ","context":"coldBackgroundLaunch",
            "backgroundTimeRemaining":25.5,
            "route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"k","messageIdHex":"m"}}"#,
    )
    .unwrap();
    let NativeEvent::Action {
        id,
        kind,
        route,
        text,
        context,
        background_time_remaining,
    } = action
    else {
        panic!("an action");
    };
    assert_eq!(
        (id.as_str(), kind, text.as_deref(), context),
        (
            "a1",
            tauri_plugin_notify::ActionKind::Reply,
            Some(" hi "),
            tauri_plugin_notify::ActionContext::ColdBackgroundLaunch
        )
    );
    assert_eq!(background_time_remaining, Some(25.5));
    assert_eq!(route.message_id_hex.as_deref(), Some("m"));
    let mark: NativeEvent = serde_json::from_str(
        r#"{"type":"action","id":"a2","kind":"markRead","context":"foreground",
            "route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"k","messageIdHex":"m"}}"#,
    )
    .unwrap();
    assert!(matches!(
        mark,
        NativeEvent::Action {
            kind: tauri_plugin_notify::ActionKind::MarkRead,
            text: None,
            background_time_remaining: None,
            ..
        }
    ));
    let titles = serde_json::to_value(super::super::actions::action_titles()).unwrap();
    assert_eq!(
        titles,
        serde_json::json!({
            "reply": "Reply",
            "send": "Send",
            "placeholder": "Message",
            "markRead": "Mark as read",
            "openChatToTryAgain": "Open the chat to try again.",
        })
    );
    let list: Vec<Delivered> = serde_json::from_str(
        r#"[{"id":"k","isMessage":true,"isActionFailure":false},
            {"id":"j","route":{"accountRef":"me","groupIdHex":"aa","notificationKey":"j","messageIdHex":"m"},
             "isMessage":true,"isActionFailure":false}]"#,
    )
    .unwrap();
    assert_eq!(list[0].route, None);
    assert_eq!(
        list[1].route.as_ref().unwrap().message_id_hex.as_deref(),
        Some("m")
    );
}

#[test]
fn what_the_phone_is_told_says_nothing_in_debug_output() {
    let mut presenter = Presenter::default();
    let shown = present(&mut presenter, &update("g1", "m1", 1), 0).unwrap();
    let route = shown.route.clone();
    let delivered = Delivered {
        id: shown.id.clone(),
        route: Some(route.clone()),
        is_message: true,
        is_action_failure: false,
    };
    let tapped = NativeEvent::Tapped {
        route: route.clone(),
    };
    let action = NativeEvent::Action {
        id: "a1".into(),
        kind: tauri_plugin_notify::ActionKind::Reply,
        route: route.clone(),
        text: Some("see you at the wall".into()),
        context: tauri_plugin_notify::ActionContext::Background,
        background_time_remaining: None,
    };
    let text = format!("{shown:?} {route:?} {delivered:?} {tapped:?} {action:?}");
    for private in [
        "Climbers",
        "Alice",
        "see you at the wall",
        "g1",
        "m1",
        crate::notify::fixtures::ME,
    ] {
        assert!(!text.contains(private), "{private} in {text}");
    }
    assert_eq!(
        text,
        "LocalNotification { .. } Route { .. } Delivered { .. } NativeEvent { .. } NativeEvent { .. }"
    );
}

// A text that came over the radio (#1047).

fn radio_text(message: &str) -> NotificationUpdate {
    use crate::{
        notify::radio::{Receiver, radio_update},
        radio::ReceivedText,
    };
    let received = ReceivedText {
        chat_id: "dm".into(),
        sender: crate::notify::fixtures::ALICE.into(),
        message_id: message.into(),
        text: "at the hut".into(),
        sent_at: 1_700_000_000,
        key_number: 1,
        counter: 1,
    };
    let me = Receiver {
        account_ref: "me".into(),
        account_id_hex: crate::notify::fixtures::ME.into(),
    };
    radio_update(&me, &received, Some("Alice".into()))
}

/// MDK's notification of the relay copy: the same message, under MDK's own key.
fn relay_copy(message: &str) -> NotificationUpdate {
    let mut copy = update("dm", message, 1_700_000_000_000);
    copy.is_dm = true;
    copy.group_name = None;
    copy.preview_text = Some("at the hut".into());
    copy
}

#[test]
fn a_radio_text_is_shown_once_with_the_sender_the_text_and_by_radio() {
    let mut presenter = Presenter::default();
    let reads = Reads::default();
    let told = presenter
        .present_by_radio(&radio_text("r1"), &shown(), &reads, 1_000)
        .expect("shown");
    assert_eq!(told.title, "Alice · by radio");
    assert_eq!(told.body, "at the hut");
    assert_eq!(told.route.group_id_hex, "dm");
    assert_eq!(told.route.message_id_hex.as_deref(), Some("r1"));
    assert!(told.is_message);
    assert_eq!(told.channel_id, "messages_dm");
    // A lock screen set to hide content shows the generic words, as for every message.
    assert_eq!(told.public_body, "New encrypted message");
    // The same message handed on again is not shown again.
    assert_eq!(
        presenter.present_by_radio(&radio_text("r1"), &shown(), &reads, 1_100),
        None
    );
}

#[test]
fn the_relay_copy_of_a_radio_text_is_not_shown_again() {
    let mut presenter = Presenter::default();
    let reads = Reads::default();
    assert!(
        presenter
            .present_by_radio(&radio_text("ab01"), &shown(), &reads, 1_000)
            .is_some()
    );
    // Minutes later the relay copy comes from MDK, its id in another case.
    assert_eq!(
        presenter.present(&relay_copy("AB01"), &shown(), &reads, 600_000),
        None
    );
    // Another message of the chat is shown as ever.
    assert!(
        presenter
            .present(&relay_copy("cd02"), &shown(), &reads, 600_100)
            .is_some()
    );
}

#[test]
fn a_radio_text_in_a_muted_chat_is_not_shown_nor_its_relay_copy() {
    let mut presenter = Presenter::default();
    let muted = Reads {
        mute: Some(MdkMute {
            muted: true,
            muted_until_ms: None,
        }),
        ..Reads::default()
    };
    assert_eq!(
        presenter.present_by_radio(&radio_text("r1"), &shown(), &muted, 1_000),
        None
    );
    assert_eq!(
        presenter.present(&relay_copy("r1"), &shown(), &Reads::default(), 2_000),
        None
    );
    // "Nothing" as the chat's mode on this device holds it back too.
    let mut nothing = StoredPreferences {
        preview_mode: NotificationPreviewMode::SenderAndMessage,
        ..StoredPreferences::default()
    };
    nothing.chat_modes.insert(
        chat_key(crate::notify::fixtures::ME, "dm").unwrap(),
        ChatNotifyMode::Nothing,
    );
    assert_eq!(
        presenter.present_by_radio(
            &radio_text("r2"),
            &PreferencesSnapshot(Some(nothing)),
            &Reads::default(),
            3_000
        ),
        None
    );
}

#[test]
fn a_radio_text_follows_the_preview_mode_and_the_chat_on_screen() {
    let reads = Reads::default();
    let mut presenter = Presenter::default();
    let sender_only = presenter
        .present_by_radio(
            &radio_text("r1"),
            &preferences(NotificationPreviewMode::SenderOnly),
            &reads,
            1_000,
        )
        .unwrap();
    assert_eq!(
        (sender_only.title.as_str(), sender_only.body.as_str()),
        ("Alice · by radio", "New encrypted message")
    );
    let generic = presenter
        .present_by_radio(
            &radio_text("r2"),
            &preferences(NotificationPreviewMode::Generic),
            &reads,
            10_000,
        )
        .unwrap();
    assert_eq!(
        (generic.title.as_str(), generic.body.as_str()),
        ("peoples.chat", "New encrypted message")
    );
    presenter.set_focus(NotificationFocus {
        app_active: true,
        account_ref: Some("me".into()),
        group_id_hex: Some("dm".into()),
    });
    assert_eq!(
        presenter.present_by_radio(&radio_text("r3"), &shown(), &reads, 20_000),
        None
    );
}

/// Alice's missed voice call in the direct chat "dm" (design audit P3).
fn missed_call() -> crate::calls::missed::MissedCall {
    crate::calls::missed::MissedCall {
        call_id: "c1".into(),
        group_id_hex: "dm".into(),
        peer_account_id_hex: crate::notify::fixtures::ALICE.into(),
        video: false,
        invited_at_ms: 1_700_000_000_000,
    }
}

fn receiver() -> crate::notify::radio::Receiver {
    crate::notify::radio::Receiver {
        account_ref: "me".into(),
        account_id_hex: crate::notify::fixtures::ME.into(),
    }
}

#[test]
fn a_missed_call_is_shown_at_once_in_its_channel_and_a_tap_opens_its_chat() {
    let mut presenter = Presenter::default();
    let shown = presenter
        .present_missed_call(
            &receiver(),
            &missed_call(),
            Some("Alice"),
            &shown(),
            &Reads::default(),
            0,
        )
        .expect("shown");
    assert_eq!(shown.title, "Missed call from Alice");
    assert_eq!(shown.body, "Voice call");
    assert_eq!(shown.delay_ms, 0);
    assert_eq!(shown.channel_id, "missed_calls_v1");
    assert_eq!(shown.channel_name, "Missed calls");
    assert!(!shown.is_message, "no reply or mark as read");
    assert_eq!(shown.route.group_id_hex, "dm");
    assert_eq!(shown.route.message_id_hex, None);
    assert_eq!(shown.public_title, "peoples.chat");
    let generic = presenter
        .present_missed_call(
            &receiver(),
            &missed_call(),
            Some("Alice"),
            &preferences(NotificationPreviewMode::Generic),
            &Reads::default(),
            0,
        )
        .expect("shown");
    assert_eq!(
        (generic.title.as_str(), generic.body.as_str()),
        ("peoples.chat", "Missed call")
    );
}

#[test]
fn a_missed_call_waits_on_notify_me_about_calls_an_archived_chat_and_a_mute() {
    let present = |preferences: &PreferencesSnapshot, reads: &Reads| {
        Presenter::default().present_missed_call(
            &receiver(),
            &missed_call(),
            None,
            preferences,
            reads,
            0,
        )
    };
    let calls_off = PreferencesSnapshot(Some(StoredPreferences {
        calls_off: [crate::notify::fixtures::ME.to_owned()].into(),
        ..StoredPreferences::default()
    }));
    assert!(present(&calls_off, &Reads::default()).is_none());
    let archived = Reads {
        chats: Some(vec![("dm".to_owned(), true)]),
        ..Reads::default()
    };
    assert!(present(&shown(), &archived).is_none());
    let muted = Reads {
        mute: Some(MdkMute {
            muted: true,
            muted_until_ms: None,
        }),
        ..Reads::default()
    };
    assert!(present(&shown(), &muted).is_none());
    // The switch for messages is not the one for calls.
    let messages_off = Reads {
        enabled: Some(false),
        ..Reads::default()
    };
    assert!(present(&shown(), &messages_off).is_some());
}
