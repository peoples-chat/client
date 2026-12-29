// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppState+NotificationActions.swift (reply and mark as
// read against the live runtime, or a frozen one while the app's is suspended), over two installations and a relay on
// this machine.
//! A notification's Reply and Mark as read against real runtimes: see plugins/notify/README.md.

use std::time::Duration;

use pc_domain::ports::notifier::Route;
use pc_testkit::two_clients::{Client, TestRelay, group_of_two, scenario};
use peoples_chat_lib::plugins::notify::{
    actions::{Operation, ReadDone},
    run_action,
};

const DEADLINE: Duration = Duration::from_secs(40);

/// Bob has had the chat open once: what comes afterwards is unread.
fn opened(client: &Client, group: &str) {
    client
        .lease()
        .runtime
        .initialize_chat_read_state(client.account(), group)
        .expect("set up the read state");
}

fn route(client: &Client, group: &str, message: &str) -> Route {
    Route {
        account_ref: client.account().to_owned(),
        group_id_hex: group.to_owned(),
        notification_key: "key".to_owned(),
        message_id_hex: Some(message.to_owned()),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reply_from_a_notification_while_the_app_is_suspended_is_sent_and_reads_the_message() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let group_hex = hex::encode(group.as_slice());
        opened(&bob, &group_hex);
        alice.send(&group, "climbing tonight?").await;
        let message = bob.receive(&alice, &group, "climbing tonight?").await;
        assert!(bob.chat(&group).expect("the chat").has_unread);

        // As iOS does in the background: the action runs on a frozen runtime of its own.
        bob.owner().suspend().await;
        let reply = Operation::Reply {
            route: route(&bob, &group_hex, &message),
            text: "yes, at six".to_owned(),
        };
        let run = run_action(bob.owner(), true, &reply, DEADLINE).await;
        assert!(run.performed.succeeded, "{run:?}");
        assert_eq!(
            run.performed.read,
            Some(ReadDone {
                message_id_hex: message.clone(),
                still_has_unread: Some(false)
            })
        );
        // Counted on the frozen runtime, for the icon: nothing is unread any more.
        assert_eq!(run.badge, Some(0));

        // The frozen runtime was closed: the app opens its folder again, and the read stays.
        bob.owner().resume().await.expect("resume");
        assert!(!bob.chat(&group).expect("the chat").has_unread);
        alice.receive(&bob, &group, "yes, at six").await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn mark_as_read_from_a_notification_uses_the_running_app_s_runtime() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let group_hex = hex::encode(group.as_slice());
        opened(&bob, &group_hex);
        alice.send(&group, "first").await;
        let first = bob.receive(&alice, &group, "first").await;
        // Messages are ordered by their second: the next one must be later.
        tokio::time::sleep(Duration::from_millis(1_100)).await;
        alice.send(&group, "second").await;
        bob.receive(&alice, &group, "second").await;

        // The first only: the second stays unread, so the chat's other notifications stay.
        let mark = Operation::MarkRead {
            route: route(&bob, &group_hex, &first),
            message_id_hex: first.clone(),
        };
        let run = run_action(bob.owner(), false, &mark, DEADLINE).await;
        assert!(run.performed.succeeded, "{run:?}");
        assert_eq!(
            run.performed.read,
            Some(ReadDone {
                message_id_hex: first,
                still_has_unread: Some(true)
            })
        );
        // The running app's badge follows MDK by itself.
        assert_eq!(run.badge, None);
        assert!(bob.chat(&group).expect("the chat").has_unread);
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_action_for_an_account_that_is_not_here_fails_and_sends_nothing() {
    scenario(async {
        let relay = TestRelay::start().await;
        let alice = Client::with_account(&relay).await;
        let bob = Client::with_account(&relay).await;
        let group = group_of_two(&alice, &bob).await;
        let group_hex = hex::encode(group.as_slice());
        let mut stranger = route(&bob, &group_hex, &"00".repeat(32));
        stranger.account_ref = "nobody".to_owned();
        let reply = Operation::Reply {
            route: stranger.clone(),
            text: "hello".to_owned(),
        };
        let run = run_action(bob.owner(), false, &reply, DEADLINE).await;
        assert!(!run.performed.succeeded);
        let mark = Operation::MarkRead {
            route: stranger,
            message_id_hex: "00".repeat(32),
        };
        assert!(
            !run_action(bob.owner(), false, &mark, DEADLINE)
                .await
                .performed
                .succeeded
        );
        // A reply over the limit never reaches MDK.
        let rejected = Operation::RejectedReply {
            route: route(&bob, &group_hex, &"00".repeat(32)),
        };
        assert!(
            !run_action(bob.owner(), false, &rejected, DEADLINE)
                .await
                .performed
                .succeeded
        );
        assert!(
            alice
                .messages(&group)
                .iter()
                .all(|m| m.plaintext != "hello")
        );
    })
    .await;
}
