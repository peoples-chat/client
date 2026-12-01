// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (ForegroundRuntimeMutationLease)
//! Keeps the runtime open while a change the user asked for is under way.

use std::ops::Deref;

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
