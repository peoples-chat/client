// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (ForegroundRuntimeMutationLease,
// beginForegroundMaintenanceCancellation)
//! Keeps the runtime open while a change the user asked for is under way, and hands it to maintenance without keeping it
//! open.

use std::{future::Future, ops::Deref};

use tokio::sync::watch;

use super::{RuntimePhase, RuntimeState};

/// The runtime, for one piece of work. Suspension waits a short time for leases to be dropped, then closes anyway: the
/// call then fails with `storageClosed`.
#[must_use]
pub struct RuntimeLease<R> {
    runtime: R,
    release: Option<Box<dyn FnOnce() + Send + Sync>>,
}

impl<R> RuntimeLease<R> {
    pub(super) fn new(runtime: R, release: impl FnOnce() + Send + Sync + 'static) -> Self {
        Self {
            runtime,
            release: Some(Box::new(release)),
        }
    }
}

impl<R> Deref for RuntimeLease<R> {
    type Target = R;

    fn deref(&self) -> &R {
        &self.runtime
    }
}

impl<R> Drop for RuntimeLease<R> {
    fn drop(&mut self) {
        if let Some(release) = self.release.take() {
            release();
        }
    }
}

/// The runtime, for background maintenance the user did not ask for, as White Noise's foreground maintenance. It holds
/// no lease: suspension does not wait for it, and it stops as soon as the runtime leaves `running`.
#[derive(Clone)]
pub struct Maintenance<R> {
    runtime: R,
    generation: u32,
    state: watch::Receiver<RuntimeState>,
}

impl<R> Maintenance<R> {
    pub(super) fn new(runtime: R, state: watch::Receiver<RuntimeState>) -> Self {
        let generation = state.borrow().generation;
        Self {
            runtime,
            generation,
            state,
        }
    }

    fn is_current(&self, state: &RuntimeState) -> bool {
        state.phase == RuntimePhase::Running && state.generation == self.generation
    }

    /// Ends once the runtime this was handed out for is no longer running: suspension, shutdown or erasure began.
    pub async fn stopped(&self) {
        let mut state = self.state.clone();
        // A closed channel means the owner is gone, and with it the runtime.
        let _ = state.wait_for(|state| !self.is_current(state)).await;
    }

    /// Runs `work` until it ends or the runtime stops running, whichever comes first; `None` when the runtime stopped.
    pub async fn run<T>(&self, work: impl Future<Output = T>) -> Option<T> {
        tokio::select! {
            biased;
            () = self.stopped() => None,
            done = work => Some(done),
        }
    }
}

impl<R> Deref for Maintenance<R> {
    type Target = R;

    fn deref(&self) -> &R {
        &self.runtime
    }
}
