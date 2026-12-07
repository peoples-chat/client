// SPDX-License-Identifier: AGPL-3.0-only
// Tests of what White Noise Android's service does with ensureNotificationRuntimeStarted
// (whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppState.kt): a process without the page shows
// notifications from its own state. Over a real runtime and a relay in this process.
//! Notifications in a process without the page.

use std::{sync::Mutex, time::Duration};

use tauri_plugin_notify::LocalNotification;

use super::*;
use crate::{
    commands::groups::command_tests::{Kit, settled},
    ids::group_id_from_hex,
    notify::fixtures,
};

/// What Android's `ProcessNotifications.show` would have been given.
#[derive(Default)]
struct FakePoster {
    shown: Mutex<Vec<LocalNotification>>,
    refuse: bool,
}

impl ProcessPoster for FakePoster {
    fn show(&self, notification: LocalNotification) -> bool {
        if self.refuse {
            return false;
        }
        self.shown
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(notification);
        true
    }
}

impl FakePoster {
    fn shown(&self) -> Vec<LocalNotification> {
        self.shown
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Waits until one that `matches` was shown.
    async fn until(
        &self,
        what: &str,
        matches: impl Fn(&LocalNotification) -> bool,
    ) -> LocalNotification {
        let wait = async {
            loop {
                if let Some(found) = self.shown().into_iter().find(&matches) {
                    return found;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(60), wait)
            .await
            .unwrap_or_else(|_| panic!("{what} in time"))
    }
}

/// The notifications of a process the background connection started: no page, the process's poster.
fn without_the_page(poster: &Arc<FakePoster>) -> LocalNotifications {
    let notifications = LocalNotifications::default();
    assert!(notifications.attach_process_poster(poster.clone()));
    notifications
}

#[test]
fn the_page_is_preferred_and_without_either_nothing_is_shown() {
    assert_eq!(Sink::choose(true, true), Sink::Page);
    assert_eq!(Sink::choose(true, false), Sink::Page);
    assert_eq!(Sink::choose(false, true), Sink::Process);
    assert_eq!(Sink::choose(false, false), Sink::Nowhere);
    let notifications = LocalNotifications::default();
    assert_eq!(notifications.sink(), Sink::Nowhere);
    assert!(notifications.attach_process_poster(Arc::new(FakePoster::default())));
    assert_eq!(notifications.sink(), Sink::Process);
    assert!(
        !notifications.attach_process_poster(Arc::new(FakePoster::default())),
        "the first poster stays"
    );
}

#[test]
fn the_page_and_the_background_connection_share_the_process_state() {
    let (service, page) = (LocalNotifications::process(), LocalNotifications::process());
    service
        .presenter()
        .tapped(crate::notify::NotificationRoute {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
            notification_key: "k".into(),
            message_id_hex: None,
        });
    assert_eq!(page.take_routes().len(), 1);
}

#[test]
fn notifications_are_followed_once_per_process() {
    let service = LocalNotifications::default();
    let page = service.clone();
    assert!(service.claim_following());
    assert!(!page.claim_following(), "the page finds them followed");
    assert!(!service.claim_following());
}

/// The lab's proof, without the phones: the service's follower, with no page, shows an invitation and then a message
/// that come over the relay.
#[tokio::test(flavor = "multi_thread")]
async fn without_the_page_an_invitation_and_a_message_are_shown() {
    let kit = Kit::new().await;
    let poster = Arc::new(FakePoster::default());
    let notifications = without_the_page(&poster);
    assert!(notifications.claim_following());
    let follower = tokio::spawn(follow(kit.owner.clone(), notifications.clone()));

    let (me, bo) = (kit.account().await, kit.account().await);
    let scope = kit.activate(&me).await;
    let group = kit.group(scope, &[&bo.account_id_hex]).await;
    let invitation = poster
        .until("bo's invitation", |shown| {
            shown.route.account_ref == bo.account_ref && shown.route.group_id_hex == group
        })
        .await;
    assert!(!invitation.is_message);
    assert_eq!(invitation.account_id_hex, bo.account_id_hex);

    kit.invited(&bo, &group).await;
    let bos = kit.activate(&bo).await;
    kit.accept(bos, &group).await.expect("accept");
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let id = group_id_from_hex(&group).expect("an id");
    settled(|| async {
        runtime
            .send_tagged_text(
                &me.account_ref,
                &id,
                "see you at the wall".into(),
                Vec::new(),
            )
            .await
            .map(|_| ())
            .map_err(crate::subscriptions::OpenError::from)
    })
    .await
    .expect("send");
    let message = poster
        .until("bo's message", |shown| {
            shown.is_message && shown.route.account_ref == bo.account_ref
        })
        .await;
    assert_eq!(message.route.group_id_hex, group);
    assert!(message.route.message_id_hex.is_some());
    assert!(
        poster
            .shown()
            .iter()
            .all(|shown| shown.route.account_ref != me.account_ref || !shown.is_message),
        "not one's own message"
    );
    follower.abort();
}

/// An account and a chat of it, and one of MDK's notifications of a message in it from Alice.
async fn message_in_a_chat(kit: &Kit) -> marmot_app::NotificationUpdate {
    let me = kit.account().await;
    let runtime = kit.owner.lease().expect("lease").runtime.clone();
    let group = runtime
        .create_group(&me.account_id_hex, "Climbers", &[], None)
        .await
        .expect("group");
    let group = hex::encode(group.operation.expect("a group").as_slice());
    let mut update = fixtures::update(&group, "m1", now_ms());
    update.account_ref = me.account_ref;
    update.account_id_hex = me.account_id_hex;
    update
}

#[tokio::test(flavor = "multi_thread")]
async fn without_the_page_the_rules_still_decide() {
    let kit = Kit::new().await;
    let poster = Arc::new(FakePoster::default());
    let notifications = without_the_page(&poster);
    let update = message_in_a_chat(&kit).await;

    let mut own = update.clone();
    own.is_from_self = true;
    let delivered = deliver(&kit.owner, &notifications, own, false).await;
    assert_eq!(delivered, Delivery::HeldBack, "not one's own messages");
    assert!(poster.shown().is_empty());

    let delivered = deliver(&kit.owner, &notifications, update.clone(), false).await;
    assert_eq!(delivered, Delivery::Shown(Sink::Process));
    let shown = poster.shown();
    assert_eq!(shown.len(), 1);
    assert_eq!(shown[0].route.group_id_hex, update.group_id_hex);
    assert!(shown[0].is_message);
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_page_or_a_poster_nothing_is_decided() {
    let kit = Kit::new().await;
    let update = message_in_a_chat(&kit).await;
    let notifications = LocalNotifications::default();
    let delivered = deliver(&kit.owner, &notifications, update, false).await;
    assert_eq!(delivered, Delivery::Nowhere);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refusal_without_the_page_is_a_failure_nobody_is_told_of() {
    let kit = Kit::new().await;
    let poster = Arc::new(FakePoster {
        refuse: true,
        ..FakePoster::default()
    });
    let notifications = without_the_page(&poster);
    let update = message_in_a_chat(&kit).await;
    let delivered = deliver(&kit.owner, &notifications, update, false).await;
    assert_eq!(delivered, Delivery::Failed(Sink::Process));
}

/// The text Kotlin's `PostingTest.theSignatureRustCallsIsTheMethods` holds `ProcessNotifications.show` to.
#[test]
fn the_signature_of_the_process_poster_is_kotlins() {
    assert_eq!(
        PROCESS_SHOW_SIGNATURE,
        "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;JJ\
         Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;ZZZZ\
         Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)Z"
    );
    // The context, then one argument for each field of `LocalNotification`, the route's four among them.
    let arguments = PROCESS_SHOW_SIGNATURE
        .trim_start_matches('(')
        .split_once(')')
        .expect("arguments")
        .0;
    let count = arguments.matches(';').count()
        + arguments.chars().filter(|c| matches!(c, 'J' | 'Z')).count();
    assert_eq!(count, 1 + 19);
}
