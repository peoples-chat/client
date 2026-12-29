// SPDX-License-Identifier: AGPL-3.0-only
// Tests of what White Noise Android's service does with ensureNotificationRuntimeStarted
// (whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppState.kt): the page and the service share
// the process's state.
//! The notifications of the process. What a process without the page shows is tested in the core
//! (core/crates/domain/src/notify/local/process_tests.rs).

use super::*;

#[test]
fn the_page_and_the_background_connection_share_the_process_state() {
    let (service, page) = (process(), process());
    service
        .presenter()
        .tapped(pc_domain::notify::NotificationRoute {
            account_ref: "me".into(),
            group_id_hex: "g1".into(),
            notification_key: "k".into(),
            message_id_hex: None,
        });
    assert_eq!(page.take_routes().len(), 1);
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
