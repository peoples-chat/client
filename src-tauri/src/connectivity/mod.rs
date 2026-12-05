// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/AppState.kt (the network recovery
// coordinator's wiring), whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (scheduleConnectivityCatchUp:
// one task at a time, the outbound wake only for a return of the network), whitenoise-ios/whitenoise-ios/
// whitenoise_iosApp.swift (connectivityRestored) and Core/RuntimeLifecycle.swift (the catch-up after each resume)
//! Connectivity recovery on every system. When the network comes back MDK is told, so that what was sent offline goes
//! now, and the accounts are caught up; after each start of the runtime they are caught up too. Android tells of the
//! network's returns through plugins/background; elsewhere the web view's `online` event does, through the command
//! `connectivity_restored`. See docs/network.md.

pub(crate) mod recovery;

use std::{
    future::Future,
    sync::{
        OnceLock,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

use crate::runtime::{AppRuntime, RuntimePhase, RuntimeState};
use recovery::{Generations, Recover};

/// The recoveries asked for and finished, as generations of the requests.
#[derive(Default)]
pub(crate) struct RecoveryGenerations {
    requested: AtomicU64,
    completed: AtomicU64,
    exhausted: AtomicU64,
    /// The network came back since a recovery last woke the outbound queue.
    wake: AtomicBool,
}

impl RecoveryGenerations {
    /// A newer request. One for a return of the network also wakes the outbound queue, even when a start of the
    /// runtime asks again before it runs.
    fn request(&self, network_returned: bool) {
        if network_returned {
            self.wake.store(true, Ordering::SeqCst);
        }
        self.requested.fetch_add(1, Ordering::SeqCst);
    }

    /// Something neither finished nor given up.
    fn runnable(&self) -> bool {
        let requested = self.requested.load(Ordering::SeqCst);
        requested > self.completed.load(Ordering::SeqCst)
            && requested > self.exhausted.load(Ordering::SeqCst)
    }
}

impl Generations for RecoveryGenerations {
    fn take_wake(&self) -> bool {
        self.wake.swap(false, Ordering::SeqCst)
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

/// The one coordinator: one recovery at a time, and a newer request starts afresh.
#[derive(Default)]
pub(crate) struct Recovery {
    generations: RecoveryGenerations,
    signal: Notify,
}

impl Recovery {
    fn ask(&self, network_returned: bool) {
        self.generations.request(network_returned);
        // Kept for the worker when it is busy: it looks again once it is done.
        self.signal.notify_one();
    }

    /// Runs what was asked for until it is all done or given up.
    async fn round<F, W>(&self, recover: &impl Recover, wait: W)
    where
        W: Fn(Duration) -> F,
        F: Future<Output = ()>,
    {
        while self.generations.runnable() {
            recovery::drain(recover, &self.generations, &wait).await;
        }
    }

    async fn serve(&self, recover: impl Recover) {
        loop {
            self.signal.notified().await;
            self.round(&recover, tokio::time::sleep).await;
        }
    }
}

/// Recovers over the process's runtime.
struct RuntimeRecovery(AppRuntime);

impl Recover for RuntimeRecovery {
    async fn wake_outbound(&self) -> bool {
        let Ok(lease) = self.0.lease() else {
            return false;
        };
        lease.runtime.notify_connectivity_restored().await.is_ok()
    }

    async fn receiver_ready(&self) -> bool {
        self.0.lease().is_ok()
    }

    async fn catch_up(&self) -> bool {
        let Ok(lease) = self.0.lease() else {
            return false;
        };
        lease.runtime.catch_up_accounts().await.is_ok()
    }
}

/// The process's coordinator. On Android the background service can make it before Tauri starts.
static RECOVERY: OnceLock<Recovery> = OnceLock::new();

/// Runs recoveries over the runtime from now on, as long as the process lives. Once per process; later calls do
/// nothing.
pub(crate) fn follow(runtime: AppRuntime) {
    let mut first = false;
    let recovery = RECOVERY.get_or_init(|| {
        first = true;
        Recovery::default()
    });
    if !first {
        return;
    }
    // White Noise's Android app catches up only when the network returns; its service keeps the runtime running.
    #[cfg(not(target_os = "android"))]
    follow_starts(runtime.clone(), recovery);
    tauri::async_runtime::spawn(recovery.serve(RuntimeRecovery(runtime)));
}

/// The network came back: wake the outbound queue and catch up. Nothing before `follow`.
pub(crate) fn network_returned() {
    if let Some(recovery) = RECOVERY.get() {
        recovery.ask(true);
    }
}

/// A relay that had gone is connected again while the network stayed up (the radio path sees it in MDK's relay liveness,
/// #1042): the same recovery as for the network's return, as the system reports no change. Nothing before `follow`.
pub(crate) fn relays_returned() {
    network_returned();
}

/// How many recoveries the process's coordinator was asked for: for tests of what asks.
#[cfg(test)]
pub(crate) fn requested() -> u64 {
    RECOVERY
        .get()
        .map_or(0, |recovery| recovery.generations.requested())
}

/// Whether the state is a start of the runtime not seen yet. Each generation that reaches `running` is one.
#[cfg_attr(target_os = "android", allow(dead_code))]
fn started(state: &RuntimeState, seen: &mut Option<u32>) -> bool {
    if state.phase != RuntimePhase::Running || *seen == Some(state.generation) {
        return false;
    }
    *seen = Some(state.generation);
    true
}

/// A catch-up after each start of the runtime, as iOS does after each return to the foreground.
#[cfg_attr(target_os = "android", allow(dead_code))]
fn follow_starts(runtime: AppRuntime, recovery: &'static Recovery) {
    let mut states = runtime.subscribe();
    tauri::async_runtime::spawn(async move {
        let mut seen = None;
        loop {
            let state = *states.borrow_and_update();
            if started(&state, &mut seen) {
                recovery.ask(false);
            }
            if states.changed().await.is_err() {
                return;
            }
        }
    });
}

/// Follows the runtime. Call it in the setup, after `runtime::launch::launch`.
pub(crate) fn launch(app: &AppHandle) {
    follow(app.state::<AppRuntime>().inner().clone());
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;
