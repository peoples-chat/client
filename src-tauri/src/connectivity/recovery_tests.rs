// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/state/ (the network recovery tests' cases)
use std::{
    collections::VecDeque,
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use super::*;

#[derive(Default)]
struct Fake {
    ready: Mutex<VecDeque<bool>>,
    caught_up: Mutex<VecDeque<bool>>,
    wakes: AtomicU64,
    catch_ups: AtomicU64,
    /// A newer return of the network, told during the catch-up with this number.
    newer_during: Mutex<Option<(u64, u64)>>,
    requested: AtomicU64,
    completed: AtomicU64,
    exhausted: AtomicU64,
    /// Every request is a start of the runtime rather than a return of the network.
    catch_up_only: AtomicBool,
}

impl Recover for Fake {
    async fn wake_outbound(&self) -> bool {
        self.wakes.fetch_add(1, Ordering::SeqCst);
        true
    }

    async fn receiver_ready(&self) -> bool {
        self.ready.lock().unwrap().pop_front().unwrap_or(true)
    }

    async fn catch_up(&self) -> bool {
        let number = self.catch_ups.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some((at, generation)) = *self.newer_during.lock().unwrap()
            && at == number
        {
            self.requested.store(generation, Ordering::SeqCst);
        }
        self.caught_up.lock().unwrap().pop_front().unwrap_or(true)
    }
}

impl Generations for Fake {
    fn take_wake(&self) -> bool {
        !self.catch_up_only.load(Ordering::SeqCst)
    }
    fn requested(&self) -> u64 {
        self.requested.load(Ordering::SeqCst)
    }
    fn completed(&self) -> u64 {
        self.completed.load(Ordering::SeqCst)
    }
    fn complete(&self, generation: u64) {
        self.completed.fetch_max(generation, Ordering::SeqCst);
    }
    fn exhausted(&self, generation: u64) {
        self.exhausted.fetch_max(generation, Ordering::SeqCst);
    }
}

fn drained(fake: &Fake) -> Vec<Duration> {
    let waits = Mutex::new(Vec::new());
    let current = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime");
    current.block_on(drain(fake, fake, |delay| {
        waits.lock().unwrap().push(delay);
        async {}
    }));
    waits.into_inner().unwrap()
}

#[test]
fn the_pause_doubles_from_half_a_second_to_eight_seconds() {
    let delays: Vec<u64> = (1..=7)
        .map(|attempt| retry_delay(attempt).as_millis() as u64)
        .collect();
    assert_eq!(delays, [500, 1_000, 2_000, 4_000, 8_000, 8_000, 8_000]);
    assert_eq!(retry_delay(u32::MAX), Duration::from_secs(8));
}

#[test]
fn a_return_of_the_network_wakes_the_outbound_queue_once_and_catches_up() {
    let fake = Fake::default();
    fake.requested.store(1, Ordering::SeqCst);
    let waits = drained(&fake);
    assert!(waits.is_empty());
    assert_eq!(fake.completed.load(Ordering::SeqCst), 1);
    assert_eq!(fake.wakes.load(Ordering::SeqCst), 1);
    assert_eq!(fake.catch_ups.load(Ordering::SeqCst), 1);
}

#[test]
fn a_failed_catch_up_is_tried_again_without_a_second_wake() {
    let fake = Fake::default();
    fake.requested.store(1, Ordering::SeqCst);
    *fake.caught_up.lock().unwrap() = VecDeque::from([false, false, true]);
    let waits = drained(&fake);
    assert_eq!(waits, [500, 1_000].map(Duration::from_millis).to_vec());
    assert_eq!(fake.wakes.load(Ordering::SeqCst), 1);
    assert_eq!(fake.completed.load(Ordering::SeqCst), 1);
}

#[test]
fn four_failures_give_the_recovery_up_until_the_network_returns_again() {
    let fake = Fake::default();
    fake.requested.store(1, Ordering::SeqCst);
    *fake.caught_up.lock().unwrap() = VecDeque::from([false; 8]);
    let waits = drained(&fake);
    assert_eq!(waits.len(), 3, "no pause after the last attempt");
    assert_eq!(
        fake.catch_ups.load(Ordering::SeqCst),
        u64::from(MAX_ATTEMPTS)
    );
    assert_eq!(fake.completed.load(Ordering::SeqCst), 0);
    assert_eq!(fake.exhausted.load(Ordering::SeqCst), 1);
}

#[test]
fn a_runtime_that_does_not_run_is_not_asked_to_catch_up() {
    let fake = Fake::default();
    fake.requested.store(1, Ordering::SeqCst);
    *fake.ready.lock().unwrap() = VecDeque::from([false; 8]);
    drained(&fake);
    assert_eq!(fake.catch_ups.load(Ordering::SeqCst), 0);
    assert_eq!(
        fake.wakes.load(Ordering::SeqCst),
        1,
        "the wake runs beside the check"
    );
    assert_eq!(fake.exhausted.load(Ordering::SeqCst), 1);
}

#[test]
fn a_newer_return_during_a_recovery_gets_its_own_round_with_its_own_wake() {
    let fake = Fake::default();
    fake.requested.store(1, Ordering::SeqCst);
    *fake.newer_during.lock().unwrap() = Some((1, 2));
    drained(&fake);
    assert_eq!(fake.completed.load(Ordering::SeqCst), 2);
    assert_eq!(fake.catch_ups.load(Ordering::SeqCst), 2);
    assert_eq!(fake.wakes.load(Ordering::SeqCst), 2);
}

#[test]
fn a_newer_return_during_retries_starts_its_attempts_again() {
    let fake = Fake::default();
    fake.requested.store(1, Ordering::SeqCst);
    // Three failures of the first, then the network returns again; the second fails three times and then works.
    *fake.caught_up.lock().unwrap() =
        VecDeque::from([false, false, false, false, false, false, true]);
    *fake.newer_during.lock().unwrap() = Some((3, 2));
    drained(&fake);
    assert_eq!(fake.completed.load(Ordering::SeqCst), 2);
    assert_eq!(fake.exhausted.load(Ordering::SeqCst), 0);
    assert_eq!(fake.catch_ups.load(Ordering::SeqCst), 7);
}

// whitenoise-ios: NotificationCoordinator.swift (scheduleConnectivityCatchUp without connectivityRestored), as
// RuntimeLifecycle.swift calls it after a return to the foreground.
#[test]
fn a_start_of_the_runtime_catches_up_without_waking_the_outbound_queue() {
    let fake = Fake::default();
    fake.catch_up_only.store(true, Ordering::SeqCst);
    fake.requested.store(1, Ordering::SeqCst);
    *fake.caught_up.lock().unwrap() = VecDeque::from([false, true]);
    drained(&fake);
    assert_eq!(fake.completed.load(Ordering::SeqCst), 1);
    assert_eq!(fake.catch_ups.load(Ordering::SeqCst), 2);
    assert_eq!(fake.wakes.load(Ordering::SeqCst), 0);
}

#[test]
fn nothing_runs_when_nothing_is_asked_for() {
    let fake = Fake::default();
    drained(&fake);
    assert_eq!(fake.wakes.load(Ordering::SeqCst), 0);
    assert_eq!(fake.catch_ups.load(Ordering::SeqCst), 0);
}
