// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/notifications/
// PushWakeRecoveryCoordinatorTest.kt, PushWakeRecoveryWorkerTest.kt and PushTokenStoreTest.kt (the wake's budget)
//! What a push starts, and the tries it gets: the decisions, without Android.

use std::{
    cell::{Cell, RefCell},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use super::{
    attempt::{self, Failed, Recovery},
    store::{BACKOFF_MS, MAX_ATTEMPTS, MAX_BACKOFF_MS, Persist, Reservation, WakeState, WakeStore},
    *,
};

/// A store in memory, that can be made to fail its writes, and reopened as after a restart.
#[derive(Clone, Default)]
struct Memory {
    state: Arc<Mutex<WakeState>>,
    broken: Arc<AtomicBool>,
}

impl Persist for Memory {
    fn load(&self) -> WakeState {
        *self.state.lock().unwrap()
    }

    fn save(&self, state: &WakeState) -> bool {
        if self.broken.load(Ordering::SeqCst) {
            return false;
        }
        *self.state.lock().unwrap() = *state;
        true
    }
}

/// Runs what waits for nothing but its fakes.
fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("a runtime")
        .block_on(future)
}

fn store() -> (WakeStore, Memory) {
    let memory = Memory::default();
    (WakeStore::new(memory.clone()), memory)
}

/// What the coordinator was given, and what it asked for.
struct Platform {
    owner: bool,
    service: bool,
    schedule: bool,
    service_starts: Cell<u32>,
    scheduled: RefCell<Vec<bool>>,
}

impl Default for Platform {
    fn default() -> Self {
        Self {
            owner: false,
            service: false,
            schedule: true,
            service_starts: Cell::new(0),
            scheduled: RefCell::new(Vec::new()),
        }
    }
}

impl Platform {
    fn receive(&self, store: &WakeStore, priority: Priority, deleted: bool, now: u64) -> Dispatch {
        receive(
            store,
            priority,
            deleted,
            now,
            || self.owner,
            || {
                self.service_starts.set(self.service_starts.get() + 1);
                self.service
            },
            |expedited| {
                self.scheduled.borrow_mut().push(expedited);
                self.schedule
            },
        )
    }
}

const NOW: u64 = 1_000;

#[test]
fn a_refused_service_start_queues_an_expedited_job() {
    let (store, _) = store();
    let platform = Platform::default();
    assert_eq!(
        platform.receive(&store, Priority::High, false, NOW),
        Dispatch::Scheduled
    );
    assert_eq!(platform.service_starts.get(), 1);
    assert_eq!(*platform.scheduled.borrow(), [true]);
    assert!(store.pending());
}

#[test]
fn only_a_push_delivered_with_high_priority_may_start_the_service() {
    let (store, _) = store();
    let platform = Platform {
        service: true,
        ..Platform::default()
    };
    platform.receive(&store, Priority::Normal, false, NOW);
    platform.receive(&store, Priority::Unknown, false, NOW);
    assert_eq!(platform.service_starts.get(), 0);
    assert_eq!(*platform.scheduled.borrow(), [false, false]);
    assert_eq!(Priority::of_firebase(1), Priority::High);
    assert_eq!(Priority::of_firebase(2), Priority::Normal);
    assert_eq!(Priority::of_firebase(0), Priority::Unknown);
}

#[test]
fn dropped_pushes_ask_for_a_fetch_by_a_job() {
    let (store, _) = store();
    let platform = Platform {
        service: true,
        ..Platform::default()
    };
    platform.receive(&store, Priority::High, true, NOW);
    assert_eq!(platform.service_starts.get(), 0);
    assert_eq!(*platform.scheduled.borrow(), [false]);
    assert!(store.pending());
}

#[test]
fn a_running_app_takes_the_wake_and_nothing_else_starts() {
    let (store, _) = store();
    let platform = Platform {
        owner: true,
        service: true,
        ..Platform::default()
    };
    assert_eq!(
        platform.receive(&store, Priority::High, false, NOW),
        Dispatch::Owner
    );
    assert_eq!(platform.service_starts.get(), 0);
    assert!(platform.scheduled.borrow().is_empty());
}

#[test]
fn a_started_service_queues_no_job_beside_it() {
    let (store, _) = store();
    let platform = Platform {
        service: true,
        ..Platform::default()
    };
    assert_eq!(
        platform.receive(&store, Priority::High, false, NOW),
        Dispatch::Service
    );
    assert!(platform.scheduled.borrow().is_empty());
}

#[test]
fn a_job_that_could_not_be_queued_is_said_and_the_wake_stays_owed() {
    let (store, _) = store();
    let platform = Platform {
        schedule: false,
        ..Platform::default()
    };
    assert_eq!(
        platform.receive(&store, Priority::Normal, false, NOW),
        Dispatch::ScheduleFailed
    );
    assert!(store.pending());
}

#[test]
fn a_wake_that_cannot_be_written_down_starts_nothing() {
    let (store, memory) = store();
    memory.broken.store(true, Ordering::SeqCst);
    let platform = Platform {
        owner: true,
        service: true,
        ..Platform::default()
    };
    assert_eq!(
        platform.receive(&store, Priority::High, false, NOW),
        Dispatch::PersistenceFailed
    );
    assert_eq!(platform.service_starts.get(), 0);
    assert!(platform.scheduled.borrow().is_empty());
}

#[test]
fn used_up_tries_start_nothing_until_the_cool_down_ends() {
    let (store, _) = store();
    store.record();
    let mut now = NOW;
    for _ in 0..MAX_ATTEMPTS - 1 {
        assert_eq!(store.reserve(now), Reservation::Claimed);
        assert!(store.defer(now));
        now += MAX_BACKOFF_MS;
    }
    // The fourth try starts the cool-down of 240 s.
    assert_eq!(store.reserve(now), Reservation::Claimed);
    let platform = Platform {
        owner: true,
        service: true,
        ..Platform::default()
    };
    for _ in 0..100 {
        assert_eq!(
            platform.receive(&store, Priority::High, false, now + 1),
            Dispatch::Exhausted
        );
    }
    assert_eq!(platform.service_starts.get(), 0);
    assert!(platform.scheduled.borrow().is_empty());
    assert_eq!(store.attempts(), MAX_ATTEMPTS);
    // After the cool-down a new push opens a new episode.
    assert_eq!(
        platform.receive(&store, Priority::High, false, now + MAX_BACKOFF_MS),
        Dispatch::Owner
    );
    assert_eq!(store.attempts(), 0);
}

#[test]
fn a_push_during_a_pause_queues_a_job_for_after_it() {
    let (store, _) = store();
    store.record();
    assert_eq!(store.reserve(NOW), Reservation::Claimed);
    store.defer(NOW);
    let platform = Platform {
        owner: true,
        service: true,
        ..Platform::default()
    };
    assert_eq!(
        platform.receive(&store, Priority::High, false, NOW + 1),
        Dispatch::Scheduled
    );
    assert_eq!(platform.service_starts.get(), 0);
    assert_eq!(store.retry_delay(NOW + 1), BACKOFF_MS - 1);
}

#[test]
fn the_pauses_are_thirty_sixty_hundred_twenty_and_two_hundred_forty_seconds() {
    let (store, _) = store();
    store.record();
    let mut pauses = Vec::new();
    let mut now = NOW;
    for _ in 0..MAX_ATTEMPTS - 1 {
        assert_eq!(store.reserve(now), Reservation::Claimed);
        store.defer(now);
        let pause = store.retry_delay(now);
        pauses.push(pause);
        assert_eq!(store.reserve(now + pause - 1), Reservation::Rejected);
        now += pause;
    }
    assert_eq!(store.reserve(now), Reservation::Claimed);
    pauses.push(store.retry_delay(now));
    assert_eq!(pauses, [30_000, 60_000, 120_000, 240_000]);
    assert_eq!(store.reserve(now + MAX_BACKOFF_MS), Reservation::Rejected);
}

#[test]
fn a_clock_turned_back_cannot_lock_the_wake_out() {
    let (store, _) = store();
    store.record();
    store.reserve(10_000_000);
    store.defer(10_000_000);
    assert_eq!(store.retry_delay(0), 0);
}

#[test]
fn the_budget_survives_bursts_and_a_restart() {
    let folder = tempfile::tempdir().unwrap();
    let store = WakeStore::in_folder(folder.path());
    store.record();
    let platform = Platform::default();
    let mut now = NOW;
    for _ in 0..MAX_ATTEMPTS {
        assert_eq!(store.reserve(now), Reservation::Claimed);
        assert!(store.defer(now));
        for _ in 0..100 {
            platform.receive(&store, Priority::High, false, now);
        }
        now += MAX_BACKOFF_MS;
    }
    assert_eq!(store.attempts(), MAX_ATTEMPTS);
    let restarted = WakeStore::in_folder(folder.path());
    assert_eq!(restarted.attempts(), MAX_ATTEMPTS);
    assert!(restarted.pending());
    assert_eq!(restarted.generation(), 401);
    // The last try's cool-down is over: a new push opens a new episode, after the restart too.
    assert!(restarted.record_and_admit(now));
    assert_eq!(restarted.reserve(now), Reservation::Claimed);
    assert_eq!(restarted.attempts(), 1);
}

#[test]
fn a_catch_up_clears_only_the_wake_it_saw() {
    let (store, _) = store();
    store.record();
    let seen = store.generation();
    store.record();
    assert!(!store.clear(seen));
    assert!(store.pending());
    assert!(store.clear(store.generation()));
    assert!(!store.pending());
    store.record();
    assert!(store.generation() > seen + 1, "a later wake is a new one");
}

#[test]
fn a_store_that_cannot_be_read_is_empty() {
    let folder = tempfile::tempdir().unwrap();
    std::fs::write(folder.path().join(store::FILE), b"not json").unwrap();
    let store = WakeStore::in_folder(folder.path());
    assert!(!store.pending());
    assert!(store.record());
    assert!(WakeStore::in_folder(folder.path()).pending());
}

// The job queue.

#[test]
fn a_running_job_gets_one_successor_and_a_burst_reuses_it() {
    let (store, _) = store();
    store.record();
    let queued = Cell::new(false);
    let mut enqueues = 0;
    for _ in 0..100 {
        store.record();
        assert!(schedule(
            &store,
            NOW,
            || Ok(queued.get()),
            |_| {
                enqueues += 1;
                queued.set(true);
                Ok(())
            }
        ));
    }
    assert_eq!(enqueues, 1);
    assert_eq!(store.generation(), 101);
}

#[test]
fn nothing_owed_queues_nothing_and_asks_nothing() {
    let (store, _) = store();
    assert!(schedule(
        &store,
        NOW,
        || panic!("nothing owed must not ask"),
        |_| panic!("nothing owed must not queue")
    ));
}

#[test]
fn a_failed_query_or_enqueue_is_said_and_the_wake_stays() {
    let (store, _) = store();
    store.record();
    assert!(!schedule(&store, NOW, || Err(()), |_| Ok(())));
    assert!(!schedule(&store, NOW, || Ok(false), |_| Err(())));
    assert!(store.pending());
}

#[test]
fn a_job_waits_out_the_pause() {
    let (store, _) = store();
    store.record();
    store.reserve(NOW);
    store.defer(NOW);
    let mut delay = None;
    assert!(schedule(
        &store,
        NOW + 10_000,
        || Ok(false),
        |wait| {
            delay = Some(wait);
            Ok(())
        }
    ));
    assert_eq!(delay, Some(BACKOFF_MS - 10_000));
}

#[test]
fn only_android_12_and_later_expedite_and_never_a_job_with_a_pause() {
    assert!(!work_request(true, 30, 0).expedited);
    assert!(work_request(true, 31, 0).expedited);
    assert!(work_request(true, 34, 0).expedited);
    assert!(!work_request(false, 34, 0).expedited);
    let later = work_request(true, 34, 30_000);
    assert!(!later.expedited);
    assert_eq!(later.delay_ms, 30_000);
}

// The job.

fn work_now<F>(
    run_attempt_count: u32,
    store: Option<&WakeStore>,
    allowed: bool,
    recover: impl FnOnce() -> F,
    schedules: &Cell<u32>,
) -> WorkResult
where
    F: std::future::Future<Output = Result<(), Failed>>,
{
    block_on(work(
        run_attempt_count,
        store,
        || allowed,
        recover,
        || {
            schedules.set(schedules.get() + 1);
            true
        },
        || NOW,
    ))
}

#[test]
fn a_job_with_nothing_owed_starts_nothing() {
    let (store, _) = store();
    let schedules = Cell::new(0);
    let result = work_now(
        0,
        Some(&store),
        true,
        || async { panic!("idle must not recover") },
        &schedules,
    );
    assert_eq!(result, WorkResult::Success);
    assert_eq!(schedules.get(), 0);
}

#[test]
fn a_job_that_may_not_recover_spends_no_try() {
    let (store, _) = store();
    store.record();
    let schedules = Cell::new(0);
    let result = work_now(
        0,
        Some(&store),
        false,
        || async { panic!("must not recover") },
        &schedules,
    );
    assert_eq!(result, WorkResult::Success);
    assert_eq!(store.attempts(), 0);
    assert!(store.pending());
}

#[test]
fn a_quiet_success_has_no_successor() {
    let (store, _) = store();
    store.record();
    let schedules = Cell::new(0);
    let result = work_now(
        0,
        Some(&store),
        true,
        || async {
            store.clear(store.generation());
            Ok(())
        },
        &schedules,
    );
    assert_eq!(result, WorkResult::Success);
    assert_eq!(schedules.get(), 0);
}

#[test]
fn a_wake_during_the_try_gets_a_successor() {
    let (store, _) = store();
    store.record();
    let schedules = Cell::new(0);
    let result = work_now(
        0,
        Some(&store),
        true,
        || async {
            store.clear(store.generation());
            store.record();
            Ok(())
        },
        &schedules,
    );
    assert_eq!(result, WorkResult::Success);
    assert_eq!(schedules.get(), 1);
    assert!(store.pending());
}

#[test]
fn failures_retry_four_times_and_then_the_job_ends() {
    let (store, _) = store();
    store.record();
    let generation = store.generation();
    let schedules = Cell::new(0);
    for run in 0..MAX_ATTEMPTS {
        assert_eq!(
            work_now(
                run,
                Some(&store),
                true,
                || async { Err(Failed) },
                &schedules
            ),
            WorkResult::Retry
        );
    }
    assert_eq!(
        work_now(
            MAX_ATTEMPTS,
            Some(&store),
            true,
            || async { panic!("must not run") },
            &schedules
        ),
        WorkResult::Success
    );
    assert_eq!(schedules.get(), 0);
    assert_eq!(store.generation(), generation);
}

#[test]
fn a_store_that_cannot_open_retries_within_the_same_bound() {
    let schedules = Cell::new(0);
    for run in 0..MAX_ATTEMPTS {
        assert_eq!(
            work_now(
                run,
                None,
                true,
                || async { panic!("must not run") },
                &schedules
            ),
            WorkResult::Retry
        );
    }
    assert_eq!(
        work_now(
            MAX_ATTEMPTS,
            None,
            true,
            || async { panic!("must not run") },
            &schedules
        ),
        WorkResult::Success
    );
}

#[test]
fn a_job_in_a_pause_comes_back_after_it() {
    let (store, _) = store();
    store.record();
    store.reserve(NOW);
    store.defer(NOW);
    let schedules = Cell::new(0);
    assert_eq!(
        work_now(
            0,
            Some(&store),
            true,
            || async { panic!("must wait") },
            &schedules
        ),
        WorkResult::Retry
    );
}

// One try.

#[derive(Default)]
struct FakeRecovery {
    starts: bool,
    catches_up: bool,
    /// Notifications handled by the catch-up.
    brings: u64,
    handled: AtomicU64,
    caught_up: AtomicU64,
}

impl Recovery for FakeRecovery {
    async fn start_runtime(&self) -> bool {
        self.starts
    }

    async fn catch_up(&self) -> bool {
        self.caught_up.fetch_add(1, Ordering::SeqCst);
        self.handled.fetch_add(self.brings, Ordering::SeqCst);
        self.catches_up
    }

    fn handled(&self) -> u64 {
        self.handled.load(Ordering::SeqCst)
    }

    async fn handled_after(&self, before: u64, _timeout: Duration) -> bool {
        self.handled() > before
    }
}

fn try_once(store: &WakeStore, recovery: &FakeRecovery, now: u64) -> Result<bool, Failed> {
    block_on(attempt::run(store, recovery, || now))
}

#[test]
fn a_try_catches_up_clears_the_wake_and_waits_for_its_notification() {
    let (store, _) = store();
    store.record();
    let recovery = FakeRecovery {
        starts: true,
        catches_up: true,
        brings: 1,
        ..FakeRecovery::default()
    };
    assert_eq!(try_once(&store, &recovery, NOW), Ok(true));
    assert!(!store.pending());
    assert_eq!(store.attempts(), 0);
    assert_eq!(store.retry_delay(NOW), 0);
}

#[test]
fn a_quiet_catch_up_is_no_failure() {
    let (store, _) = store();
    store.record();
    let recovery = FakeRecovery {
        starts: true,
        catches_up: true,
        ..FakeRecovery::default()
    };
    assert_eq!(try_once(&store, &recovery, NOW), Ok(false));
    assert!(!store.pending());
}

#[test]
fn a_failed_catch_up_costs_one_try_and_a_pause() {
    let (store, _) = store();
    store.record();
    let recovery = FakeRecovery {
        starts: true,
        ..FakeRecovery::default()
    };
    assert_eq!(try_once(&store, &recovery, NOW), Err(Failed));
    assert!(store.pending());
    assert_eq!(store.attempts(), 1);
    assert_eq!(store.retry_delay(NOW), BACKOFF_MS);
    // During the pause nothing is tried.
    assert_eq!(try_once(&store, &recovery, NOW + 1), Ok(false));
    assert_eq!(recovery.caught_up.load(Ordering::SeqCst), 1);
}

#[test]
fn a_runtime_that_does_not_start_costs_a_try_too() {
    let (store, _) = store();
    store.record();
    let recovery = FakeRecovery::default();
    let mut now = NOW;
    for tried in 1..=MAX_ATTEMPTS {
        assert_eq!(try_once(&store, &recovery, now), Err(Failed));
        assert_eq!(store.attempts(), tried);
        now += MAX_BACKOFF_MS;
    }
    assert_eq!(try_once(&store, &recovery, now), Ok(false), "used up");
    assert_eq!(recovery.caught_up.load(Ordering::SeqCst), 0);
    assert!(store.pending());
}

#[test]
fn a_try_with_nothing_owed_starts_nothing() {
    let (store, _) = store();
    let recovery = FakeRecovery {
        starts: true,
        catches_up: true,
        ..FakeRecovery::default()
    };
    assert_eq!(try_once(&store, &recovery, NOW), Ok(false));
    assert_eq!(recovery.caught_up.load(Ordering::SeqCst), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_process_try_starts_the_real_runtime_and_counts_notifications() {
    use marmot_account::AccountHome;

    use crate::runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    };
    let _turn = crate::accounts::testing::TURN.lock().await;
    let app_data = tempfile::tempdir().unwrap();
    let secrets = MemorySecretStore::default();
    AccountHome::open_with_secret_store(app_data.path().join("Marmot"), Arc::new(secrets.clone()))
        .create_account("alice")
        .unwrap();
    // Its one relay is a closed port of this machine.
    let runtime = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(vec!["ws://127.0.0.1:9".to_owned()], secrets),
    ));
    let (count, handled) = tokio::sync::watch::channel(0);
    let recovery = attempt::ProcessRecovery {
        runtime: runtime.clone(),
        handled,
    };
    assert!(recovery.start_runtime().await);
    // It answers, whatever the closed relay makes of it.
    let _ = tokio::time::timeout(Duration::from_secs(60), recovery.catch_up())
        .await
        .expect("the catch-up ends");
    let before = recovery.handled();
    assert!(
        !recovery
            .handled_after(before, Duration::from_millis(50))
            .await
    );
    count.send_replace(before + 1);
    assert!(recovery.handled_after(before, Duration::from_secs(5)).await);
    runtime.shut_down().await;
}

#[test]
fn the_codes_kotlin_reads() {
    let codes = [
        Dispatch::Owner,
        Dispatch::Service,
        Dispatch::Scheduled,
        Dispatch::PersistenceFailed,
        Dispatch::ScheduleFailed,
        Dispatch::Exhausted,
    ]
    .map(Dispatch::code);
    assert_eq!(codes, [0, 1, 2, 3, 4, 5]);
    assert_eq!(
        [WorkResult::Success, WorkResult::Retry].map(WorkResult::code),
        [0, 1]
    );
}
