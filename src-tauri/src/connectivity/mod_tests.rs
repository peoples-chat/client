// SPDX-License-Identifier: AGPL-3.0-only
// Cases from whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (scheduleConnectivityCatchUp) and
// Core/RuntimeLifecycle.swift (the catch-up after each resume).
use std::sync::{
    Mutex,
    atomic::{AtomicU64, Ordering},
};

use super::*;
use crate::runtime::RuntimeErrorCode;

/// Asked of the coordinator during a catch-up.
type Ask = Box<dyn Fn() + Send + Sync>;

#[derive(Default)]
struct Fake {
    wakes: AtomicU64,
    catch_ups: AtomicU64,
    /// Asked during the catch-up with this number.
    during: Mutex<Option<(u64, Ask)>>,
}

impl Recover for Fake {
    async fn wake_outbound(&self) -> bool {
        self.wakes.fetch_add(1, Ordering::SeqCst);
        true
    }
    async fn receiver_ready(&self) -> bool {
        true
    }
    async fn catch_up(&self) -> bool {
        let number = self.catch_ups.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some((at, ask)) = &*self.during.lock().unwrap()
            && *at == number
        {
            ask();
        }
        true
    }
}

fn round(recovery: &Recovery, fake: &Fake) {
    tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime")
        .block_on(recovery.round(fake, |_| async {}));
}

fn counts(fake: &Fake) -> (u64, u64) {
    (
        fake.wakes.load(Ordering::SeqCst),
        fake.catch_ups.load(Ordering::SeqCst),
    )
}

#[test]
fn a_return_of_the_network_wakes_the_outbound_queue_then_catches_up() {
    let (recovery, fake) = (Recovery::default(), Fake::default());
    recovery.ask(true);
    round(&recovery, &fake);
    assert_eq!(counts(&fake), (1, 1));
    assert!(!recovery.generations.runnable());
}

#[test]
fn a_start_of_the_runtime_only_catches_up() {
    let (recovery, fake) = (Recovery::default(), Fake::default());
    recovery.ask(false);
    round(&recovery, &fake);
    assert_eq!(counts(&fake), (0, 1));
}

#[test]
fn requests_before_a_recovery_runs_are_one_recovery_that_keeps_the_wake() {
    let (recovery, fake) = (Recovery::default(), Fake::default());
    recovery.ask(true);
    recovery.ask(false);
    recovery.ask(true);
    round(&recovery, &fake);
    assert_eq!(counts(&fake), (1, 1), "coalesced into one");
}

#[test]
fn a_return_during_a_recovery_starts_a_new_one_with_its_own_wake() {
    let recovery: &'static Recovery = Box::leak(Box::default());
    let fake = Fake::default();
    *fake.during.lock().unwrap() = Some((1, Box::new(move || recovery.ask(true))));
    recovery.ask(false);
    round(recovery, &fake);
    assert_eq!(counts(&fake), (1, 2));
    assert_eq!(recovery.generations.completed(), 2);
}

#[test]
fn a_given_up_recovery_runs_again_only_when_asked_again() {
    let generations = RecoveryGenerations::default();
    assert!(!generations.runnable());
    generations.request(true);
    assert!(generations.runnable());
    assert!(generations.take_wake());
    assert!(!generations.take_wake(), "taken once");
    generations.exhausted(1);
    assert!(!generations.runnable(), "given up until asked again");
    generations.request(false);
    assert!(generations.runnable());
    assert!(!generations.take_wake());
    generations.complete(2);
    assert!(!generations.runnable());
}

#[test]
fn each_start_of_the_runtime_is_seen_once() {
    let state = |phase, generation| RuntimeState {
        phase,
        generation,
        error: None,
    };
    let mut seen = None;
    assert!(!started(&state(RuntimePhase::Starting, 0), &mut seen));
    assert!(started(&state(RuntimePhase::Running, 1), &mut seen));
    assert!(!started(&state(RuntimePhase::Running, 1), &mut seen));
    assert!(!started(&state(RuntimePhase::Suspending, 1), &mut seen));
    assert!(!started(&state(RuntimePhase::Suspended, 1), &mut seen));
    let failed = RuntimeState {
        phase: RuntimePhase::Failed,
        generation: 1,
        error: Some(RuntimeErrorCode::RuntimeUnavailable.into()),
    };
    assert!(!started(&failed, &mut seen));
    // Resumed after the background.
    assert!(started(&state(RuntimePhase::Running, 2), &mut seen));
}
