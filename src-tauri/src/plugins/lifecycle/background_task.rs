// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (BackgroundRuntimeSuspensionTask)
//! The time iOS gives the app to finish after it left the screen.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// What iOS calls when the time is over.
pub(super) type ExpirationHandler = Box<dyn Fn() + Send + Sync>;

/// UIKit's background tasks. `ios.rs` has the real ones; tests script theirs.
pub(super) trait BackgroundTasks: Send + Sync + 'static {
    /// Called on the main thread. `None` when iOS gives no time.
    fn begin(&self, name: &'static str, expired: ExpirationHandler) -> Option<usize>;
    fn end(&self, id: usize);
    /// Runs `work` on the main thread, later or at once.
    fn on_main(&self, work: Box<dyn FnOnce() + Send>);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Hold {
    Beginning,
    Held(usize),
    Ended,
}

struct Inner<B> {
    system: Arc<B>,
    hold: Mutex<Hold>,
}

impl<B> Inner<B> {
    fn hold(&self) -> MutexGuard<'_, Hold> {
        self.hold.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// One background task, ended exactly once: when the work is done or when iOS says the time is over, whichever is first.
/// A task that is not ended makes iOS kill the app.
pub(super) struct BackgroundTask<B: BackgroundTasks> {
    inner: Arc<Inner<B>>,
}

impl<B: BackgroundTasks> Clone for BackgroundTask<B> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<B: BackgroundTasks> BackgroundTask<B> {
    pub(super) fn begin(system: Arc<B>, name: &'static str) -> Self {
        Self::begin_then(system, name, || {})
    }

    /// As [`begin`](Self::begin), and when iOS says the time is over, `expired` runs on the main thread before the task
    /// ends: what it begins holds the app before this lets go.
    pub(super) fn begin_then(
        system: Arc<B>,
        name: &'static str,
        expired: impl Fn() + Send + Sync + 'static,
    ) -> Self {
        let task = Self {
            inner: Arc::new(Inner {
                system: system.clone(),
                hold: Mutex::new(Hold::Beginning),
            }),
        };
        let expiring = task.clone();
        let id = system.begin(
            name,
            Box::new(move || {
                if expiring.is_active() {
                    expired();
                }
                expiring.end_if_needed();
            }),
        );
        let late = {
            let mut hold = task.inner.hold();
            match (*hold, id) {
                (Hold::Beginning, Some(id)) => {
                    *hold = Hold::Held(id);
                    None
                }
                // It expired before its id was known.
                (_, id) => {
                    *hold = Hold::Ended;
                    id
                }
            }
        };
        if let Some(id) = late {
            system.end(id);
        }
        task
    }

    /// Begun with an id, and not ended yet.
    pub(super) fn is_active(&self) -> bool {
        matches!(*self.inner.hold(), Hold::Held(_))
    }

    pub(super) fn end_if_needed(&self) {
        let before = std::mem::replace(&mut *self.inner.hold(), Hold::Ended);
        if let Hold::Held(id) = before {
            self.inner.system.end(id);
        }
    }
}
