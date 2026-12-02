// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/WhiteNoiseApplication.kt (one app state
// per process, which the service and the activity share) and state/AppState.kt (noteUsableValidatedInternetSnapshot,
// the network recovery coordinator's wiring)
//! What belongs to the process rather than to Tauri: on Android the service can start the process, and the runtime in it,
//! before there is an activity, and Tauri only starts with the activity. Both then use the one runtime kept here.

use std::sync::{
    Arc, LazyLock, Mutex, OnceLock, PoisonError,
    atomic::{AtomicBool, AtomicU64, Ordering},
};

use tokio::sync::{Notify, watch};

use super::{
    network::{NetworkEvent, NetworkState, NetworkTracker},
    recovery::{self, Generations, Recover},
};
use crate::runtime::AppRuntime;

static OWNER: OnceLock<AppRuntime> = OnceLock::new();

/// The process's runtime owner: the one made first, by the service or by Tauri's setup.
pub(crate) fn owner(make: impl FnOnce() -> AppRuntime) -> AppRuntime {
    OWNER.get_or_init(make).clone()
}

/// Whether the user wants the background connection. A start under way stops trying when it turns false.
static WANTED: AtomicBool = AtomicBool::new(true);

pub(crate) fn set_wanted(wanted: bool) {
    WANTED.store(wanted, Ordering::SeqCst);
}

pub(crate) fn wanted() -> bool {
    WANTED.load(Ordering::SeqCst)
}

/// Who gave Android's application context to `ndk_context`, which the keystore reads it from. Tao gives it when the
/// first activity is created, and `ndk_context` ends the process when it is given twice.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum ContextOwner {
    #[default]
    Nobody,
    /// The service, in a process without an activity.
    Background,
    /// Tao, or about to be.
    Activity,
}

/// What to do with the context.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ContextStep {
    Nothing,
    Initialize,
    Release,
}

impl ContextOwner {
    /// The service needs the context. Only a process where nobody gave it does so.
    pub(crate) fn background(&mut self) -> ContextStep {
        match self {
            Self::Nobody => {
                *self = Self::Background;
                ContextStep::Initialize
            }
            Self::Background | Self::Activity => ContextStep::Nothing,
        }
    }

    /// An activity is about to be created, and tao gives the context with the first. What the service gave is taken
    /// back first; tao gives the same application context. Every later activity finds it given.
    pub(crate) fn activity(&mut self) -> ContextStep {
        let step = match self {
            Self::Background => ContextStep::Release,
            Self::Nobody | Self::Activity => ContextStep::Nothing,
        };
        *self = Self::Activity;
        step
    }
}

pub(crate) static CONTEXT: Mutex<ContextOwner> = Mutex::new(ContextOwner::Nobody);

/// The networks as Android says, for the whole process.
struct Network {
    tracker: Mutex<NetworkTracker>,
    state: watch::Sender<NetworkState>,
    /// Whether Android has told anything. Until then the web view's online flag is all there is.
    known: AtomicBool,
}

static NETWORK: LazyLock<Network> = LazyLock::new(|| Network {
    tracker: Mutex::new(NetworkTracker::default()),
    state: watch::Sender::new(NetworkState::default()),
    known: AtomicBool::new(false),
});

/// One of Android's callbacks. Callbacks come in order: the Kotlin side holds one lock for all of them.
pub(crate) fn network_event(event: NetworkEvent) {
    let seed = matches!(event, NetworkEvent::Seed { .. });
    let mut tracker = NETWORK
        .tracker
        .lock()
        .unwrap_or_else(PoisonError::into_inner);
    let changed = tracker.apply(event);
    if seed {
        NETWORK.known.store(true, Ordering::SeqCst);
    }
    if changed || seed {
        NETWORK.state.send_replace(tracker.state().clone());
    }
}

/// Follows the networks.
pub(crate) fn networks() -> watch::Receiver<NetworkState> {
    NETWORK.state.subscribe()
}

/// Whether Android tells about the networks in this process.
pub(crate) fn networks_known() -> bool {
    NETWORK.known.load(Ordering::SeqCst)
}

/// The recoveries asked for and finished, as generations of the network's returns.
#[derive(Default)]
pub(crate) struct RecoveryGenerations {
    requested: AtomicU64,
    completed: AtomicU64,
    exhausted: AtomicU64,
}

impl RecoveryGenerations {
    /// A return of the network. True when it is newer than what was asked for.
    fn request(&self, generation: u64) -> bool {
        self.requested.fetch_max(generation, Ordering::SeqCst) < generation
    }

    /// Something neither finished nor given up.
    fn runnable(&self) -> bool {
        let requested = self.requested.load(Ordering::SeqCst);
        requested > self.completed.load(Ordering::SeqCst)
            && requested > self.exhausted.load(Ordering::SeqCst)
    }
}

impl Generations for RecoveryGenerations {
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

/// Runs a recovery for each return of the network, from now on, as long as the process lives. Once per process.
pub(crate) fn follow_network(runtime: AppRuntime) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    let generations = Arc::new(RecoveryGenerations::default());
    let wake = Arc::new(Notify::new());
    let mut states = networks();
    let (requests, signal) = (generations.clone(), wake.clone());
    tauri::async_runtime::spawn(async move {
        loop {
            let restored = states.borrow_and_update().restored;
            if requests.request(restored) {
                signal.notify_one();
            }
            if states.changed().await.is_err() {
                return;
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        let recover = RuntimeRecovery(runtime);
        loop {
            wake.notified().await;
            while generations.runnable() {
                recovery::drain(&recover, generations.as_ref(), tokio::time::sleep).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_service_gives_the_context_only_where_nobody_has() {
        let mut owner = ContextOwner::default();
        assert_eq!(owner.background(), ContextStep::Initialize);
        assert_eq!(owner.background(), ContextStep::Nothing);
        let mut owner = ContextOwner::Activity;
        assert_eq!(owner.background(), ContextStep::Nothing);
    }

    #[test]
    fn the_first_activity_takes_the_context_over_from_the_service() {
        let mut owner = ContextOwner::default();
        owner.background();
        assert_eq!(owner.activity(), ContextStep::Release);
        assert_eq!(owner, ContextOwner::Activity);
        // A later activity, and the service after it, find it given.
        assert_eq!(owner.activity(), ContextStep::Nothing);
        assert_eq!(owner.background(), ContextStep::Nothing);
    }

    #[test]
    fn an_activity_without_the_service_leaves_the_context_to_tao() {
        let mut owner = ContextOwner::default();
        assert_eq!(owner.activity(), ContextStep::Nothing);
        assert_eq!(owner.background(), ContextStep::Nothing);
    }

    #[test]
    fn a_recovery_runs_for_a_newer_return_only_until_it_is_done_or_given_up() {
        let generations = RecoveryGenerations::default();
        assert!(!generations.runnable());
        assert!(!generations.request(0), "the seed is no return");
        assert!(generations.request(1));
        assert!(!generations.request(1));
        assert!(generations.runnable());
        generations.exhausted(1);
        assert!(
            !generations.runnable(),
            "given up until the network returns again"
        );
        assert!(generations.request(2));
        assert!(generations.runnable());
        generations.complete(2);
        assert!(!generations.runnable());
    }
}
