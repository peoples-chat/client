// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/notifications/PushTokenStore.kt (the
// push wake's marker, generations, attempts and retry time)
//! What a push leaves behind until a catch-up has fetched it: "a wake is owed", and the tries spent on it. Kept in a file,
//! so that the service, the job and a process started later all see the same budget.

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use serde::{Deserialize, Serialize};

/// Tries per episode: the service, the job and a running app share them.
pub(crate) const MAX_ATTEMPTS: u32 = 4;
/// The first pause after a failed try; it doubles.
pub(crate) const BACKOFF_MS: u64 = 30_000;
/// The longest pause, and the cool-down after the last try.
pub(crate) const MAX_BACKOFF_MS: u64 = 240_000;

/// The file in the app's data folder.
pub(crate) const FILE: &str = "push-wake.json";

/// Every store in the process shares this, as White Noise's `PushTokenStore.LOCK`: a callback, the job and the service
/// each open their own.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WakeState {
    /// The last generation handed out, kept after the marker is cleared, so that a later wake is a new one.
    pub(crate) sequence: u64,
    /// The generation owed; zero when nothing is.
    pub(crate) pending: u64,
    pub(crate) attempts: u32,
    /// When the next try may start, in milliseconds since 1970; zero for now.
    pub(crate) retry_at_ms: u64,
}

impl WakeState {
    fn record(&mut self) {
        let previous = self.pending.max(self.sequence);
        let next = if previous == u64::MAX {
            1
        } else {
            previous + 1
        };
        self.sequence = next;
        self.pending = next;
    }

    /// A finite delay; a clock that went back cannot lock the wake out for longer than the longest pause.
    fn retry_delay(&self, now_ms: u64) -> u64 {
        let delay = self.retry_at_ms.saturating_sub(now_ms);
        if (1..=MAX_BACKOFF_MS).contains(&delay) {
            delay
        } else {
            0
        }
    }

    fn exhausted(&self) -> bool {
        self.attempts >= MAX_ATTEMPTS
    }

    fn reset_budget(&mut self) {
        self.attempts = 0;
        self.retry_at_ms = 0;
    }
}

/// Where the state is kept.
pub(crate) trait Persist: Send + Sync {
    /// The state, or the empty one when there is none or it cannot be read.
    fn load(&self) -> WakeState;
    /// True once it is on disk.
    fn save(&self, state: &WakeState) -> bool;
}

/// A JSON file, written whole and then renamed into place, so a process that dies meanwhile leaves the old one.
pub(crate) struct FilePersist(PathBuf);

impl FilePersist {
    pub(crate) fn in_folder(folder: &Path) -> Self {
        Self(folder.join(FILE))
    }
}

impl Persist for FilePersist {
    fn load(&self) -> WakeState {
        fs::read(&self.0)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(&self, state: &WakeState) -> bool {
        let Ok(bytes) = serde_json::to_vec(state) else {
            return false;
        };
        let temporary = self.0.with_extension("json.tmp");
        fs::write(&temporary, bytes).is_ok() && fs::rename(&temporary, &self.0).is_ok()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reservation {
    Claimed,
    /// Nothing owed, the tries used up, or a pause still running.
    Rejected,
    PersistenceFailed,
}

pub(crate) struct WakeStore {
    persist: Box<dyn Persist>,
}

impl WakeStore {
    pub(crate) fn new(persist: impl Persist + 'static) -> Self {
        Self {
            persist: Box::new(persist),
        }
    }

    pub(crate) fn in_folder(folder: &Path) -> Self {
        Self::new(FilePersist::in_folder(folder))
    }

    fn read<T>(&self, look: impl FnOnce(&WakeState) -> T) -> T {
        let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        look(&self.persist.load())
    }

    /// Changes the state and writes it; false when it could not be written. `change` answers whether to write at all.
    fn write(&self, change: impl FnOnce(&mut WakeState) -> bool) -> bool {
        let _lock = LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        let mut state = self.persist.load();
        if !change(&mut state) {
            return true;
        }
        self.persist.save(&state)
    }

    pub(crate) fn pending(&self) -> bool {
        self.generation() != 0
    }

    /// The generation owed. A catch-up clears only the one it saw before it fetched: a wake during the fetch stays.
    pub(crate) fn generation(&self) -> u64 {
        self.read(|state| state.pending)
    }

    pub(crate) fn attempts(&self) -> u32 {
        self.read(|state| state.attempts)
    }

    pub(crate) fn retry_delay(&self, now_ms: u64) -> u64 {
        self.read(|state| state.retry_delay(now_ms))
    }

    /// Writes down a new wake.
    #[cfg(test)]
    pub(crate) fn record(&self) -> bool {
        self.write(|state| {
            state.record();
            true
        })
    }

    /// Writes down a new wake, and opens a new episode if the last one used its tries and its cool-down is over.
    pub(crate) fn record_and_admit(&self, now_ms: u64) -> bool {
        self.write(|state| {
            state.record();
            if state.exhausted() && state.retry_delay(now_ms) == 0 {
                state.reset_budget();
            }
            true
        })
    }

    /// Clears `generation` if it is still the one owed. False when a newer one is, or it could not be written.
    pub(crate) fn clear(&self, generation: u64) -> bool {
        if generation == 0 {
            return false;
        }
        let mut cleared = false;
        let written = self.write(|state| {
            if state.pending != generation {
                return false;
            }
            state.pending = 0;
            state.reset_budget();
            cleared = true;
            true
        });
        cleared && written
    }

    /// Takes one try, if a wake is owed, tries are left and no pause runs. The last try starts the cool-down.
    pub(crate) fn reserve(&self, now_ms: u64) -> Reservation {
        let mut claimed = false;
        let written = self.write(|state| {
            if state.pending == 0 || state.exhausted() || state.retry_delay(now_ms) > 0 {
                return false;
            }
            claimed = true;
            state.attempts += 1;
            if state.attempts == MAX_ATTEMPTS {
                state.retry_at_ms = now_ms + MAX_BACKOFF_MS;
            }
            true
        });
        match (claimed, written) {
            (false, _) => Reservation::Rejected,
            (true, true) => Reservation::Claimed,
            (true, false) => Reservation::PersistenceFailed,
        }
    }

    /// A try failed: the next waits 30 s, then 60, 120 and 240.
    pub(crate) fn defer(&self, now_ms: u64) -> bool {
        self.write(|state| {
            let doublings = state.attempts.saturating_sub(1).min(3);
            state.retry_at_ms = now_ms + (BACKOFF_MS << doublings);
            true
        })
    }

    /// A try worked: the episode ends, even if a newer wake still asks for a fetch.
    pub(crate) fn complete(&self) -> bool {
        self.write(|state| {
            state.reset_budget();
            true
        })
    }
}
