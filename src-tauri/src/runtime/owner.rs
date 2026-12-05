// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/RuntimeLifecycle.swift (policy only)
//! The one owner of the runtime. It opens and starts it, closes it for the background, opens it again, and hands out
//! leases to work that needs it.
//!
//! One transition runs at a time. Each request first records what is wanted, under a new intent number; a transition
//! whose intent is no longer the latest stops and leaves nothing open.

use std::{
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use tokio::sync::{Mutex as AsyncMutex, MutexGuard as AsyncMutexGuard, Notify, watch};

use super::{
    Maintenance, RuntimeError, RuntimeErrorCode, RuntimeLease, RuntimePhase, RuntimeState,
};

/// How long closing waits for leases. iOS kills a process suspended while it holds a lock in the app's container, so
/// this stays well inside the time iOS allows.
const LEASE_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);

/// What the owner needs from a runtime. `MarmotHost` is the real one; tests script theirs.
pub trait RuntimeHost: Send + Sync + 'static {
    type Runtime: Clone + Send + Sync + 'static;

    fn open(&self) -> impl Future<Output = Result<Self::Runtime, RuntimeError>> + Send;
    fn start(
        &self,
        runtime: &Self::Runtime,
    ) -> impl Future<Output = Result<(), RuntimeError>> + Send;
    /// Closes the runtime for good. It is closed when this returns, whatever happened on the way.
    fn close(&self, runtime: Self::Runtime) -> impl Future<Output = ()> + Send;
}

/// The pauses between attempts to open or start a runtime something else is still holding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RetryPolicy {
    delays: Vec<Duration>,
}

impl RetryPolicy {
    pub fn new(delays: Vec<Duration>) -> Self {
        Self { delays }
    }
}

impl Default for RetryPolicy {
    fn default() -> Self {
        Self::new(
            [100, 200, 400, 800, 1_600, 3_200]
                .map(Duration::from_millis)
                .to_vec(),
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Wanted {
    Running,
    Suspended,
    Closed,
    /// Closed while the storage root is erased. Nothing opens it meanwhile.
    Erasing,
}

struct Control<R> {
    runtime: Option<R>,
    wanted: Wanted,
    /// Changes whenever `wanted` does.
    intent: u64,
    leases: usize,
    /// How many starts have ended, and the last one's intent and outcome, for callers that waited for it.
    ended: u64,
    last: Option<(u64, Result<(), RuntimeError>)>,
}

impl<R> Control<R> {
    fn want(&mut self, wanted: Wanted) -> u64 {
        if self.wanted != wanted {
            self.wanted = wanted;
            self.intent += 1;
        }
        self.intent
    }
}

struct Inner<H: RuntimeHost> {
    host: H,
    retry: RetryPolicy,
    transition: AsyncMutex<()>,
    control: Mutex<Control<H::Runtime>>,
    /// The intent changed or the last lease was dropped.
    changed: Notify,
    state: watch::Sender<RuntimeState>,
}

/// Clones share one runtime.
pub struct RuntimeOwner<H: RuntimeHost> {
    inner: Arc<Inner<H>>,
}

impl<H: RuntimeHost> Clone for RuntimeOwner<H> {
    fn clone(&self) -> Self {
        Self {
            inner: self.inner.clone(),
        }
    }
}

enum Stopped {
    /// Something newer was asked for.
    Superseded,
    Failed(RuntimeError),
}

impl<H: RuntimeHost> RuntimeOwner<H> {
    pub fn new(host: H) -> Self {
        Self::with_retry_policy(host, RetryPolicy::default())
    }

    pub fn with_retry_policy(host: H, retry: RetryPolicy) -> Self {
        Self {
            inner: Arc::new(Inner {
                host,
                retry,
                transition: AsyncMutex::new(()),
                control: Mutex::new(Control {
                    runtime: None,
                    wanted: Wanted::Running,
                    intent: 0,
                    leases: 0,
                    ended: 0,
                    last: None,
                }),
                changed: Notify::new(),
                state: watch::Sender::new(RuntimeState::INITIAL),
            }),
        }
    }

    pub fn state(&self) -> RuntimeState {
        *self.inner.state.borrow()
    }

    /// Whether the last request was for a runtime that runs, whatever the state is by now.
    #[cfg(any(target_os = "ios", test))]
    pub(crate) fn is_wanted(&self) -> bool {
        self.inner.control().wanted == Wanted::Running
    }

    /// Follows the state. A slow reader skips states, never the latest.
    pub fn subscribe(&self) -> watch::Receiver<RuntimeState> {
        self.inner.state.subscribe()
    }

    /// What it opens runtimes with.
    pub fn host(&self) -> &H {
        &self.inner.host
    }

    // What these four ask for counts from the call on, not from the first poll, so requests keep the order they were
    // made in whatever threads their futures run on. The future does the work: it must be awaited or spawned.

    /// Opens and starts the runtime: at launch, and when the user retries after a failure. Does nothing when it runs.
    pub fn start(
        &self,
    ) -> impl Future<Output = Result<RuntimeState, RuntimeError>> + Send + 'static + use<H> {
        self.activation(true)
    }

    /// Opens and starts it when the app comes to the foreground. A failed start is not tried again without the user.
    pub fn resume(
        &self,
    ) -> impl Future<Output = Result<RuntimeState, RuntimeError>> + Send + 'static + use<H> {
        self.activation(false)
    }

    /// Closes it for the background. When this returns no file in the storage root is locked, unless `resume` or
    /// `start` was called meanwhile.
    pub fn suspend(&self) -> impl Future<Output = ()> + Send + 'static + use<H> {
        self.standing_down(Wanted::Suspended)
    }

    /// Closes it for good, when the app exits.
    pub fn shut_down(&self) -> impl Future<Output = ()> + Send + 'static + use<H> {
        self.standing_down(Wanted::Closed)
    }

    /// Closes the runtime, runs `wipe` on a blocking thread while no file in the storage root is open, then opens and
    /// starts it again, as White Noise's `closeForAppErasure` and `finishErasureRuntimeTransition` do. No lease is handed
    /// out and no start begins meanwhile; work that holds a lease has two seconds to end, as for the background. Fails
    /// without wiping when the app was closed or sent to the background first. A start that fails afterwards leaves the
    /// wipe done and the runtime failed, for the user to retry.
    pub fn erase<T, W>(
        &self,
        wipe: W,
    ) -> impl Future<Output = Result<(T, Result<RuntimeState, RuntimeError>), RuntimeError>>
    + Send
    + 'static
    + use<H, T, W>
    where
        T: Send + 'static,
        W: FnOnce() -> T + Send + 'static,
    {
        let intent = self.inner.want_erasure();
        let owner = self.clone();
        async move {
            let intent = intent?;
            let wiped = owner
                .detached(move |inner| async move { inner.erase(intent, wipe).await })
                .await?;
            let started = owner.start().await;
            Ok((wiped, started))
        }
    }

    fn activation(
        &self,
        retry_failed: bool,
    ) -> impl Future<Output = Result<RuntimeState, RuntimeError>> + Send + 'static + use<H> {
        let wanted = self.inner.want_running();
        let owner = self.clone();
        async move {
            let (intent, ended) = wanted?;
            owner
                .detached(
                    move |inner| async move { inner.activate(intent, ended, retry_failed).await },
                )
                .await
        }
    }

    fn standing_down(&self, wanted: Wanted) -> impl Future<Output = ()> + Send + 'static + use<H> {
        let intent = self.inner.want_down(wanted);
        let owner = self.clone();
        async move {
            let Some(intent) = intent else { return };
            let _ = owner
                .detached(move |inner| async move {
                    inner.stand_down(wanted, intent).await;
                    Ok(())
                })
                .await;
        }
    }

    /// The runtime, for one piece of work.
    pub fn lease(&self) -> Result<RuntimeLease<H::Runtime>, RuntimeError> {
        self.inner.lease()
    }

    /// The runtime for background maintenance, without a lease: `None` unless it runs. See [`Maintenance`].
    pub fn maintenance(&self) -> Option<Maintenance<H::Runtime>> {
        let control = self.inner.control();
        let state = self.inner.state.subscribe();
        let admitted =
            control.wanted == Wanted::Running && state.borrow().phase == RuntimePhase::Running;
        let runtime = control.runtime.clone().filter(|_| admitted)?;
        Some(Maintenance::new(runtime, state))
    }

    /// The same for something the user just asked for, which can come before the runtime is back from the background.
    pub async fn lease_for_user(&self) -> Result<RuntimeLease<H::Runtime>, RuntimeError> {
        if let Ok(lease) = self.lease() {
            return Ok(lease);
        }
        self.resume().await?;
        self.lease()
    }

    /// Runs a transition to its end even when the caller stops waiting: half of one would leave the root locked.
    async fn detached<T, F>(
        &self,
        transition: impl FnOnce(Arc<Inner<H>>) -> F,
    ) -> Result<T, RuntimeError>
    where
        T: Send + 'static,
        F: Future<Output = Result<T, RuntimeError>> + Send + 'static,
    {
        // A transition that panicked was set right by its `Turn` before the next one could begin.
        tokio::spawn(transition(self.inner.clone()))
            .await
            .unwrap_or_else(|_| Err(RuntimeErrorCode::Runtime.into()))
    }
}

/// The right to run a transition. When the transition panics, dropping it sets the owner right before it lets the next
/// transition in, as White Noise's `defer` does in `prepareForBackgroundSuspension`.
struct Turn<'a, H: RuntimeHost> {
    inner: &'a Arc<Inner<H>>,
    _transition: AsyncMutexGuard<'a, ()>,
}

impl<H: RuntimeHost> Drop for Turn<'_, H> {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.inner.recover_from_panic();
        }
    }
}

impl<H: RuntimeHost> Inner<H> {
    fn control(&self) -> MutexGuard<'_, Control<H::Runtime>> {
        self.control.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Waits for the turn to run a transition; says whether it had to.
    async fn turn(self: &Arc<Self>) -> (Turn<'_, H>, bool) {
        let (transition, waited) = match self.transition.try_lock() {
            Ok(guard) => (guard, false),
            Err(_) => (self.transition.lock().await, true),
        };
        let turn = Turn {
            inner: self,
            _transition: transition,
        };
        (turn, waited)
    }

    /// After a transition panicked, whatever it was doing: closes what it left open and leaves the owner failed, for the
    /// user to retry, or closed when the app exits. An erasure that panicked lets the runtime open again.
    fn recover_from_panic(self: &Arc<Self>) {
        let (runtime, wanted) = {
            let mut control = self.control();
            if control.wanted == Wanted::Erasing {
                control.want(Wanted::Running);
            }
            (control.runtime.take(), control.wanted)
        };
        self.changed.notify_waiters();
        match wanted {
            Wanted::Closed => self.set(RuntimePhase::Closed, None),
            _ => self.set(RuntimePhase::Failed, Some(RuntimeErrorCode::Runtime.into())),
        }
        if let Some(runtime) = runtime {
            // Best effort, on a task of its own: a close that panics again ends only that task.
            let inner = self.clone();
            tokio::spawn(async move { inner.host.close(runtime).await });
        }
    }

    fn is_latest(&self, intent: u64) -> bool {
        self.control().intent == intent
    }

    fn set(&self, phase: RuntimePhase, error: Option<RuntimeError>) {
        self.state.send_if_modified(|state| {
            let next = RuntimeState {
                phase,
                error,
                ..*state
            };
            let modified = *state != next;
            *state = next;
            modified
        });
    }

    /// Answers with the intent, and how many starts had ended.
    fn want_running(&self) -> Result<(u64, u64), RuntimeError> {
        let wanted = {
            let mut control = self.control();
            if matches!(control.wanted, Wanted::Closed | Wanted::Erasing) {
                return Err(RuntimeErrorCode::RuntimeUnavailable.into());
            }
            (control.want(Wanted::Running), control.ended)
        };
        self.changed.notify_waiters();
        Ok(wanted)
    }

    /// Answers with the intent; `None` when the runtime is closed for good.
    fn want_down(&self, wanted: Wanted) -> Option<u64> {
        let intent = {
            let mut control = self.control();
            if control.wanted == Wanted::Closed && wanted != Wanted::Closed {
                return None;
            }
            control.want(wanted)
        };
        self.changed.notify_waiters();
        Some(intent)
    }

    /// Answers with the intent. One erasure at a time, and none after the app closed it for good.
    fn want_erasure(&self) -> Result<u64, RuntimeError> {
        let intent = {
            let mut control = self.control();
            if matches!(control.wanted, Wanted::Closed | Wanted::Erasing) {
                return Err(RuntimeErrorCode::RuntimeUnavailable.into());
            }
            control.want(Wanted::Erasing)
        };
        self.changed.notify_waiters();
        Ok(intent)
    }

    async fn erase<T: Send + 'static>(
        self: &Arc<Self>,
        intent: u64,
        wipe: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, RuntimeError> {
        let _turn = self.turn().await;
        let unavailable = || RuntimeError::from(RuntimeErrorCode::RuntimeUnavailable);
        if !self.is_latest(intent) {
            return Err(unavailable());
        }
        if self.control().runtime.is_some() {
            self.set(RuntimePhase::Suspending, None);
            self.wait_until(LEASE_DRAIN_TIMEOUT, || {
                let control = self.control();
                control.leases == 0 || control.intent != intent
            })
            .await;
            let runtime = self.control().runtime.take();
            if let Some(runtime) = runtime {
                self.host.close(runtime).await;
            }
        }
        self.set(RuntimePhase::Suspended, None);
        // The app went to the background or exits: its turn now, and the files stay.
        if !self.is_latest(intent) {
            return Err(unavailable());
        }
        let wiped = tokio::task::spawn_blocking(wipe)
            .await
            .map_err(|_| RuntimeError::from(RuntimeErrorCode::Runtime));
        // What runs next may open it again, unless something else was asked for meanwhile.
        let mut control = self.control();
        if control.intent == intent {
            control.want(Wanted::Running);
        }
        drop(control);
        self.changed.notify_waiters();
        wiped
    }

    async fn activate(
        self: &Arc<Self>,
        intent: u64,
        ended: u64,
        retry_failed: bool,
    ) -> Result<RuntimeState, RuntimeError> {
        let (_turn, waited) = self.turn().await;
        if !self.is_latest(intent) {
            return Err(RuntimeErrorCode::RuntimeUnavailable.into());
        }
        let state = *self.state.borrow();
        if state.phase == RuntimePhase::Running {
            return Ok(state);
        }
        if waited {
            // The start this call waited for answers it too.
            let control = self.control();
            if let Some((last_intent, Err(error))) = control.last
                && control.ended > ended
                && last_intent == intent
            {
                return Err(error);
            }
        }
        if !retry_failed && let (RuntimePhase::Failed, Some(error)) = (state.phase, state.error) {
            return Err(error);
        }

        self.set(RuntimePhase::Starting, None);
        let outcome = match self.bring_up(intent).await {
            Ok(runtime) => self.adopt(runtime, intent).await,
            Err(stopped) => Err(stopped),
        };
        let outcome = outcome.map_err(|stopped| match stopped {
            Stopped::Superseded => {
                self.set(RuntimePhase::Suspended, None);
                RuntimeErrorCode::RuntimeUnavailable.into()
            }
            Stopped::Failed(error) => {
                self.set(RuntimePhase::Failed, Some(error));
                error
            }
        });
        let mut control = self.control();
        control.ended += 1;
        control.last = Some((intent, outcome));
        drop(control);
        outcome.map(|()| *self.state.borrow())
    }

    /// Publishes a started runtime, or closes it when it is no longer wanted.
    async fn adopt(&self, runtime: H::Runtime, intent: u64) -> Result<(), Stopped> {
        let unwanted = {
            let mut control = self.control();
            if control.intent == intent {
                control.runtime = Some(runtime);
                None
            } else {
                Some(runtime)
            }
        };
        if let Some(runtime) = unwanted {
            self.host.close(runtime).await;
            return Err(Stopped::Superseded);
        }
        self.state.send_modify(|state| {
            *state = RuntimeState {
                phase: RuntimePhase::Running,
                generation: state.generation.wrapping_add(1),
                error: None,
            }
        });
        Ok(())
    }

    async fn bring_up(&self, intent: u64) -> Result<H::Runtime, Stopped> {
        let mut delays = self.retry.delays.iter();
        loop {
            let runtime = self.open(intent).await?;
            let error = if self.is_latest(intent) {
                match self.host.start(&runtime).await {
                    Ok(()) => return Ok(runtime),
                    Err(error) => error,
                }
            } else {
                self.host.close(runtime).await;
                return Err(Stopped::Superseded);
            };
            // A runtime whose start failed is spent: the next attempt needs a new one.
            self.host.close(runtime).await;
            self.pause_or_stop(error, error, delays.next(), intent)
                .await?;
        }
    }

    async fn open(&self, intent: u64) -> Result<H::Runtime, Stopped> {
        let mut delays = self.retry.delays.iter();
        loop {
            if !self.is_latest(intent) {
                return Err(Stopped::Superseded);
            }
            let error = match self.host.open().await {
                Ok(runtime) => return Ok(runtime),
                Err(error) => error,
            };
            let exhausted = if error.code == RuntimeErrorCode::RuntimeBusy {
                RuntimeErrorCode::RuntimeOwnershipContention.into()
            } else {
                error
            };
            self.pause_or_stop(error, exhausted, delays.next(), intent)
                .await?;
        }
    }

    /// Waits before the next attempt, when `error` deserves one and one is left.
    async fn pause_or_stop(
        &self,
        error: RuntimeError,
        exhausted: RuntimeError,
        delay: Option<&Duration>,
        intent: u64,
    ) -> Result<(), Stopped> {
        if !self.is_latest(intent) {
            return Err(Stopped::Superseded);
        }
        match delay {
            _ if !error.is_transient() => Err(Stopped::Failed(error)),
            None => Err(Stopped::Failed(exhausted)),
            Some(delay) => {
                let superseded = self.wait_until(*delay, || !self.is_latest(intent)).await;
                if superseded {
                    Err(Stopped::Superseded)
                } else {
                    Ok(())
                }
            }
        }
    }

    /// Waits for `condition` at most `timeout`; says whether it came true.
    async fn wait_until(&self, timeout: Duration, condition: impl Fn() -> bool) -> bool {
        tokio::time::timeout(timeout, async {
            loop {
                let changed = self.changed.notified();
                tokio::pin!(changed);
                // Registered before the check, so no change falls between the two.
                changed.as_mut().enable();
                if condition() {
                    return;
                }
                changed.await;
            }
        })
        .await
        .is_ok()
    }

    async fn stand_down(self: &Arc<Self>, wanted: Wanted, intent: u64) {
        let _turn = self.turn().await;
        if !self.is_latest(intent) {
            return;
        }
        let at_rest = match wanted {
            Wanted::Closed => RuntimePhase::Closed,
            _ => RuntimePhase::Suspended,
        };
        let before = *self.state.borrow();
        if before.phase == RuntimePhase::Failed && at_rest == RuntimePhase::Suspended {
            // Nothing is open, and the failure stays on screen until the user retries.
            return;
        }
        if self.control().runtime.is_none() {
            self.set(at_rest, None);
            return;
        }

        self.set(RuntimePhase::Suspending, None);
        self.wait_until(LEASE_DRAIN_TIMEOUT, || {
            let control = self.control();
            control.leases == 0 || control.intent != intent
        })
        .await;
        let runtime = {
            let mut control = self.control();
            if control.intent == intent {
                control.runtime.take()
            } else {
                None
            }
        };
        match runtime {
            Some(runtime) => {
                self.host.close(runtime).await;
                self.set(at_rest, None);
            }
            // The app came back before anything was closed.
            None => self.set(RuntimePhase::Running, None),
        }
    }

    fn lease(self: &Arc<Self>) -> Result<RuntimeLease<H::Runtime>, RuntimeError> {
        let mut control = self.control();
        let admitted =
            control.wanted == Wanted::Running && self.state.borrow().phase == RuntimePhase::Running;
        match &control.runtime {
            Some(runtime) if admitted => {
                let runtime = runtime.clone();
                control.leases += 1;
                let inner = self.clone();
                Ok(RuntimeLease::new(runtime, move || inner.release()))
            }
            _ => Err(RuntimeErrorCode::RuntimeUnavailable.into()),
        }
    }

    fn release(&self) {
        let drained = {
            let mut control = self.control();
            control.leases -= 1;
            control.leases == 0
        };
        if drained {
            self.changed.notify_waiters();
        }
    }
}

#[cfg(test)]
#[path = "owner_tests.rs"]
mod tests;
