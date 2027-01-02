// SPDX-License-Identifier: AGPL-3.0-only
//! The attempts of a retry and what a window shows meanwhile. The cases are those of the page's tests of `retrySend`
//! (src/features/conversation/composer/failedSend.ts) before it moved.

use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
};

use super::*;

/// Answers of `converge` and `status` in turn; the last one again when they run out.
struct Script {
    converged: RefCell<VecDeque<Result<u32, OpenError>>>,
    statuses: RefCell<VecDeque<Option<Delivery>>>,
    attempts: Cell<usize>,
}

impl Script {
    fn new(converged: Vec<Result<u32, OpenError>>, statuses: Vec<Option<Delivery>>) -> Self {
        Self {
            converged: RefCell::new(converged.into()),
            statuses: RefCell::new(statuses.into()),
            attempts: Cell::new(0),
        }
    }

    async fn run(&self) -> Result<RetryOutcome, OpenError> {
        attempts(
            || {
                self.attempts.set(self.attempts.get() + 1);
                let mut answers = self.converged.borrow_mut();
                let answer = if answers.len() > 1 {
                    answers.pop_front()
                } else {
                    answers.front().cloned()
                };
                std::future::ready(answer.unwrap_or(Ok(0)))
            },
            || {
                let mut answers = self.statuses.borrow_mut();
                let answer = if answers.len() > 1 {
                    answers.pop_front()
                } else {
                    answers.front().copied()
                };
                std::future::ready(Ok(answer.unwrap_or(Some(Delivery::Failed))))
            },
        )
        .await
    }
}

fn error(code: CommandError) -> Result<u32, OpenError> {
    Err(OpenError::Command(code))
}

fn busy() -> CommandError {
    CommandError::AccountWorkerBusy
}

#[tokio::test(start_paused = true)]
async fn it_is_delivered_once_an_attempt_publishes() {
    let script = Script::new(vec![Ok(0), Ok(0), Ok(1)], vec![Some(Delivery::Failed)]);
    let started = tokio::time::Instant::now();
    assert!(matches!(script.run().await, Ok(RetryOutcome::Delivered)));
    assert_eq!(script.attempts.get(), 3);
    assert_eq!(started.elapsed(), BETWEEN * 2);
}

#[tokio::test(start_paused = true)]
async fn one_the_row_says_was_sent_is_not_tried() {
    let script = Script::new(vec![Ok(0)], vec![Some(Delivery::Sent)]);
    assert!(matches!(script.run().await, Ok(RetryOutcome::Delivered)));
    assert_eq!(script.attempts.get(), 0);
}

#[tokio::test(start_paused = true)]
async fn six_attempts_that_publish_nothing_fail_with_the_last_error() {
    let script = Script::new(vec![error(busy()), Ok(0)], vec![Some(Delivery::Failed)]);
    let started = tokio::time::Instant::now();
    // The last attempt answered no error.
    assert!(matches!(
        script.run().await,
        Ok(RetryOutcome::Failed { error: None })
    ));
    assert_eq!(script.attempts.get(), ATTEMPTS);
    assert_eq!(started.elapsed(), BETWEEN * 5);

    let script = Script::new(vec![error(busy())], vec![Some(Delivery::Failed)]);
    assert!(matches!(
        script.run().await,
        Ok(RetryOutcome::Failed {
            error: Some(CommandError::AccountWorkerBusy)
        })
    ));
}

#[tokio::test(start_paused = true)]
async fn a_group_this_device_must_be_let_into_again_is_not_tried_again() {
    let hopeless = CommandError::GroupUnrecoverableRepairRequired {
        group_id_hex: "ab".into(),
    };
    let script = Script::new(vec![error(hopeless)], vec![Some(Delivery::Failed)]);
    assert!(matches!(
        script.run().await,
        Ok(RetryOutcome::Failed {
            error: Some(CommandError::GroupUnrecoverableRepairRequired { .. })
        })
    ));
    assert_eq!(script.attempts.get(), 1);
}

#[tokio::test(start_paused = true)]
async fn a_timed_out_attempt_may_have_delivered_it_all_the_same() {
    let script = Script::new(
        vec![error(CommandError::AccountWorkerResponseTimedOut)],
        vec![Some(Delivery::Failed), Some(Delivery::Sent)],
    );
    assert!(matches!(script.run().await, Ok(RetryOutcome::Delivered)));
    assert_eq!(script.attempts.get(), 1);
}

#[tokio::test(start_paused = true)]
async fn one_that_is_gone_meanwhile_is_gone_and_a_closed_scope_ends_it() {
    let mut statuses = vec![Some(Delivery::Failed); ATTEMPTS];
    statuses.push(None);
    let script = Script::new(vec![Ok(0)], statuses);
    assert!(matches!(script.run().await, Ok(RetryOutcome::Gone)));

    let script = Script::new(
        vec![Err(OpenError::SCOPE_CLOSED)],
        vec![Some(Delivery::Failed)],
    );
    assert!(matches!(script.run().await, Err(OpenError::Scope(_))));
    assert_eq!(script.attempts.get(), 1);
}

#[test]
fn a_window_shows_it_sending_while_it_is_tried_and_sent_until_its_row_says_so() {
    let (changes, mut told) = broadcast::channel(8);
    let retries = Retries::new(changes);
    assert_eq!(retries.shown("m1", Delivery::Failed), None);
    assert!(retries.begin("AB", "m1"));
    assert_eq!(told.try_recv().as_deref(), Ok("ab"));
    // A second press does nothing.
    assert!(!retries.begin("AB", "m1"));
    assert_eq!(
        retries.shown("m1", Delivery::Failed),
        Some(Delivery::Sending)
    );

    retries.end("AB", "m1", true);
    assert_eq!(told.try_recv().as_deref(), Ok("ab"));
    assert_eq!(retries.shown("m1", Delivery::Failed), Some(Delivery::Sent));
    assert!(!retries.begin("AB", "m1"), "delivered already");
    // MDK's row says so: it is its own again.
    assert_eq!(retries.shown("m1", Delivery::Sent), None);
    assert_eq!(retries.shown("m1", Delivery::Failed), None);

    // Not delivered: as its row says.
    assert!(retries.begin("AB", "m2"));
    retries.end("AB", "m2", false);
    assert_eq!(retries.shown("m2", Delivery::Failed), None);
}
