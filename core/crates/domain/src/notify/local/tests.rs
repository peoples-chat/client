// SPDX-License-Identifier: AGPL-3.0-only
//! What the notifications keep, without a phone. With one: `api/local_notifications.rs`.

use super::*;
use crate::ports::notifier::LocalNotification;

/// A poster that takes everything.
struct Poster;

impl ProcessPoster for Poster {
    fn show(&self, _: LocalNotification) -> bool {
        true
    }
}

/// A desktop system and the tests never launch them: the hooks then only keep their state.
#[test]
fn before_launch_the_hooks_tell_the_phone_nothing_and_keep_taps() {
    let notifications = LocalNotifications::default();
    notifications.after_read("me".into(), "g1".into(), "m1".into(), Some(false));
    notifications.account_left("me");
    notifications.set_focus(NotificationFocus {
        app_active: true,
        account_ref: Some("me".into()),
        group_id_hex: Some("g1".into()),
    });
    assert!(notifications.take_routes().is_empty());
    notifications.presenter().tapped(NotificationRoute {
        account_ref: "me".into(),
        group_id_hex: "g1".into(),
        notification_key: "k".into(),
        message_id_hex: None,
    });
    assert_eq!(notifications.take_routes().len(), 1);
}

#[test]
fn the_page_is_preferred_and_without_either_nothing_is_shown() {
    assert_eq!(Sink::choose(true, true), Sink::Page);
    assert_eq!(Sink::choose(true, false), Sink::Page);
    assert_eq!(Sink::choose(false, true), Sink::Process);
    assert_eq!(Sink::choose(false, false), Sink::Nowhere);
    let notifications = LocalNotifications::default();
    assert_eq!(notifications.sink(), Sink::Nowhere);
    assert!(notifications.attach_process_poster(Arc::new(Poster)));
    assert_eq!(notifications.sink(), Sink::Process);
    assert!(
        !notifications.attach_process_poster(Arc::new(Poster)),
        "the first poster stays"
    );
}

#[test]
fn notifications_are_followed_once_per_process() {
    let service = LocalNotifications::default();
    let page = service.clone();
    assert!(service.claim_following());
    assert!(!page.claim_following(), "the page finds them followed");
    assert!(!service.claim_following());
}

/// What a core is given for the process is one state with whoever else has it; a core that is given none has its own.
#[test]
fn a_copy_is_the_same_state_and_another_one_is_not() {
    let (service, other) = (LocalNotifications::default(), LocalNotifications::default());
    let page = service.clone();
    service.presenter().tapped(NotificationRoute {
        account_ref: "me".into(),
        group_id_hex: "g1".into(),
        notification_key: "k".into(),
        message_id_hex: None,
    });
    assert!(other.take_routes().is_empty());
    assert_eq!(page.take_routes().len(), 1);
}
