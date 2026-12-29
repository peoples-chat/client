// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/WhiteNoiseApplication.kt (one app state
// per process, which the service and the activity share) and state/AppState.kt (noteUsableValidatedInternetSnapshot,
// the network's returns, which the recovery in ../core/crates/domain/src/network/connectivity follows)
//! What belongs to the process rather than to Tauri: on Android the service can start the process, and the runtime in it,
//! before there is an activity, and Tauri only starts with the activity. Both then use the one runtime kept here.

use std::sync::{
    LazyLock, Mutex, OnceLock, PoisonError,
    atomic::{AtomicBool, Ordering},
};

use pc_domain::{
    network::connectivity::Connectivity,
    notify::background::network::{NetworkEvent, NetworkState, NetworkTracker},
};
use pc_marmot::runtime::AppRuntime;
use tokio::sync::watch;

static OWNER: OnceLock<AppRuntime> = OnceLock::new();

/// The process's recovery of the connection, which the service can start before there is a core.
static CONNECTIVITY: LazyLock<Connectivity> = LazyLock::new(Connectivity::default);

/// The process's recovery of the connection: the core is built with it, and `follow_network` tells it.
pub(crate) fn connectivity() -> Connectivity {
    CONNECTIVITY.clone()
}

/// The process's runtime owner: the one made first, by the service or by Tauri's setup. It outlives the activity:
/// `runtime::launch::RuntimeKeeper` keeps the process, and the runtime running, when the activity goes.
pub(crate) fn owner(make: impl FnOnce() -> AppRuntime) -> AppRuntime {
    OWNER.get_or_init(make).clone()
}

/// The process's runtime owner, if one was made.
#[cfg(all(feature = "push", target_os = "android"))]
pub(crate) fn current() -> Option<AppRuntime> {
    OWNER.get().cloned()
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

/// Whether the count of the network's returns is newer than the last one seen.
fn returned(restored: u64, seen: &mut u64) -> bool {
    if restored <= *seen {
        return false;
    }
    *seen = restored;
    true
}

/// Has the process's connectivity recovery run for each return of the network, from now on, as long as the process
/// lives. Once per process.
pub(crate) fn follow_network(runtime: AppRuntime) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    let connectivity = connectivity();
    connectivity.follow(runtime);
    let mut states = networks();
    tauri::async_runtime::spawn(async move {
        let mut seen = 0;
        loop {
            let restored = states.borrow_and_update().restored;
            if returned(restored, &mut seen) {
                connectivity.network_returned();
            }
            if states.changed().await.is_err() {
                return;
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
    fn only_a_newer_return_of_the_network_asks_for_a_recovery() {
        let mut seen = 0;
        assert!(!returned(0, &mut seen), "the seed is no return");
        assert!(returned(1, &mut seen));
        assert!(!returned(1, &mut seen));
        assert!(returned(3, &mut seen));
        assert!(!returned(2, &mut seen));
    }
}
