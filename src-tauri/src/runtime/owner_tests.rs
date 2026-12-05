// SPDX-License-Identifier: AGPL-3.0-only
//! The owner's rules, over a scripted host and a paused clock.

use std::collections::VecDeque;

use tokio::{sync::Semaphore, time::Instant};

use super::*;

const BUSY: RuntimeError = RuntimeError::new(RuntimeErrorCode::RuntimeBusy);
const STORAGE_BUSY: RuntimeError = RuntimeError::new(RuntimeErrorCode::StorageBusy);
const KEYSTORE: RuntimeError = RuntimeError::new(RuntimeErrorCode::KeystoreUnavailable);
const IO: RuntimeError = RuntimeError::new(RuntimeErrorCode::Io);
const CONTENTION: RuntimeError = RuntimeError::new(RuntimeErrorCode::RuntimeOwnershipContention);
const UNAVAILABLE: RuntimeError = RuntimeError::new(RuntimeErrorCode::RuntimeUnavailable);

#[derive(Default)]
struct Script {
    opens: VecDeque<RuntimeError>,
    starts: VecDeque<RuntimeError>,
    /// What happened, in order: `open 1`, `start 1`, `close 1`. A failed open has no number.
    log: Vec<String>,
    opened: u32,
}

/// Fails as scripted, then succeeds. Holds `open`, `start` or `close` until its gate has a permit.
#[derive(Clone)]
struct FakeHost {
    script: Arc<Mutex<Script>>,
    open_gate: Arc<Semaphore>,
    start_gate: Arc<Semaphore>,
    close_gate: Arc<Semaphore>,
}

impl FakeHost {
    fn new() -> Self {
        let free = || Arc::new(Semaphore::new(1_000));
        Self {
            script: Arc::default(),
            open_gate: free(),
            start_gate: free(),
            close_gate: free(),
        }
    }

    fn failing(opens: Vec<RuntimeError>, starts: Vec<RuntimeError>) -> Self {
        let host = Self::new();
        {
            let mut script = host.script.lock().unwrap();
            script.opens = opens.into();
            script.starts = starts.into();
        }
        host
    }

    fn log(&self) -> Vec<String> {
        self.script.lock().unwrap().log.clone()
    }

    fn count(&self, entry: &str) -> usize {
        self.log()
            .iter()
            .filter(|line| line.starts_with(entry))
            .count()
    }

    fn record(&self, entry: String) {
        self.script.lock().unwrap().log.push(entry);
    }
}

async fn pass(gate: &Semaphore) {
    gate.acquire().await.expect("open gate").forget();
}

impl RuntimeHost for FakeHost {
    type Runtime = u32;

    async fn open(&self) -> Result<u32, RuntimeError> {
        pass(&self.open_gate).await;
        let mut script = self.script.lock().unwrap();
        if let Some(error) = script.opens.pop_front() {
            script.log.push("open".to_owned());
            return Err(error);
        }
        script.opened += 1;
        let id = script.opened;
        script.log.push(format!("open {id}"));
        Ok(id)
    }

    async fn start(&self, id: &u32) -> Result<(), RuntimeError> {
        self.record(format!("start {id}"));
        pass(&self.start_gate).await;
        self.script
            .lock()
            .unwrap()
            .starts
            .pop_front()
            .map_or(Ok(()), Err)
    }

    async fn close(&self, id: u32) {
        pass(&self.close_gate).await;
        self.record(format!("close {id}"));
    }
}

fn owner(host: &FakeHost) -> RuntimeOwner<FakeHost> {
    RuntimeOwner::new(host.clone())
}

/// Lets every other task run until it waits.
async fn settle() {
    for _ in 0..50 {
        tokio::task::yield_now().await;
    }
}

fn spawn_start(
    owner: &RuntimeOwner<FakeHost>,
) -> tokio::task::JoinHandle<Result<RuntimeState, RuntimeError>> {
    let owner = owner.clone();
    tokio::spawn(async move { owner.start().await })
}

fn spawn_suspend(owner: &RuntimeOwner<FakeHost>) -> tokio::task::JoinHandle<()> {
    let owner = owner.clone();
    tokio::spawn(async move { owner.suspend().await })
}

#[tokio::test(start_paused = true)]
async fn starts_once_and_hands_out_the_runtime() {
    let host = FakeHost::new();
    let owner = owner(&host);
    assert_eq!(owner.state(), RuntimeState::INITIAL);
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));

    let state = owner.start().await.expect("start");
    assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
    assert_eq!(*owner.lease().expect("lease"), 1);

    owner.start().await.expect("start again");
    owner.resume().await.expect("resume");
    assert_eq!(host.log(), ["open 1", "start 1"]);
}

#[tokio::test(start_paused = true)]
async fn a_busy_root_is_tried_again_after_each_pause() {
    let host = FakeHost::failing(vec![BUSY; 6], vec![]);
    let begun = Instant::now();
    owner(&host).start().await.expect("start");
    assert_eq!(begun.elapsed(), Duration::from_millis(6_300));
    assert_eq!(host.count("open"), 7);
}

#[tokio::test(start_paused = true)]
async fn the_pauses_double_from_100_ms_to_3200_ms() {
    let delays = RetryPolicy::default().delays;
    assert_eq!(delays.first(), Some(&Duration::from_millis(100)));
    assert_eq!(delays.last(), Some(&Duration::from_millis(3_200)));
    assert!(delays.windows(2).all(|pair| pair[1] == pair[0] * 2));
}

#[tokio::test(start_paused = true)]
async fn a_root_busy_for_the_whole_window_is_contention() {
    let host = FakeHost::failing(vec![BUSY; 7], vec![]);
    let owner = owner(&host);
    assert_eq!(owner.start().await, Err(CONTENTION));
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    assert_eq!(owner.state().error, Some(CONTENTION));
    assert_eq!(host.count("open"), 7);
}

#[tokio::test(start_paused = true)]
async fn another_transient_error_keeps_its_name_when_the_window_ends() {
    let host = FakeHost::failing(vec![STORAGE_BUSY; 7], vec![]);
    assert_eq!(owner(&host).start().await, Err(STORAGE_BUSY));
}

#[tokio::test(start_paused = true)]
async fn a_keystore_that_opens_after_unlock_is_waited_for() {
    let host = FakeHost::failing(vec![KEYSTORE], vec![]);
    let begun = Instant::now();
    let state = owner(&host).start().await.expect("start");
    assert_eq!(begun.elapsed(), Duration::from_millis(100));
    assert_eq!((state.phase, state.error), (RuntimePhase::Running, None));
    assert_eq!(host.log(), ["open", "open 1", "start 1"]);
}

#[tokio::test(start_paused = true)]
async fn a_keystore_error_on_start_closes_the_runtime_and_opens_a_new_one() {
    let host = FakeHost::failing(vec![], vec![KEYSTORE]);
    let begun = Instant::now();
    let state = owner(&host).start().await.expect("start");
    assert_eq!(begun.elapsed(), Duration::from_millis(100));
    assert_eq!(state.phase, RuntimePhase::Running);
    assert_eq!(
        host.log(),
        ["open 1", "start 1", "close 1", "open 2", "start 2"]
    );
}

#[tokio::test(start_paused = true)]
async fn a_keystore_unavailable_for_the_whole_window_keeps_its_name() {
    let host = FakeHost::failing(vec![KEYSTORE; 7], vec![]);
    let owner = owner(&host);
    assert_eq!(owner.start().await, Err(KEYSTORE));
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    assert_eq!(owner.state().error, Some(KEYSTORE));
    assert_eq!(host.count("open"), 7);
}

#[tokio::test(start_paused = true)]
async fn an_error_that_lasts_is_not_tried_again() {
    let host = FakeHost::failing(vec![IO], vec![]);
    let owner = owner(&host);
    let begun = Instant::now();
    assert_eq!(owner.start().await, Err(IO));
    assert_eq!(begun.elapsed(), Duration::ZERO);
    assert_eq!(host.log(), ["open"]);
}

#[tokio::test(start_paused = true)]
async fn a_transient_start_failure_closes_the_runtime_and_opens_a_new_one() {
    let host = FakeHost::failing(vec![], vec![STORAGE_BUSY]);
    let begun = Instant::now();
    let state = owner(&host).start().await.expect("start");
    assert_eq!(begun.elapsed(), Duration::from_millis(100));
    assert_eq!(state.generation, 1);
    assert_eq!(
        host.log(),
        ["open 1", "start 1", "close 1", "open 2", "start 2"]
    );
}

#[tokio::test(start_paused = true)]
async fn start_failures_are_bounded_too() {
    let host = FakeHost::failing(vec![], vec![BUSY; 7]);
    assert_eq!(owner(&host).start().await, Err(BUSY));
    assert_eq!((host.count("start"), host.count("close")), (7, 7));
}

#[tokio::test(start_paused = true)]
async fn a_failed_start_leaves_nothing_open_and_a_retry_builds_a_fresh_runtime() {
    let host = FakeHost::failing(vec![], vec![IO]);
    let owner = owner(&host);
    assert_eq!(owner.start().await, Err(IO));
    assert_eq!(host.log(), ["open 1", "start 1", "close 1"]);
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));

    let state = owner.start().await.expect("retry");
    assert_eq!((state.phase, state.error), (RuntimePhase::Running, None));
    assert_eq!(*owner.lease().expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_failure_waits_for_the_user_through_background_and_foreground() {
    let host = FakeHost::failing(vec![IO], vec![]);
    let owner = owner(&host);
    assert_eq!(owner.start().await, Err(IO));
    owner.suspend().await;
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    assert_eq!(owner.resume().await, Err(IO));
    assert_eq!(host.count("open"), 1);
    owner.start().await.expect("the user retries");
}

#[tokio::test(start_paused = true)]
async fn callers_that_come_during_a_start_share_its_outcome() {
    let host = FakeHost::failing(vec![IO], vec![]);
    let host = FakeHost {
        open_gate: Arc::new(Semaphore::new(0)),
        ..host
    };
    let owner = owner(&host);
    let (first, second) = (spawn_start(&owner), spawn_start(&owner));
    settle().await;
    host.open_gate.add_permits(10);
    assert_eq!(first.await.expect("join"), Err(IO));
    assert_eq!(second.await.expect("join"), Err(IO));
    assert_eq!(host.count("open"), 1);
}

#[tokio::test(start_paused = true)]
async fn suspending_closes_and_resuming_starts_a_new_generation() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    owner.suspend().await;
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));
    owner.suspend().await;
    assert_eq!(host.count("close"), 1);

    let state = owner.resume().await.expect("resume");
    assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 2));
    assert_eq!(*owner.lease().expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn suspending_waits_for_a_lease_and_admits_no_new_one() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let lease = owner.lease().expect("lease");
    let suspending = spawn_suspend(&owner);
    settle().await;
    assert_eq!(owner.state().phase, RuntimePhase::Suspending);
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));
    assert_eq!(host.count("close"), 0);

    let begun = Instant::now();
    drop(lease);
    suspending.await.expect("join");
    assert_eq!(begun.elapsed(), Duration::ZERO);
    assert_eq!(host.count("close"), 1);
}

#[tokio::test(start_paused = true)]
async fn a_lease_that_is_never_dropped_delays_suspension_by_two_seconds_only() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let lease = owner.lease().expect("lease");
    let begun = Instant::now();
    owner.suspend().await;
    assert_eq!(begun.elapsed(), Duration::from_secs(2));
    assert_eq!(host.count("close"), 1);

    // Its late end does not disturb the next runtime.
    owner.resume().await.expect("resume");
    drop(lease);
    assert_eq!(*owner.lease().expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn coming_back_before_the_close_keeps_the_runtime() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let _lease = owner.lease().expect("lease");
    let suspending = spawn_suspend(&owner);
    settle().await;
    let state = owner.resume().await.expect("resume");
    suspending.await.expect("join");
    assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 1));
    assert_eq!(host.log(), ["open 1", "start 1"]);
}

#[tokio::test(start_paused = true)]
async fn coming_back_during_the_close_waits_for_it_and_opens_again() {
    let host = FakeHost {
        close_gate: Arc::new(Semaphore::new(0)),
        ..FakeHost::new()
    };
    let owner = owner(&host);
    owner.start().await.expect("start");
    let suspending = spawn_suspend(&owner);
    settle().await;
    let resuming = spawn_start(&owner);
    settle().await;
    assert_eq!(host.count("open"), 1);
    host.close_gate.add_permits(1);
    suspending.await.expect("join");
    resuming.await.expect("join").expect("resume");
    assert_eq!(
        host.log(),
        ["open 1", "start 1", "close 1", "open 2", "start 2"]
    );
}

#[tokio::test(start_paused = true)]
async fn suspending_ends_a_start_that_is_waiting_to_try_again() {
    let host = FakeHost::failing(vec![BUSY; 7], vec![]);
    let owner = owner(&host);
    let starting = spawn_start(&owner);
    settle().await;
    let begun = Instant::now();
    owner.suspend().await;
    assert_eq!(begun.elapsed(), Duration::ZERO);
    assert_eq!(starting.await.expect("join"), Err(UNAVAILABLE));
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);
    assert_eq!(owner.state().error, None);
}

#[tokio::test(start_paused = true)]
async fn a_runtime_that_starts_after_the_app_left_is_closed() {
    let host = FakeHost {
        start_gate: Arc::new(Semaphore::new(0)),
        ..FakeHost::new()
    };
    let owner = owner(&host);
    let starting = spawn_start(&owner);
    settle().await;
    let suspending = spawn_suspend(&owner);
    settle().await;
    host.start_gate.add_permits(1);
    assert_eq!(starting.await.expect("join"), Err(UNAVAILABLE));
    suspending.await.expect("join");
    assert_eq!(host.log(), ["open 1", "start 1", "close 1"]);
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);
}

#[tokio::test(start_paused = true)]
async fn leaving_and_coming_back_during_a_start_ends_with_one_open_runtime() {
    let host = FakeHost {
        open_gate: Arc::new(Semaphore::new(0)),
        ..FakeHost::new()
    };
    let owner = owner(&host);
    let first = spawn_start(&owner);
    settle().await;
    let suspending = spawn_suspend(&owner);
    settle().await;
    let second = spawn_start(&owner);
    settle().await;
    host.open_gate.add_permits(10);
    assert_eq!(first.await.expect("join"), Err(UNAVAILABLE));
    suspending.await.expect("join");
    second.await.expect("join").expect("start");
    assert_eq!(owner.state().phase, RuntimePhase::Running);
    assert_eq!(host.count("open") - host.count("close"), 1);
}

#[tokio::test(start_paused = true)]
async fn requests_count_in_the_order_they_were_made_whatever_order_they_run_in() {
    let host = FakeHost::new();
    let owner = owner(&host);
    let starting = owner.start();
    let leaving = owner.suspend();
    leaving.await;
    assert_eq!(starting.await, Err(UNAVAILABLE));
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);

    let returning = owner.resume();
    let leaving = owner.suspend();
    let back = owner.resume();
    back.await.expect("resume");
    leaving.await;
    assert_eq!(returning.await, Err(UNAVAILABLE));
    assert_eq!(owner.state().phase, RuntimePhase::Running);
    assert_eq!(host.log(), ["open 1", "start 1"]);
}

#[tokio::test(start_paused = true)]
async fn something_the_user_asks_for_brings_the_runtime_back() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    owner.suspend().await;
    assert_eq!(*owner.lease_for_user().await.expect("lease"), 2);
    assert_eq!(*owner.lease_for_user().await.expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn after_shutting_down_nothing_opens_again() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    owner.shut_down().await;
    assert_eq!(owner.state().phase, RuntimePhase::Closed);
    owner.suspend().await;
    assert_eq!(owner.state().phase, RuntimePhase::Closed);
    assert_eq!(owner.start().await, Err(UNAVAILABLE));
    assert_eq!(owner.lease_for_user().await.err(), Some(UNAVAILABLE));
    assert_eq!(host.log(), ["open 1", "start 1", "close 1"]);
}

#[tokio::test(start_paused = true)]
async fn shutting_down_a_failed_runtime_closes_it_for_good() {
    let host = FakeHost::failing(vec![IO], vec![]);
    let owner = owner(&host);
    assert_eq!(owner.start().await, Err(IO));
    owner.shut_down().await;
    assert_eq!(owner.state().phase, RuntimePhase::Closed);
}

#[tokio::test(start_paused = true)]
async fn a_start_that_panics_is_a_failure() {
    let host = FakeHost::new();
    let owner = owner(&host);
    host.open_gate.close();
    let error = RuntimeError::new(RuntimeErrorCode::Runtime);
    assert_eq!(owner.start().await, Err(error));
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    assert_eq!(owner.state().error, Some(error));
}

const PANICKED: RuntimeError = RuntimeError::new(RuntimeErrorCode::Runtime);

#[tokio::test(start_paused = true)]
async fn a_close_that_panics_in_the_background_leaves_a_failure_the_user_can_retry() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    // The close panics.
    host.close_gate.close();
    owner.suspend().await;
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    assert_eq!(owner.state().error, Some(PANICKED));
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));
    assert!(owner.maintenance().is_none());
    // Coming back shows the failure, as any failed start does, and the user's retry opens a new runtime.
    assert_eq!(owner.resume().await, Err(PANICKED));
    let state = owner.start().await.expect("the user retries");
    assert_eq!((state.phase, state.generation), (RuntimePhase::Running, 2));
    assert_eq!(*owner.lease().expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn a_close_that_panics_at_exit_still_ends_closed() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    host.close_gate.close();
    owner.shut_down().await;
    assert_eq!(owner.state().phase, RuntimePhase::Closed);
    assert_eq!(owner.state().error, None);
    assert_eq!(owner.start().await, Err(UNAVAILABLE));
}

#[tokio::test(start_paused = true)]
async fn an_erasure_whose_close_panics_wipes_nothing_and_lets_the_runtime_open_again() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    host.close_gate.close();
    assert_eq!(
        owner.erase(|| panic!("no wipe")).await.err(),
        Some(PANICKED)
    );
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    owner.start().await.expect("the user retries");
    assert_eq!(*owner.lease().expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn after_a_panic_a_runtime_still_held_is_closed_before_anything_opens_again() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    // As a transition that panicked before it took the runtime would leave it.
    let inner = owner.inner.clone();
    let panicked = tokio::spawn(async move {
        let _turn = inner.turn().await;
        panic!("in a transition");
    });
    assert!(panicked.await.is_err());
    settle().await;
    assert_eq!(host.log(), ["open 1", "start 1", "close 1"]);
    assert_eq!(owner.state().phase, RuntimePhase::Failed);
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));
    owner.start().await.expect("the user retries");
    assert_eq!(*owner.lease().expect("lease"), 2);
}

#[tokio::test(start_paused = true)]
async fn maintenance_does_not_hold_up_suspension() {
    let host = FakeHost::new();
    let owner = owner(&host);
    assert!(owner.maintenance().is_none());
    owner.start().await.expect("start");
    let maintenance = owner.maintenance().expect("maintenance");
    assert_eq!(*maintenance, 1);

    let begun = Instant::now();
    owner.suspend().await;
    assert_eq!(begun.elapsed(), Duration::ZERO);
    assert_eq!(host.count("close"), 1);
    assert!(owner.maintenance().is_none());
    // What it starts now does not run at all.
    assert_eq!(maintenance.run(async { "ran" }).await, None);
}

#[tokio::test(start_paused = true)]
async fn maintenance_stops_as_soon_as_suspension_begins_while_a_lease_holds_the_close() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let maintenance = owner.maintenance().expect("maintenance");
    let working = tokio::spawn(async move { maintenance.run(std::future::pending::<()>()).await });
    let lease = owner.lease().expect("lease");
    let suspending = spawn_suspend(&owner);
    settle().await;
    assert_eq!(owner.state().phase, RuntimePhase::Suspending);
    assert!(working.is_finished());
    assert_eq!(working.await.expect("join"), None);
    assert_eq!(host.count("close"), 0);
    drop(lease);
    suspending.await.expect("join");
    assert_eq!(host.count("close"), 1);
}

#[tokio::test(start_paused = true)]
async fn maintenance_from_before_the_background_does_not_run_on_the_next_runtime() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let old = owner.maintenance().expect("maintenance");
    assert_eq!(old.run(async { 1 }).await, Some(1));
    owner.suspend().await;
    owner.resume().await.expect("resume");
    assert_eq!(old.run(async { 1 }).await, None);
    assert_eq!(*owner.maintenance().expect("maintenance"), 2);
}

#[tokio::test(start_paused = true)]
async fn no_maintenance_while_starting_failed_or_closed() {
    let host = FakeHost {
        start_gate: Arc::new(Semaphore::new(0)),
        ..FakeHost::failing(vec![], vec![IO])
    };
    let owner = owner(&host);
    let starting = spawn_start(&owner);
    settle().await;
    assert_eq!(owner.state().phase, RuntimePhase::Starting);
    assert!(owner.maintenance().is_none());
    host.start_gate.add_permits(10);
    assert_eq!(starting.await.expect("join"), Err(IO));
    assert!(owner.maintenance().is_none());
    owner.start().await.expect("retry");
    owner.shut_down().await;
    assert!(owner.maintenance().is_none());
}

#[tokio::test(start_paused = true)]
async fn a_close_goes_on_when_its_caller_stops_waiting() {
    let host = FakeHost {
        close_gate: Arc::new(Semaphore::new(0)),
        ..FakeHost::new()
    };
    let owner = owner(&host);
    owner.start().await.expect("start");
    let suspending = spawn_suspend(&owner);
    settle().await;
    suspending.abort();
    host.close_gate.add_permits(1);
    settle().await;
    assert_eq!(host.count("close"), 1);
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);
}

#[tokio::test(start_paused = true)]
async fn subscribers_see_the_latest_state() {
    let host = FakeHost::new();
    let owner = owner(&host);
    let mut states = owner.subscribe();
    owner.start().await.expect("start");
    states.changed().await.expect("a change");
    assert_eq!(states.borrow_and_update().phase, RuntimePhase::Running);
    owner.start().await.expect("start again");
    assert!(!states.has_changed().expect("open channel"));
}

#[tokio::test(start_paused = true)]
async fn erasing_wipes_between_the_close_and_a_new_start_and_lets_nothing_in_meanwhile() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let lease = owner.lease().expect("lease");
    let (wiping, wiped) = std::sync::mpsc::channel::<()>();
    let recorder = host.clone();
    let erasing = tokio::spawn(owner.erase(move || {
        recorder.record("wipe".to_owned());
        wiped.recv().expect("let go");
        7
    }));
    settle().await;
    assert_eq!(owner.state().phase, RuntimePhase::Suspending);
    assert_eq!(owner.lease().err(), Some(UNAVAILABLE));
    // Nothing the user asks for meanwhile opens it again, and a second erasure is refused.
    assert_eq!(owner.lease_for_user().await.err(), Some(UNAVAILABLE));
    assert_eq!(owner.erase(|| ()).await.err(), Some(UNAVAILABLE));
    drop(lease);
    // A blocking task holds the paused clock still, so this yields rather than sleeps.
    while !host.log().iter().any(|line| line == "wipe") {
        settle().await;
    }
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);
    assert_eq!(owner.start().await, Err(UNAVAILABLE));
    wiping.send(()).expect("wipe ends");

    let (outcome, started) = erasing.await.expect("join").expect("erase");
    assert_eq!(outcome, 7);
    assert_eq!(started.expect("started").phase, RuntimePhase::Running);
    assert_eq!(*owner.lease().expect("lease"), 2);
    assert_eq!(
        host.log(),
        ["open 1", "start 1", "close 1", "wipe", "open 2", "start 2"]
    );
}

#[tokio::test(start_paused = true)]
async fn an_erasure_wipes_a_failed_runtime_too_and_nothing_after_the_app_closed() {
    let host = FakeHost::failing(vec![IO], Vec::new());
    let owner = owner(&host);
    assert_eq!(owner.start().await, Err(IO));
    let (wiped, started) = owner.erase(|| "wiped").await.expect("erase");
    assert_eq!(wiped, "wiped");
    assert_eq!(started.map(|state| state.phase), Ok(RuntimePhase::Running));

    owner.shut_down().await;
    assert_eq!(owner.erase(|| ()).await.err(), Some(UNAVAILABLE));
}

#[tokio::test(start_paused = true)]
async fn going_to_the_background_before_the_wipe_keeps_the_files() {
    let host = FakeHost::new();
    let owner = owner(&host);
    owner.start().await.expect("start");
    let lease = owner.lease().expect("lease");
    let erasing = tokio::spawn(owner.erase(|| panic!("no wipe")));
    settle().await;
    let suspending = spawn_suspend(&owner);
    settle().await;
    drop(lease);
    assert_eq!(erasing.await.expect("join").err(), Some(UNAVAILABLE));
    suspending.await.expect("join");
    assert_eq!(owner.state().phase, RuntimePhase::Suspended);
    owner.resume().await.expect("the app comes back");
}
