// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/NotificationServiceWakeCoordinatorTests.swift (a
// wake collects with a frozen cursor and closes), over two installations and a relay on this machine.
//! The wake collector against a real message: see docs/notifications.md.

mod support;

use std::time::Duration;

use peoples_chat_lib::{
    notify::{NotificationPreviewMode, PreferencesStore, service::WakeOutcome},
    wake::{WakeOptions, WakeSource, collect},
};
use support::{Client, TestRelay, group_of_two, scenario};

#[tokio::test(flavor = "multi_thread")]
async fn a_wake_shows_a_message_that_came_while_the_app_was_closed_and_the_app_still_gets_it() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        // Bob reads Alice once, so a later message is not the first of the chat.
        alice.send(&group, "first").await;
        bob.receive(&alice, &group, "first").await;
        PreferencesStore::in_folder(bob.app_data())
            .set_preview_mode(NotificationPreviewMode::SenderAndMessage)
            .expect("show previews");

        // As iOS does when the app goes to the background.
        bob.owner().suspend().await;
        let wake = || {
            let mut options =
                WakeOptions::new(bob.app_data().to_owned(), bob.config(), WakeSource::ApnsNse);
            options.budget = Duration::from_secs(40);
            collect(options)
        };

        // MDK may still hold the message Bob's app had received for a background pass, or not: either way a wake
        // with nothing new shows nothing of its own.
        let report = wake().await;
        match report.outcome {
            WakeOutcome::Fallback => assert!(report.primary.is_none() && !report.quiet),
            WakeOutcome::Decorated => {
                let primary = report.primary.expect("a notification");
                assert!(primary.body.ends_with(": first"), "{}", primary.body);
            }
            other => panic!("{other:?}: {report:?}"),
        }

        // A message sent while the app is closed is fetched by the next wake.
        alice.send(&group, "climbing tonight?").await;
        let report = wake().await;
        assert_eq!(report.outcome, WakeOutcome::Decorated, "{report:?}");
        let primary = report.primary.expect("a notification");
        assert_eq!(primary.title, "Two clients");
        assert!(
            primary.body.ends_with(": climbing tonight?"),
            "{}",
            primary.body
        );
        assert_eq!(
            primary.presentation.route.group_id_hex,
            hex::encode(group.as_slice())
        );
        assert!(
            report.additional.is_empty(),
            "the first one is not shown twice"
        );

        // The wake's cursor was frozen: the app, back in front, still receives the message from the relay or its store.
        bob.owner().resume().await.expect("resume");
        bob.receive(&alice, &group, "climbing tonight?").await;
    })
    .await;
}
