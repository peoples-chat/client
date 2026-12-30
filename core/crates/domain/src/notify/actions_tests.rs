// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's tests: whitenoise-ios/whitenoise-iosTests/NotificationActionRoutingTests.swift,
// NotificationActionBackgroundBudgetTests.swift and NotificationActionDeadlineGateTests.swift
use std::sync::Mutex;

use super::*;

fn route(message: Option<&str>) -> Route {
    Route {
        account_ref: "me".into(),
        group_id_hex: "ab".into(),
        notification_key: "key-1".into(),
        message_id_hex: message.map(Into::into),
    }
}

#[test]
fn white_noise_s_action_words() {
    let titles = action_titles();
    assert_eq!(titles.reply, "Reply");
    assert_eq!(titles.send, "Send");
    assert_eq!(titles.placeholder, "Message");
    assert_eq!(titles.mark_read, "Mark as read");
    assert_eq!(titles.open_chat_to_try_again, "Open the chat to try again.");
}

#[test]
fn a_reply_is_its_trimmed_text() {
    assert_eq!(
        operation(ActionKind::Reply, Some("  hello\n"), route(Some("m1"))),
        Some(Operation::Reply {
            route: route(Some("m1")),
            text: "hello".into()
        })
    );
}

#[test]
fn an_empty_reply_is_nothing() {
    for text in [None, Some(""), Some(" \n\t ")] {
        assert_eq!(operation(ActionKind::Reply, text, route(Some("m1"))), None);
    }
}

#[test]
fn a_reply_over_the_limit_is_refused_and_never_shortened() {
    let longest = "a".repeat(MAX_MESSAGE_LENGTH);
    assert!(matches!(
        operation(ActionKind::Reply, Some(&longest), route(Some("m1"))),
        Some(Operation::Reply { text, .. }) if text == longest
    ));
    let longer = "a".repeat(MAX_MESSAGE_LENGTH + 1);
    assert_eq!(
        operation(ActionKind::Reply, Some(&longer), route(Some("m1"))),
        Some(Operation::RejectedReply {
            route: route(Some("m1"))
        })
    );
}

#[test]
fn the_limit_counts_characters_as_the_reader_does() {
    // Each is one character of several bytes.
    let flags = "🇩🇰".repeat(MAX_MESSAGE_LENGTH);
    assert!(admits_text(&flags));
    assert!(!admits_text(&format!("{flags}🇩🇰")));
}

#[test]
fn mark_as_read_needs_the_message() {
    assert_eq!(
        operation(ActionKind::MarkRead, None, route(Some("m1"))),
        Some(Operation::MarkRead {
            route: route(Some("m1")),
            message_id_hex: "m1".into()
        })
    );
    assert_eq!(operation(ActionKind::MarkRead, None, route(None)), None);
    assert_eq!(operation(ActionKind::MarkRead, None, route(Some(""))), None);
}

#[test]
fn a_reply_does_not_need_the_message() {
    assert!(matches!(
        operation(ActionKind::Reply, Some("hi"), route(None)),
        Some(Operation::Reply { .. })
    ));
}

#[test]
fn operations_never_show_their_text_in_a_log() {
    let reply = operation(ActionKind::Reply, Some("secret words"), route(Some("m1"))).unwrap();
    assert!(!format!("{reply:?}").contains("secret"));
    assert!(!format!("{:?}", route(Some("m1"))).contains("key-1"));
}

const REQUESTED: Duration = Duration::from_secs(20);

#[test]
fn in_front_the_whole_deadline_holds() {
    assert_eq!(
        effective_deadline(REQUESTED, Some(1.0), ActionContext::Foreground),
        Some(REQUESTED)
    );
    assert_eq!(
        effective_deadline(REQUESTED, None, ActionContext::Foreground),
        Some(REQUESTED)
    );
}

#[test]
fn in_the_background_six_seconds_are_kept_for_closing_the_storage() {
    assert_eq!(
        effective_deadline(REQUESTED, Some(30.0), ActionContext::Background),
        Some(REQUESTED)
    );
    assert_eq!(
        effective_deadline(REQUESTED, Some(16.0), ActionContext::Background),
        Some(Duration::from_secs(10))
    );
    assert_eq!(
        effective_deadline(REQUESTED, Some(7.0), ActionContext::Background),
        Some(Duration::from_secs(1))
    );
    // Less than a second for the work: not tried.
    assert_eq!(
        effective_deadline(REQUESTED, Some(6.5), ActionContext::Background),
        None
    );
    assert_eq!(
        effective_deadline(REQUESTED, Some(f64::NAN), ActionContext::Background),
        None
    );
}

#[test]
fn an_unbounded_background_time_keeps_the_deadline() {
    assert_eq!(
        effective_deadline(REQUESTED, Some(f64::MAX), ActionContext::Background),
        Some(REQUESTED)
    );
    assert_eq!(
        effective_deadline(REQUESTED, None, ActionContext::Background),
        Some(REQUESTED)
    );
}

#[test]
fn a_start_without_a_screen_is_capped_at_eighteen_seconds() {
    assert_eq!(
        effective_deadline(
            REQUESTED,
            Some(f64::MAX),
            ActionContext::ColdBackgroundLaunch
        ),
        Some(Duration::from_secs(18))
    );
    assert_eq!(
        effective_deadline(REQUESTED, Some(20.0), ActionContext::ColdBackgroundLaunch),
        Some(Duration::from_secs(14))
    );
}

#[test]
fn a_zero_deadline_is_none() {
    assert_eq!(
        effective_deadline(Duration::ZERO, None, ActionContext::Foreground),
        None
    );
}

#[test]
fn failures_have_white_noise_s_words() {
    assert_eq!(
        ActionFailure::ReplyNotSent.english(),
        ("Reply not sent", "Open the chat to try again.")
    );
    assert_eq!(
        ActionFailure::MarkReadFailed.english(),
        ("Couldn't mark as read", "Open the chat to try again.")
    );
    assert_eq!(
        ActionFailure::ReplyTooLong.english(),
        ("Message too long", "Shorten your message, then send again.")
    );
}

#[test]
fn each_operation_has_its_failure() {
    let route = route(Some("m1"));
    assert_eq!(
        ActionFailure::of(&Operation::Reply {
            route: route.clone(),
            text: "hi".into()
        }),
        ActionFailure::ReplyNotSent
    );
    assert_eq!(
        ActionFailure::of(&Operation::RejectedReply {
            route: route.clone()
        }),
        ActionFailure::ReplyTooLong
    );
    assert_eq!(
        ActionFailure::of(&Operation::MarkRead {
            route,
            message_id_hex: "m1".into()
        }),
        ActionFailure::MarkReadFailed
    );
}

#[test]
fn a_failure_notice_opens_the_chat_and_no_read_takes_it_away() {
    let notice = ActionFailure::ReplyNotSent.notification(&route(Some("m1")), 42);
    assert_eq!(notice.id, "action-failure:key-1");
    assert_eq!(notice.thread_id, "me:ab");
    assert_eq!(notice.title, "Reply not sent");
    assert_eq!(notice.body, "Open the chat to try again.");
    assert_eq!(notice.route, route(Some("m1")));
    assert_eq!(notice.delay_ms, 0);
    assert_eq!(notice.timestamp_ms, 42);
    assert!(notice.is_action_failure);
    // Not a message's: no actions, and the read cleanup passes it by.
    assert!(!notice.is_message);
    assert_eq!(notice.public_body, "New encrypted message");
}

#[test]
fn the_exact_cleanup_leaves_a_chat_s_batch_to_the_read() {
    assert_eq!(
        exact_delivered_to_remove(&route(Some("m1"))),
        Some("key-1".into())
    );
    let mut batch = route(Some("m1"));
    batch.notification_key = "foreground-chat:me:ab".into();
    assert_eq!(exact_delivered_to_remove(&batch), None);
    batch.notification_key = String::new();
    assert_eq!(exact_delivered_to_remove(&batch), None);
}

/// MDK as a script: what each call answers, and what was asked.
#[derive(Default)]
struct Script {
    send_fails: bool,
    mark_fails: bool,
    still_has_unread: Option<bool>,
    /// The send never ends.
    send_hangs: bool,
    /// The read never ends.
    read_hangs: bool,
    calls: Mutex<Vec<String>>,
}

impl Script {
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl ActionRuntime for Script {
    fn send_text(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        text: String,
    ) -> impl Future<Output = Result<(), ()>> + Send {
        self.calls
            .lock()
            .unwrap()
            .push(format!("send {account_ref} {group_id_hex} {text}"));
        let (fails, hangs) = (self.send_fails, self.send_hangs);
        async move {
            if hangs {
                std::future::pending::<()>().await;
            }
            if fails { Err(()) } else { Ok(()) }
        }
    }

    fn initialize_read_state(
        &self,
        account_ref: &str,
        group_id_hex: &str,
    ) -> impl Future<Output = ()> + Send {
        self.calls
            .lock()
            .unwrap()
            .push(format!("initialize {account_ref} {group_id_hex}"));
        async {}
    }

    fn mark_read(
        &self,
        account_ref: &str,
        group_id_hex: &str,
        message_id_hex: &str,
    ) -> impl Future<Output = Result<Option<bool>, ()>> + Send {
        self.calls.lock().unwrap().push(format!(
            "read {account_ref} {group_id_hex} {message_id_hex}"
        ));
        let (fails, unread, hangs) = (self.mark_fails, self.still_has_unread, self.read_hangs);
        async move {
            if hangs {
                std::future::pending::<()>().await;
            }
            if fails { Err(()) } else { Ok(unread) }
        }
    }
}

fn reply(text: &str) -> Operation {
    Operation::Reply {
        route: route(Some("m1")),
        text: text.into(),
    }
}

fn mark_read() -> Operation {
    Operation::MarkRead {
        route: route(Some("m1")),
        message_id_hex: "m1".into(),
    }
}

#[tokio::test]
async fn a_reply_sends_then_reads_the_message_it_answers() {
    let script = Script {
        still_has_unread: Some(false),
        ..Script::default()
    };
    let succeeded = AtomicBool::new(false);
    let performed = perform(&reply("hi"), &script, &succeeded).await;
    assert_eq!(
        script.calls(),
        ["send me ab hi", "initialize me ab", "read me ab m1"]
    );
    assert_eq!(
        performed,
        Performed {
            succeeded: true,
            read: Some(ReadDone {
                message_id_hex: "m1".into(),
                still_has_unread: Some(false)
            })
        }
    );
    assert!(succeeded.load(Ordering::SeqCst));
}

#[tokio::test]
async fn a_reply_that_is_not_sent_reads_nothing() {
    let script = Script {
        send_fails: true,
        ..Script::default()
    };
    let performed = perform(&reply("hi"), &script, &AtomicBool::new(false)).await;
    assert_eq!(script.calls(), ["send me ab hi"]);
    assert_eq!(performed, Performed::default());
}

#[tokio::test]
async fn a_read_that_fails_after_a_reply_is_no_failure_of_the_reply() {
    let script = Script {
        mark_fails: true,
        ..Script::default()
    };
    let performed = perform(&reply("hi"), &script, &AtomicBool::new(false)).await;
    assert!(performed.succeeded);
    assert_eq!(performed.read, None);
}

#[tokio::test]
async fn a_reply_without_a_message_reads_nothing() {
    let script = Script::default();
    let operation = Operation::Reply {
        route: route(None),
        text: "hi".into(),
    };
    let performed = perform(&operation, &script, &AtomicBool::new(false)).await;
    assert_eq!(script.calls(), ["send me ab hi"]);
    assert!(performed.succeeded);
}

#[tokio::test]
async fn mark_as_read_sets_up_the_read_state_first() {
    let script = Script {
        still_has_unread: Some(true),
        ..Script::default()
    };
    let succeeded = AtomicBool::new(false);
    let performed = perform(&mark_read(), &script, &succeeded).await;
    assert_eq!(script.calls(), ["initialize me ab", "read me ab m1"]);
    assert!(performed.succeeded);
    assert_eq!(
        performed.read,
        Some(ReadDone {
            message_id_hex: "m1".into(),
            still_has_unread: Some(true)
        })
    );
    assert!(succeeded.load(Ordering::SeqCst));
}

#[tokio::test]
async fn mark_as_read_that_fails_is_a_failure() {
    let script = Script {
        mark_fails: true,
        ..Script::default()
    };
    let performed = perform(&mark_read(), &script, &AtomicBool::new(false)).await;
    assert_eq!(performed, Performed::default());
}

#[tokio::test]
async fn a_rejected_reply_sends_nothing() {
    let script = Script::default();
    let operation = Operation::RejectedReply {
        route: route(Some("m1")),
    };
    let performed = perform(&operation, &script, &AtomicBool::new(false)).await;
    assert!(script.calls().is_empty());
    assert!(!performed.succeeded);
}

#[tokio::test(start_paused = true)]
async fn a_send_past_the_deadline_is_a_failure() {
    let script = Script {
        send_hangs: true,
        ..Script::default()
    };
    let succeeded = Arc::new(AtomicBool::new(false));
    let operation = reply("hi");
    let performed = within_deadline(
        ACTION_DEADLINE,
        succeeded.clone(),
        perform(&operation, &script, &succeeded),
    )
    .await;
    assert!(!performed.succeeded);
}

#[tokio::test(start_paused = true)]
async fn a_sent_reply_whose_read_outlasts_the_deadline_is_still_sent() {
    let script = Script {
        read_hangs: true,
        ..Script::default()
    };
    let succeeded = Arc::new(AtomicBool::new(false));
    let operation = reply("hi");
    let performed = within_deadline(
        ACTION_DEADLINE,
        succeeded.clone(),
        perform(&operation, &script, &succeeded),
    )
    .await;
    assert!(performed.succeeded);
    assert_eq!(performed.read, None);
}

#[test]
fn after_a_sent_reply_the_read_and_the_exact_notification_go_and_nothing_is_told() {
    let read = ReadDone {
        message_id_hex: "m1".into(),
        still_has_unread: Some(false),
    };
    let performed = Performed {
        succeeded: true,
        read: Some(read.clone()),
    };
    assert_eq!(
        finish(&reply("hi"), performed, Some(3), false),
        Finish {
            read: Some(read),
            badge: Some(3),
            remove_delivered: Some("key-1".into()),
            failure: None,
        }
    );
}

#[test]
fn a_failure_is_a_toast_in_front_and_a_notification_behind() {
    for (operation, failure) in [
        (reply("hi"), ActionFailure::ReplyNotSent),
        (mark_read(), ActionFailure::MarkReadFailed),
        (
            Operation::RejectedReply {
                route: route(Some("m1")),
            },
            ActionFailure::ReplyTooLong,
        ),
    ] {
        let in_front = finish(&operation, Performed::default(), None, true);
        assert_eq!(in_front.failure, Some((failure, FailureSurface::Toast)));
        // Nothing was done: nothing is taken away.
        assert_eq!((in_front.read, in_front.remove_delivered), (None, None));
        assert_eq!(
            finish(&operation, Performed::default(), None, false).failure,
            Some((failure, FailureSurface::Notification))
        );
    }
}

#[test]
fn a_badge_too_large_for_the_phone_is_the_largest() {
    assert_eq!(
        finish(&mark_read(), Performed::default(), Some(u64::MAX), false).badge,
        Some(u32::MAX)
    );
}
