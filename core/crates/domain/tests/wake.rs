// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/NotificationServiceWakeCoordinatorTests.swift (a
// wake collects with a frozen cursor and closes), over two installations and a relay on this machine.
//! The wake collector against a real message: see docs/notifications.md.

use std::time::Duration;

use pc_domain::{
    notify::wake::{WakeOptions, WakeSource, collect},
    notify::{NotificationPreviewMode, PreferencesStore, service::WakeOutcome},
};
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario};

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

/// The other side of the notification extension's proof on a simulator (#1092, docs/notifications.md): the relay on
/// this machine and Alice, steered through files in `.factory/wake-proof/`. It writes `relay` (the relay's address) and
/// `alice` (her account); once `bob` holds the simulator's account (its npub, or its id in hex) it invites it to "Wake
/// proof" and writes `group`.
/// Then, for each file it finds: `send-<n>` sends its text and writes `sent-<n>`; `offline` and `online` cut and restore
/// every connection to the relay; `stop` ends it.
///
/// `npm run cargo -- test --manifest-path src-tauri/Cargo.toml -p pc-domain --test wake simulator_peer -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "the peer of a proof on a simulator, run by hand"]
async fn simulator_peer() {
    use std::{fs, path::Path, time::Instant};

    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../.factory/wake-proof");
    fs::create_dir_all(&folder).expect("the proof's folder");
    let file = |name: &str| folder.join(name);
    let take = |name: &str| {
        let text = fs::read_to_string(file(name)).ok()?;
        fs::remove_file(file(name)).expect("take the file");
        Some(text.trim().to_owned())
    };
    let relay = TestRelay::start().await;
    fs::write(file("relay"), relay.url()).expect("write the relay");
    let alice = Client::with_account(&relay).await;
    fs::write(file("alice"), alice.account()).expect("write Alice");
    println!("relay {} alice {}", relay.url(), alice.account());

    let deadline = Instant::now() + Duration::from_secs(60 * 60);
    let mut group = None;
    while Instant::now() < deadline {
        if group.is_none()
            && let Some(bob) = take("bob")
        {
            // The npub the profile shows, or the id in hex.
            let bob = nostr::prelude::PublicKey::parse(&bob)
                .expect("Bob's npub or hex id")
                .to_hex();
            let created = alice
                .lease()
                .runtime
                .create_group(alice.account(), "Wake proof", &[bob], None)
                .await
                .expect("create the group")
                .operation
                .expect("Bob can be invited");
            fs::write(file("group"), hex::encode(created.as_slice())).expect("write the group");
            println!("invited");
            group = Some(created);
        }
        for entry in fs::read_dir(&folder).expect("the folder").flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if let (Some(n), Some(group)) = (name.strip_prefix("send-"), group.as_ref()) {
                let text = take(&name).unwrap_or_default();
                alice.send(group, &text).await;
                fs::write(file(&format!("sent-{n}")), &text).expect("write sent");
                println!("sent {n}");
            }
        }
        if take("offline").is_some() {
            relay.set_offline(true);
            fs::write(file("is-offline"), "").expect("write");
            println!("offline");
        }
        if take("online").is_some() {
            relay.set_offline(false);
            let _ = fs::remove_file(file("is-offline"));
            println!("online");
        }
        if take("stop").is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let _ = fs::remove_file(file("relay"));
}
