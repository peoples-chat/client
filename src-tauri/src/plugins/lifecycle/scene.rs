// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (SceneRuntimeAction, handleScenePhase) and
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (startForegroundActivation, startRuntimeSuspension)
//! What the runtime does as the app comes and goes.

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use tokio::{runtime::Handle, sync::watch};

use super::background_task::{BackgroundTask, BackgroundTasks};
use crate::runtime::{RuntimeHost, RuntimeOwner, RuntimePhase, RuntimeState};

const TASK_NAME: &str = "Suspend Marmot runtime";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum ScenePhase {
    Active,
    /// On the screen but not in use: Face ID, the app switcher, Control Center.
    Inactive,
    Background,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SceneRuntimeAction {
    Activate,
    RemainInactive,
    Suspend,
}

impl SceneRuntimeAction {
    pub(super) fn resolve(phase: ScenePhase) -> Self {
        match phase {
            ScenePhase::Active => Self::Activate,
            ScenePhase::Inactive => Self::RemainInactive,
            ScenePhase::Background => Self::Suspend,
        }
    }
}

struct Inner<H: RuntimeHost, B: BackgroundTasks> {
    owner: RuntimeOwner<H>,
    system: Arc<B>,
    executor: Handle,
    /// From the background until the app is active again.
    in_background: AtomicBool,
}

/// Clones share one.
pub(super) struct Lifecycle<H: RuntimeHost, B: BackgroundTasks> {
    inner: Arc<Inner<H, B>>,
}

impl<H: RuntimeHost, B: BackgroundTasks> Clone for Lifecycle<H, B> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

impl<H: RuntimeHost, B: BackgroundTasks> Lifecycle<H, B> {
    pub(super) fn new(owner: RuntimeOwner<H>, system: B, executor: Handle) -> Self {
        let states = owner.subscribe();
        let lifecycle = Self {
            inner: Arc::new(Inner {
                owner,
                system: Arc::new(system),
                executor,
                in_background: AtomicBool::new(false),
            }),
        };
        lifecycle
            .inner
            .executor
            .spawn(lifecycle.clone().keep_closed(states));
        lifecycle
    }

    /// Call it on the main thread, in the order the phases come.
    pub(super) fn handle(&self, phase: ScenePhase) {
        match SceneRuntimeAction::resolve(phase) {
            SceneRuntimeAction::Activate => {
                self.inner.in_background.store(false, Ordering::SeqCst);
                // A failure is in the state.
                self.inner.executor.spawn(self.inner.owner.resume());
            }
            SceneRuntimeAction::RemainInactive => {}
            SceneRuntimeAction::Suspend => {
                self.inner.in_background.store(true, Ordering::SeqCst);
                self.suspend();
            }
        }
    }

    /// iOS kills an app it suspends while it holds a file lock in the App Group container (`0xdead10cc`). The background
    /// task keeps the app running until the databases are closed.
    fn suspend(&self) {
        let task = BackgroundTask::begin(self.inner.system.clone(), TASK_NAME);
        let suspension = self.inner.owner.suspend();
        let lifecycle = self.clone();
        self.inner.executor.spawn(async move {
            suspension.await;
            let system = lifecycle.inner.system.clone();
            system.on_main(Box::new(move || {
                // The page can have asked for the runtime meanwhile. When that came before the close, the runtime
                // stayed `Running`, and `keep_closed` saw nothing. The next task begins before this one ends.
                if lifecycle.in_background() && lifecycle.inner.owner.is_wanted() {
                    lifecycle.suspend();
                }
                task.end_if_needed();
            }));
        });
    }

    /// The page still runs for a moment in the background, and a command of it can bring the runtime back
    /// (`lease_for_user`). Closes what is opened after the suspension; `suspend` looks for what was asked before.
    async fn keep_closed(self, mut states: watch::Receiver<RuntimeState>) {
        while states.changed().await.is_ok() {
            let phase = states.borrow_and_update().phase;
            let open = matches!(phase, RuntimePhase::Starting | RuntimePhase::Running);
            if open && self.in_background() {
                let lifecycle = self.clone();
                self.inner.system.on_main(Box::new(move || {
                    // The app can be active by now; that is decided on this thread.
                    if lifecycle.in_background() {
                        lifecycle.suspend();
                    }
                }));
            }
        }
    }

    fn in_background(&self) -> bool {
        self.inner.in_background.load(Ordering::SeqCst)
    }
}
