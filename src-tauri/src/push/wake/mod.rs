// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/
// PushWakeRecoveryCoordinator.kt, PushWakeRecoveryScheduler.kt and PushWakeRecoveryWorker.kt
//! What an Android push starts: the app that runs catches up itself; else, for a high-priority push, the background
//! service starts once; else, or when Android refuses that, a WorkManager job. Four tries for all of them together
//! (`store`), one at a time (`attempt`). Kotlin carries the decisions out (plugins/push, `PushWake*.kt`), over the
//! functions in `android.rs`.

pub(crate) mod attempt;
pub(crate) mod store;

#[cfg(all(feature = "push", target_os = "android"))]
mod android;

#[cfg(test)]
mod tests;

use std::{
    future::Future,
    sync::{Mutex, PoisonError},
};

use store::{MAX_ATTEMPTS, WakeStore};

/// The priority Firebase delivered the push with. Only that counts, not the one it was sent with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Priority {
    High,
    Normal,
    Unknown,
}

impl Priority {
    /// Firebase's `RemoteMessage.PRIORITY_*`: 1 high, 2 normal, anything else unknown.
    pub(crate) fn of_firebase(priority: i32) -> Self {
        match priority {
            1 => Self::High,
            2 => Self::Normal,
            _ => Self::Unknown,
        }
    }
}

/// Who took the wake on. A failure is never reported as handed over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Dispatch {
    /// The app that runs in this process catches up itself.
    Owner,
    /// The background service started once for it.
    Service,
    /// A job is queued.
    Scheduled,
    /// The wake could not be written down.
    PersistenceFailed,
    /// No job could be queued; the wake stays owed for the next push or the app's start.
    ScheduleFailed,
    /// The tries are used up until the cool-down ends.
    Exhausted,
}

impl Dispatch {
    /// The number Kotlin gets.
    pub(crate) fn code(self) -> i32 {
        match self {
            Self::Owner => 0,
            Self::Service => 1,
            Self::Scheduled => 2,
            Self::PersistenceFailed => 3,
            Self::ScheduleFailed => 4,
            Self::Exhausted => 5,
        }
    }
}

/// A push came. Writes it down first, then hands it to the running app, the service or a job, in that order.
/// `schedule` gets whether the job may be expedited.
pub(crate) fn receive(
    store: &WakeStore,
    priority: Priority,
    deleted: bool,
    now_ms: u64,
    accept_owner: impl FnOnce() -> bool,
    start_service: impl FnOnce() -> bool,
    schedule: impl FnOnce(bool) -> bool,
) -> Dispatch {
    let persisted = store.record_and_admit(now_ms);
    let ready = store.retry_delay(now_ms) == 0;
    // Firebase's "messages were dropped" asks for a fetch too, but no service: it is not a high-priority push.
    let high_priority = !deleted && priority == Priority::High;
    if !persisted {
        return Dispatch::PersistenceFailed;
    }
    if store.attempts() >= MAX_ATTEMPTS {
        return Dispatch::Exhausted;
    }
    if ready && accept_owner() {
        return Dispatch::Owner;
    }
    if ready && high_priority && start_service() {
        return Dispatch::Service;
    }
    if schedule(high_priority) {
        Dispatch::Scheduled
    } else {
        Dispatch::ScheduleFailed
    }
}

/// Android 12 (API 31) is the first that runs expedited work without a foreground service of its own.
const FIRST_EXPEDITED_SDK: i32 = 31;

/// The job to queue: expedited only when asked, on Android 12 or later, and without a pause to wait out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct WorkRequest {
    pub(crate) expedited: bool,
    pub(crate) delay_ms: u64,
}

pub(crate) fn work_request(expedited: bool, sdk: i32, delay_ms: u64) -> WorkRequest {
    WorkRequest {
        expedited: delay_ms == 0 && expedited && sdk >= FIRST_EXPEDITED_SDK,
        delay_ms,
    }
}

/// One query and its enqueue at a time, for every caller in the process.
static SCHEDULE: Mutex<()> = Mutex::new(());

/// Makes sure a job is queued for an owed wake. `queued` asks WorkManager whether one is waiting (enqueued or blocked: a
/// job that runs may not see the newest wake), `enqueue` adds one after it. True when a job is there, or none is needed.
pub(crate) fn schedule(
    store: &WakeStore,
    now_ms: u64,
    queued: impl FnOnce() -> Result<bool, ()>,
    enqueue: impl FnOnce(u64) -> Result<(), ()>,
) -> bool {
    let _one = SCHEDULE.lock().unwrap_or_else(PoisonError::into_inner);
    if !store.pending() || store.attempts() >= MAX_ATTEMPTS {
        return true;
    }
    match queued() {
        Ok(true) => true,
        Ok(false) => enqueue(store.retry_delay(now_ms)).is_ok(),
        Err(()) => false,
    }
}

/// What the job tells WorkManager.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WorkResult {
    Success,
    /// Again after WorkManager's pause: 30 s, doubling.
    Retry,
}

impl WorkResult {
    pub(crate) fn code(self) -> i32 {
        match self {
            Self::Success => 0,
            Self::Retry => 1,
        }
    }
}

/// One run of the job: at most one try. A job never fails: with the tries used up it ends, and the wake stays owed for
/// the next push. `recover` is the try; an error in it costs a retry, as a failed try does.
pub(crate) async fn work<F>(
    run_attempt_count: u32,
    store: Option<&WakeStore>,
    recovery_allowed: impl FnOnce() -> bool,
    recover: impl FnOnce() -> F,
    schedule: impl FnOnce() -> bool,
    now_ms: impl Fn() -> u64,
) -> WorkResult
where
    F: Future<Output = Result<(), attempt::Failed>>,
{
    if run_attempt_count >= MAX_ATTEMPTS {
        return WorkResult::Success;
    }
    let Some(store) = store else {
        return WorkResult::Retry;
    };
    let settled = |store: &WakeStore| !store.pending() || store.attempts() >= MAX_ATTEMPTS;
    if settled(store) {
        return WorkResult::Success;
    }
    if store.retry_delay(now_ms()) > 0 {
        return WorkResult::Retry;
    }
    if !recovery_allowed() {
        return WorkResult::Success;
    }
    if recover().await.is_err() {
        return WorkResult::Retry;
    }
    if settled(store) {
        WorkResult::Success
    } else if store.retry_delay(now_ms()) > 0 {
        WorkResult::Retry
    } else if schedule() {
        // A wake that came after the try worked needs a fresh job at once, not WorkManager's pause.
        WorkResult::Success
    } else {
        WorkResult::Retry
    }
}
