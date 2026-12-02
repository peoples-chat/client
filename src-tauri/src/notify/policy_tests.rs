// SPDX-License-Identifier: AGPL-3.0-only
// Tests translated from White Noise: whitenoise-ios/whitenoise-iosTests (NotificationPresentationPolicy and
// NotificationServiceProjection tests), as behaviour, not line by line.

use marmot_app::{BackgroundNotificationCollection, NotificationCollectionStatus};

use super::*;
use crate::notify::fixtures::{ME, update};

fn gate(notify_mode: ChatNotifyMode, is_mention: bool, breaks_through: bool) -> Gate {
    Gate {
        local_notifications_enabled: true,
        is_archived: false,
        notify_mode,
        is_mention,
        mentions_break_through_mute: breaks_through,
    }
}

fn collection(notifications: Vec<NotificationUpdate>) -> BackgroundNotificationCollection {
    BackgroundNotificationCollection {
        status: NotificationCollectionStatus::NewData,
        notifications,
        error: None,
    }
}

#[test]
fn the_chat_mode_lets_all_mentions_or_only_breaking_mentions_through() {
    use ChatNotifyMode::*;
    for (mode, mention, breaks, allowed) in [
        (All, false, false, true),
        (MentionsOnly, false, true, false),
        (MentionsOnly, true, false, true),
        (Nothing, false, true, false),
        (Nothing, true, false, false),
        (Nothing, true, true, true),
    ] {
        assert_eq!(
            notify_mode_allows(mode, mention, breaks),
            allowed,
            "{mode:?} {mention} {breaks}"
        );
    }
}

#[test]
fn switched_off_archived_and_the_open_chat_are_not_shown() {
    let away = NotificationFocus::default();
    let open = NotificationFocus {
        app_active: true,
        account_ref: Some("me".into()),
        group_id_hex: Some("g1".into()),
    };
    let all = gate(ChatNotifyMode::All, false, false);
    assert!(should_present(all, &away, "me", "g1"));
    assert!(!should_present(all, &open, "me", "g1"));
    assert!(should_present(all, &open, "me", "g2"));
    assert!(should_present(all, &open, "other", "g1"));
    let in_front_no_chat = NotificationFocus {
        app_active: true,
        ..Default::default()
    };
    assert!(should_present(all, &in_front_no_chat, "me", "g1"));
    // A chat open in a window behind others still notifies.
    let behind = NotificationFocus {
        app_active: false,
        ..open.clone()
    };
    assert!(should_present(all, &behind, "me", "g1"));

    let off = Gate {
        local_notifications_enabled: false,
        ..all
    };
    assert!(!should_present(off, &away, "me", "g1"));
    let archived = Gate {
        is_archived: true,
        ..all
    };
    assert!(!should_present(archived, &away, "me", "g1"));
    assert!(!should_present(
        gate(ChatNotifyMode::MentionsOnly, false, true),
        &away,
        "me",
        "g1"
    ));
}

#[test]
fn a_wake_shows_the_newest_first_and_adds_the_rest() {
    let decision = service_decision(
        &collection(vec![
            update("g1", "old", 1),
            update("g2", "new", 3),
            update("g1", "mid", 2),
        ]),
        &ServiceInputs::default(),
    );
    let ServiceDecision::Decorate {
        primary,
        additional,
    } = decision
    else {
        panic!("decorate");
    };
    assert_eq!(primary.route.message_id_hex.as_deref(), Some("new"));
    let rest: Vec<_> = additional
        .iter()
        .map(|shown| shown.route.message_id_hex.clone().unwrap())
        .collect();
    assert_eq!(rest, ["mid", "old"]);
}

#[test]
fn equal_times_are_ordered_the_same_way_each_time() {
    let updates = vec![
        update("g2", "b", 5),
        update("g1", "a", 5),
        update("g1", "c", 5),
    ];
    let inputs = ServiceInputs::default();
    let order: Vec<_> = ordered_presentable_updates(&updates, &inputs)
        .iter()
        .map(|update| update.message_id_hex.clone().unwrap())
        .collect();
    assert_eq!(order, ["a", "c", "b"]);
}

#[test]
fn a_wake_held_back_entirely_is_delivered_quietly_and_an_empty_one_falls_back() {
    let muted = |_: &str, _: &str| ChatNotifyMode::Nothing;
    let inputs = ServiceInputs {
        notify_mode: &muted,
        ..Default::default()
    };
    assert_eq!(
        service_decision(&collection(vec![update("g1", "m1", 1)]), &inputs),
        ServiceDecision::DeliverQuietly
    );
    let mut own = update("g1", "m1", 1);
    own.is_from_self = true;
    assert_eq!(
        service_decision(&collection(vec![own]), &ServiceInputs::default()),
        ServiceDecision::DeliverQuietly
    );
    let off = |_: &str| false;
    assert_eq!(
        service_decision(
            &collection(vec![update("g1", "m1", 1)]),
            &ServiceInputs {
                local_notifications_enabled: &off,
                ..Default::default()
            }
        ),
        ServiceDecision::DeliverQuietly
    );
    let archived = |_: &str, group: &str| group == "g1";
    assert_eq!(
        service_decision(
            &collection(vec![update("g1", "m1", 1)]),
            &ServiceInputs {
                is_archived: &archived,
                ..Default::default()
            }
        ),
        ServiceDecision::DeliverQuietly
    );
    assert_eq!(
        service_decision(&collection(Vec::new()), &ServiceInputs::default()),
        ServiceDecision::Fallback
    );
    for status in [
        NotificationCollectionStatus::NoData,
        NotificationCollectionStatus::Failed,
    ] {
        let wake = BackgroundNotificationCollection {
            status,
            notifications: vec![update("g1", "m1", 1)],
            error: Some("boom".into()),
        };
        assert_eq!(
            service_decision(&wake, &ServiceInputs::default()),
            ServiceDecision::Fallback
        );
    }
}

#[test]
fn a_mention_in_a_muted_chat_gets_through_only_when_the_device_allows_it() {
    let muted = |_: &str, _: &str| ChatNotifyMode::Nothing;
    let mut mention = update("g1", "m1", 1);
    mention.is_mention = true;
    let wake = collection(vec![mention, update("g1", "m2", 2)]);
    let through = ServiceInputs {
        notify_mode: &muted,
        mentions_break_through_mute: true,
        ..Default::default()
    };
    let ServiceDecision::Decorate {
        primary,
        additional,
    } = service_decision(&wake, &through)
    else {
        panic!("decorate");
    };
    assert_eq!(primary.route.message_id_hex.as_deref(), Some("m1"));
    assert!(additional.is_empty());
    let held = ServiceInputs {
        notify_mode: &muted,
        ..Default::default()
    };
    assert_eq!(
        service_decision(&wake, &held),
        ServiceDecision::DeliverQuietly
    );
}

#[test]
fn the_mode_is_looked_up_by_account_id_and_archived_by_account_reference() {
    let seen_mode = std::cell::RefCell::new(Vec::new());
    let mode = |account: &str, group: &str| {
        seen_mode
            .borrow_mut()
            .push((account.to_owned(), group.to_owned()));
        ChatNotifyMode::All
    };
    let seen_archived = std::cell::RefCell::new(Vec::new());
    let archived = |account: &str, _: &str| {
        seen_archived.borrow_mut().push(account.to_owned());
        false
    };
    service_decision(
        &collection(vec![update("g1", "m1", 1)]),
        &ServiceInputs {
            notify_mode: &mode,
            is_archived: &archived,
            ..Default::default()
        },
    );
    assert_eq!(seen_mode.borrow()[0], (ME.to_owned(), "g1".to_owned()));
    assert_eq!(seen_archived.borrow()[0], "me");
}

#[test]
fn only_accounts_that_pass_the_cheap_gates_need_their_archive_read() {
    let mut other = update("g9", "m9", 1);
    other.account_ref = "other".into();
    let mut own = update("g1", "m3", 1);
    own.account_ref = "self-only".into();
    own.is_from_self = true;
    let mut muted_account = update("g5", "m5", 1);
    muted_account.account_ref = "muted".into();
    let wake = collection(vec![update("g1", "m1", 1), other, own, muted_account]);
    let mode = |_: &str, group: &str| {
        if group == "g5" {
            ChatNotifyMode::Nothing
        } else {
            ChatNotifyMode::All
        }
    };
    let enabled = |account: &str| account != "other";
    let accounts = account_refs_requiring_archived_lookup(
        &wake,
        &ServiceInputs {
            notify_mode: &mode,
            local_notifications_enabled: &enabled,
            ..Default::default()
        },
    );
    assert_eq!(accounts.into_iter().collect::<Vec<_>>(), ["me"]);
}

fn backlog(chats: usize, per_chat: usize) -> Vec<NotificationUpdate> {
    let mut updates = Vec::new();
    for chat in 0..chats {
        for message in 0..per_chat {
            let at = (chat * per_chat + message) as i64;
            updates.push(update(
                &format!("g{chat:02}"),
                &format!("m{chat:02}-{message:02}"),
                10_000 - at,
            ));
        }
    }
    updates
}

#[test]
fn nine_extra_are_all_added_but_ten_are_capped_at_eight_and_a_summary() {
    let decide = |count| {
        let ServiceDecision::Decorate { additional, .. } =
            service_decision(&collection(backlog(1, count)), &ServiceInputs::default())
        else {
            panic!("decorate");
        };
        additional
    };
    // The one that woke the app is not counted.
    assert_eq!(decide(1 + MAX_ADDITIONAL_PRESENTATIONS + 1).len(), 9);
    let capped = decide(1 + MAX_ADDITIONAL_PRESENTATIONS + 2);
    assert_eq!(capped.len(), MAX_ADDITIONAL_PRESENTATIONS + 1);
    let summary = capped.last().unwrap();
    assert_eq!(summary.body, NotificationText::MoreMessages { count: 2 });
    assert_eq!(summary.title, NotificationText::AppName);
    assert_eq!(summary.route.message_id_hex, None);
    assert!(summary.identifier.ends_with(":+2-more"));
    assert_eq!(summary.category, None);
}

#[test]
fn overflow_summaries_are_one_per_chat_and_at_most_eight_with_the_tail_folded() {
    // Chat 0 fills the primary and the eight; then twelve chats of two each overflow.
    let mut updates = backlog(1, 9);
    for (i, mut update) in backlog(13, 2).into_iter().skip(2).enumerate() {
        update.timestamp_ms = 1_000 - i as i64;
        update.is_mention = update.group_id_hex == "g12";
        updates.push(update);
    }
    let ServiceDecision::Decorate { additional, .. } =
        service_decision(&collection(updates), &ServiceInputs::default())
    else {
        panic!("decorate");
    };
    let summaries = &additional[MAX_ADDITIONAL_PRESENTATIONS..];
    assert_eq!(summaries.len(), MAX_OVERFLOW_SUMMARIES);
    for summary in &summaries[..MAX_OVERFLOW_SUMMARIES - 1] {
        assert_eq!(summary.body, NotificationText::MoreMessages { count: 2 });
        assert!(!summary.is_mention);
    }
    let folded = summaries.last().unwrap();
    // Chats 8 to 12: five chats of two.
    assert_eq!(folded.body, NotificationText::MoreMessages { count: 10 });
    assert_eq!(folded.route.group_id_hex, "g08");
    assert!(folded.is_mention, "the fold mentions when any of it did");
}

#[test]
fn a_summary_inherits_its_chat_and_the_mention_of_any_message() {
    let base = make_presentation(
        &update("g1", "m1", 5),
        &|_, _| None,
        NotificationPreviewMode::Generic,
    )
    .unwrap();
    let summary = summary_presentation(&base, 3, true);
    assert_eq!(summary.route.group_id_hex, "g1");
    assert_eq!(summary.thread_identifier, base.thread_identifier);
    assert_eq!(summary.timestamp, base.timestamp);
    assert_eq!(summary.identifier, "key-g1-m1:+3-more");
    assert!(summary.is_mention);
    assert_eq!(summary.account_id_hex, ME);
}
