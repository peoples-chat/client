// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/NotificationNetworkRecovery.kt
// (drainNotificationNetworkRecovery, runNotificationReconnectOnNetworkRestore, the retry delay)
//! What the app does when the network comes back: it wakes what waits to be sent, and catches the accounts up. A newer
//! recovery replaces an older one that has not finished; one that keeps failing is given up after four attempts, until
//! the network comes back again.

use std::{future::Future, time::Duration};

pub(crate) const MAX_ATTEMPTS: u32 = 4;
const INITIAL_RETRY_DELAY: Duration = Duration::from_millis(500);
const MAX_RETRY_DELAY: Duration = Duration::from_secs(8);

/// How one attempt ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    Success,
    /// The runtime does not run, so nothing can be caught up.
    ReceiverUnavailable,
    CatchUpFailed,
}

/// What a recovery does, over the runtime.
pub(crate) trait Recover: Send + Sync {
    /// Wakes the durable outbound queue: what was sent offline goes now. Its failure does not stop the catch-up.
    fn wake_outbound(&self) -> impl Future<Output = bool> + Send;
    /// Whether the runtime runs, so that it can catch up.
    fn receiver_ready(&self) -> impl Future<Output = bool> + Send;
    fn catch_up(&self) -> impl Future<Output = bool> + Send;
}

/// The pause after a failed attempt: 500 ms, doubled each time, eight seconds at most.
pub(crate) fn retry_delay(attempt: u32) -> Duration {
    let doublings = attempt.saturating_sub(1).min(63);
    INITIAL_RETRY_DELAY
        .checked_mul(1u32.checked_shl(doublings).unwrap_or(u32::MAX))
        .unwrap_or(MAX_RETRY_DELAY)
        .min(MAX_RETRY_DELAY)
}

/// One attempt. The outbound wake runs beside the rest and only in the first attempt of a recovery: it adds nothing
/// that the catch-up must wait for.
pub(crate) async fn attempt(recover: &impl Recover, attempt: u32) -> Outcome {
    let wake = async {
        if attempt == 1 {
            recover.wake_outbound().await;
        }
    };
    let catch_up = async {
        if !recover.receiver_ready().await {
            return Outcome::ReceiverUnavailable;
        }
        if recover.catch_up().await {
            Outcome::Success
        } else {
            Outcome::CatchUpFailed
        }
    };
    let ((), outcome) = tokio::join!(wake, catch_up);
    outcome
}

/// The generations of recoveries asked for and finished. A generation counts the network's returns.
pub(crate) trait Generations: Send + Sync {
    fn requested(&self) -> u64;
    fn completed(&self) -> u64;
    fn complete(&self, generation: u64);
    fn exhausted(&self, generation: u64);
}

/// Runs recoveries until the newest one asked for has succeeded or was given up.
pub(crate) async fn drain<F, W>(recover: &impl Recover, generations: &impl Generations, wait: W)
where
    W: Fn(Duration) -> F,
    F: Future<Output = ()>,
{
    let mut attempt_number = 1;
    let mut attempting = None;
    loop {
        let generation = generations.requested();
        if generation <= generations.completed() {
            return;
        }
        if attempting != Some(generation) {
            attempting = Some(generation);
            attempt_number = 1;
        }
        match attempt(recover, attempt_number).await {
            Outcome::Success => {
                generations.complete(generation);
                attempting = None;
            }
            Outcome::ReceiverUnavailable | Outcome::CatchUpFailed => {
                if attempt_number >= MAX_ATTEMPTS {
                    generations.exhausted(generation);
                    return;
                }
                wait(retry_delay(attempt_number)).await;
                attempt_number += 1;
            }
        }
    }
}

#[cfg(test)]
#[path = "recovery_tests.rs"]
mod tests;
