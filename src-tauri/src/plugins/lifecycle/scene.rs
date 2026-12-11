// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/whitenoise_iosApp.swift (SceneRuntimeAction, handleScenePhase) and
// whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (startForegroundActivation, startRuntimeSuspension). White
// Noise has no calls and no radio: keeping the runtime for a call (`KeepForCall`, #1065) or for the radio
// (`KeepForRadio`, #1069) is this app's own.
//! What the runtime does as the app comes and goes.

use std::sync::{
    Arc, Mutex, MutexGuard, PoisonError, Weak,
    atomic::{AtomicBool, Ordering},
};

use tokio::{runtime::Handle, sync::watch};

use super::background_task::{BackgroundTask, BackgroundTasks};
use crate::runtime::{RuntimeHost, RuntimeOwner, RuntimePhase, RuntimeState};

const TASK_NAME: &str = "Suspend Marmot runtime";
const CALL_TASK_NAME: &str = "Keep Marmot runtime for a call";
const RADIO_TASK_NAME: &str = "Keep Marmot runtime for the radio";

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
    /// In the background while the system holds a call (it rings in CallKit or goes on): the call's signals and media
    /// need the runtime, and the call's audio session keeps the app running. It is suspended when the call ends.
    KeepForCall,
    /// In the background while the radio carries the messages (`radio::background`: a radio is paired, its Bluetooth
    /// link is up and no relay is reachable): the radio path needs the runtime. It is suspended when that ends, or when
    /// the time iOS gives for it is over; then it stays suspended until the app is active.
    KeepForRadio,
}

impl SceneRuntimeAction {
    /// `call_held`: the system holds a call (`calls::system::Taken`). `radio_holds`: the radio carries the messages. A
    /// call comes first: its audio session keeps the app running for as long as it lasts, the radio's time is limited.
    pub(super) fn resolve(phase: ScenePhase, call_held: bool, radio_holds: bool) -> Self {
        match phase {
            ScenePhase::Active => Self::Activate,
            ScenePhase::Inactive => Self::RemainInactive,
            ScenePhase::Background if call_held => Self::KeepForCall,
            ScenePhase::Background if radio_holds => Self::KeepForRadio,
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
    /// Whether the system holds a call.
    calls: watch::Receiver<bool>,
    /// Held from the moment the runtime is kept for a call in the background until it is suspended or the app is active:
    /// time for a call that still rings, before CallKit's audio session keeps the app running.
    call_task: Mutex<Option<BackgroundTask<B>>>,
    /// Whether the radio carries the messages (`radio::background::holds`).
    radio: watch::Receiver<bool>,
    /// Held from the moment the runtime is kept for the radio in the background until it is suspended or the app is
    /// active. iOS runs a `bluetooth-central` app only for a moment at each event of the radio, and kills one it
    /// suspends with the App Group's files locked (`0xdead10cc`): the task keeps the app running while the runtime is
    /// open, and when its time is over the runtime is suspended before it ends.
    radio_task: Mutex<Option<BackgroundTask<B>>>,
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
    pub(super) fn new(
        owner: RuntimeOwner<H>,
        system: B,
        calls: watch::Receiver<bool>,
        radio: watch::Receiver<bool>,
        executor: Handle,
    ) -> Self {
        let states = owner.subscribe();
        let lifecycle = Self {
            inner: Arc::new(Inner {
                owner,
                system: Arc::new(system),
                executor,
                in_background: AtomicBool::new(false),
                calls: calls.clone(),
                call_task: Mutex::new(None),
                radio: radio.clone(),
                radio_task: Mutex::new(None),
            }),
        };
        lifecycle
            .inner
            .executor
            .spawn(lifecycle.clone().keep_closed(states));
        lifecycle
            .inner
            .executor
            .spawn(lifecycle.clone().follow_calls(calls));
        lifecycle
            .inner
            .executor
            .spawn(lifecycle.clone().follow_radio(radio));
        lifecycle
    }

    /// Call it on the main thread, in the order the phases come.
    pub(super) fn handle(&self, phase: ScenePhase) {
        match SceneRuntimeAction::resolve(phase, self.call_held(), self.radio_holds()) {
            SceneRuntimeAction::Activate => {
                self.inner.in_background.store(false, Ordering::SeqCst);
                self.release_call();
                self.release_radio();
                // A failure is in the state.
                self.inner.executor.spawn(self.inner.owner.resume());
            }
            SceneRuntimeAction::RemainInactive => {}
            SceneRuntimeAction::Suspend => {
                self.inner.in_background.store(true, Ordering::SeqCst);
                log::info!("lifecycle: in the background; the runtime is suspended");
                self.suspend();
            }
            SceneRuntimeAction::KeepForCall => {
                self.inner.in_background.store(true, Ordering::SeqCst);
                log::info!("lifecycle: in the background with a call; the runtime stays open");
                self.keep_for_call();
                // The radio's time runs from the moment the app left, as it would without the call.
                if self.radio_holds() {
                    self.keep_for_radio();
                }
            }
            SceneRuntimeAction::KeepForRadio => {
                self.inner.in_background.store(true, Ordering::SeqCst);
                log::info!("lifecycle: in the background with the radio; the runtime stays open");
                self.keep_for_radio();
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
                if lifecycle.in_background()
                    && lifecycle.inner.owner.is_wanted()
                    && !lifecycle.kept_open()
                {
                    lifecycle.suspend();
                }
                task.end_if_needed();
            }));
        });
    }

    /// On the main thread, when what kept the runtime open in the background lets go. A suspension asked for meanwhile
    /// (`keep_closed`, from a state it saw late, can come first on the main thread) closes the runtime already, and holds
    /// its own task: a second one would only close it again (#496).
    fn suspend_unless_asked(&self) {
        if self.inner.owner.is_wanted() {
            self.suspend();
        }
    }

    fn keep_for_call(&self) {
        let mut task = self.call_task();
        if task.is_none() {
            *task = Some(BackgroundTask::begin(
                self.inner.system.clone(),
                CALL_TASK_NAME,
            ));
        }
    }

    fn release_call(&self) {
        let task = self.call_task().take();
        if let Some(task) = task {
            task.end_if_needed();
        }
    }

    /// The call ended in the background: the runtime is suspended as it would have been when the app left, unless it is
    /// still kept for the radio in iOS's time for it. The suspension's own task begins before the call's ends, so the
    /// app keeps running until the root is free.
    async fn follow_calls(self, mut calls: watch::Receiver<bool>) {
        while calls.changed().await.is_ok() {
            calls.borrow_and_update();
            let lifecycle = self.clone();
            self.inner.system.on_main(Box::new(move || {
                // Decided on the main thread, from the latest word: the app can be active by now, or another call held.
                if lifecycle.in_background() && !lifecycle.call_held() {
                    if lifecycle.kept_for_radio() {
                        log::info!(
                            "lifecycle: the call ended in the background; the runtime stays open for the radio"
                        );
                    } else {
                        log::info!(
                            "lifecycle: the call ended in the background; the runtime is suspended"
                        );
                        lifecycle.suspend_unless_asked();
                    }
                    lifecycle.release_call();
                }
            }));
        }
    }

    /// Begins the radio's background task. When iOS gives no time, the runtime is suspended at once.
    fn keep_for_radio(&self) {
        if self.kept_for_radio() {
            return;
        }
        let weak = Arc::downgrade(&self.inner);
        // Not under the lock: iOS can say at once that the time is over.
        let task =
            BackgroundTask::begin_then(self.inner.system.clone(), RADIO_TASK_NAME, move || {
                if let Some(lifecycle) = Self::upgrade(&weak) {
                    lifecycle.radio_time_is_over();
                }
            });
        if task.is_active() {
            self.radio_task().replace(task);
        } else {
            self.radio_time_is_over();
        }
    }

    /// On the main thread. The suspension's task begins before the radio's ends. A call the system holds keeps the
    /// runtime open on its own.
    fn radio_time_is_over(&self) {
        if self.in_background() && !self.call_held() {
            log::info!("lifecycle: the time for the radio is over; the runtime is suspended");
            self.suspend_unless_asked();
        }
        self.release_radio();
    }

    fn release_radio(&self) {
        let task = self.radio_task().take();
        if let Some(task) = task {
            task.end_if_needed();
        }
    }

    /// The radio stopped carrying the messages in the background (a relay is reachable again, the radio's link dropped,
    /// the radio was forgotten): the runtime is suspended as it would have been when the app left, unless the system
    /// holds a call. A radio that starts carrying them while the runtime is suspended opens nothing, and what the page
    /// opens then is closed again: the runtime opens again when the app is active.
    async fn follow_radio(self, mut radio: watch::Receiver<bool>) {
        while radio.changed().await.is_ok() {
            radio.borrow_and_update();
            let lifecycle = self.clone();
            self.inner.system.on_main(Box::new(move || {
                // Decided on the main thread, from the latest word: the app can be active by now.
                if lifecycle.in_background()
                    && !lifecycle.radio_holds()
                    && lifecycle.kept_for_radio()
                {
                    if !lifecycle.call_held() {
                        log::info!(
                            "lifecycle: the radio no longer carries the messages; the runtime is suspended"
                        );
                        lifecycle.suspend_unless_asked();
                    }
                    lifecycle.release_radio();
                }
            }));
        }
    }

    /// The page still runs for a moment in the background, and a command of it can bring the runtime back
    /// (`lease_for_user`). Closes what is opened after the suspension; `suspend` looks for what was asked before. While
    /// the system holds a call, or the runtime is kept for the radio, what opens stays open.
    ///
    /// Only a runtime that is wanted again is closed: a state this task sees late, from before a suspension that is under
    /// way (the start's `Running` on a busy device), is closed by that suspension, and begins no second task (#489).
    async fn keep_closed(self, mut states: watch::Receiver<RuntimeState>) {
        while states.changed().await.is_ok() {
            let phase = states.borrow_and_update().phase;
            let open = matches!(phase, RuntimePhase::Starting | RuntimePhase::Running);
            if open && self.reopened_in_background() {
                let lifecycle = self.clone();
                self.inner.system.on_main(Box::new(move || {
                    // The app can be active by now; that is decided on this thread.
                    if lifecycle.reopened_in_background() {
                        lifecycle.suspend();
                    }
                }));
            }
        }
    }

    /// In the background, nothing keeps the runtime open, and it was asked for again since the last suspension.
    fn reopened_in_background(&self) -> bool {
        self.in_background() && !self.kept_open() && self.inner.owner.is_wanted()
    }

    fn in_background(&self) -> bool {
        self.inner.in_background.load(Ordering::SeqCst)
    }

    /// In the background, the runtime stays open: for a call the system holds, or for the radio in iOS's time for it.
    fn kept_open(&self) -> bool {
        self.call_held() || self.kept_for_radio()
    }

    fn call_held(&self) -> bool {
        *self.inner.calls.borrow()
    }

    fn call_task(&self) -> MutexGuard<'_, Option<BackgroundTask<B>>> {
        self.inner
            .call_task
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// The radio carries the messages.
    fn radio_holds(&self) -> bool {
        *self.inner.radio.borrow()
    }

    /// The runtime is kept open for the radio in this background, with iOS's time for it.
    fn kept_for_radio(&self) -> bool {
        self.radio_task().is_some()
    }

    fn radio_task(&self) -> MutexGuard<'_, Option<BackgroundTask<B>>> {
        self.inner
            .radio_task
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    fn upgrade(inner: &Weak<Inner<H, B>>) -> Option<Self> {
        inner.upgrade().map(|inner| Self { inner })
    }
}
