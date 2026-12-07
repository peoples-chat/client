// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/PushWakeRecoveryController.kt
// (runPushWakeRecoveryAttempt, drainPendingPushWakeCatchUpIfNeeded, performAccountCatchUp, acknowledgePendingPushWakeCatchUp),
// notifications/PushWakeAttemptBudget.kt and state/NotificationPushDrain.kt (awaitNotificationPushDrain)
//! One try at what a push owes: start the runtime, catch every account up, and wait up to ten seconds for the
//! notifications that brings. The same for the running app, the service and the job; one at a time in the process.

use std::{future::Future, time::Duration};

use tokio::sync::watch;

use super::store::{MAX_ATTEMPTS, Reservation, WakeStore};
use crate::runtime::{AppRuntime, RuntimePhase};

/// How long a try waits for the notifications a catch-up brings.
pub(crate) const DRAIN_TIMEOUT: Duration = Duration::from_secs(10);

/// The try failed; it cost one of the tries.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Failed;

/// What a try needs of the process.
pub(crate) trait Recovery {
    /// Starts the runtime, once; true when it runs. The notifications are followed from then on.
    fn start_runtime(&self) -> impl Future<Output = bool> + Send;
    /// MDK's catch-up of every account; true when it worked.
    fn catch_up(&self) -> impl Future<Output = bool> + Send;
    /// How many notifications have been handled so far.
    fn handled(&self) -> u64;
    /// True once more than `before` are handled, false after `timeout`.
    fn handled_after(&self, before: u64, timeout: Duration) -> impl Future<Output = bool> + Send;
}

/// One try at a time in the process, whoever asks.
static ONE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Runs one try if a wake is owed and the budget allows it. Answers whether a notification came within ten seconds.
pub(crate) async fn run(
    store: &WakeStore,
    recovery: &impl Recovery,
    now_ms: impl Fn() -> u64,
) -> Result<bool, Failed> {
    let _one = ONE.lock().await;
    let attempts = store.attempts();
    if !store.pending() || attempts >= MAX_ATTEMPTS || store.retry_delay(now_ms()) > 0 {
        return Ok(false);
    }
    // Counted before the start, so that a notification that comes quickly is not missed.
    let before = recovery.handled();
    if !recovery.start_runtime().await || !catch_up(store, recovery, &now_ms).await {
        // A start that failed before a try was taken costs one all the same: else it would be tried for ever.
        if store.attempts() == attempts && store.reserve(now_ms()) == Reservation::Claimed {
            store.defer(now_ms());
        }
        return Err(Failed);
    }
    Ok(recovery.handled_after(before, DRAIN_TIMEOUT).await)
}

/// The process's runtime, and the notifications it follows.
pub(crate) struct ProcessRecovery {
    pub(crate) runtime: AppRuntime,
    pub(crate) handled: watch::Receiver<u64>,
}

impl Recovery for ProcessRecovery {
    async fn start_runtime(&self) -> bool {
        // One start: the job's and the service's tries are the budget's, not the runtime owner's.
        self.runtime
            .start()
            .await
            .is_ok_and(|state| state.phase == RuntimePhase::Running)
    }

    async fn catch_up(&self) -> bool {
        let Ok(lease) = self.runtime.lease() else {
            return false;
        };
        lease.runtime.catch_up_accounts().await.is_ok()
    }

    fn handled(&self) -> u64 {
        *self.handled.borrow()
    }

    async fn handled_after(&self, before: u64, timeout: Duration) -> bool {
        more_than(self.handled.clone(), before, timeout).await
    }
}

/// True once the count passes `before`, false after `timeout` or when nobody counts any more.
pub(crate) async fn more_than(
    mut handled: watch::Receiver<u64>,
    before: u64,
    timeout: Duration,
) -> bool {
    tokio::time::timeout(timeout, handled.wait_for(|count| *count > before))
        .await
        .is_ok_and(|waited| waited.is_ok())
}

/// Catches up against the budget,and clears the wake it saw if that worked. True when nothing was owed.
async fn catch_up(store: &WakeStore, recovery: &impl Recovery, now_ms: &impl Fn() -> u64) -> bool {
    let generation = store.generation();
    if generation == 0 {
        return true;
    }
    if store.reserve(now_ms()) != Reservation::Claimed {
        return false;
    }
    let caught_up = recovery.catch_up().await;
    let settled = if caught_up {
        store.complete()
    } else {
        store.defer(now_ms())
    };
    if !(caught_up && settled) {
        return false;
    }
    // A wake that came during the fetch has a newer generation, and stays.
    store.clear(generation);
    true
}
