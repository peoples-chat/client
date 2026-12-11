// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-linux/app/updater.odin (the phases: off, idle, checking, downloading, ready,
// failed; one check at a time; "Restart now" applies what was downloaded) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/updates/AppUpdateRepository.kt,
// AppUpdateAdmission.kt and AppSelfUpdateModels.kt (automatic checks a day apart, "Check now" joins a check under way and
// skips the timing, a download only when the user asks for it).
//! The updater of the direct downloads: the macOS app from the `.dmg`, the Windows installer and the AppImage
//! (docs/updates.md). Only builds with the feature `updater` have one; every other build answers `off` with the reason,
//! through the same commands and events, so the page has one interface everywhere.

pub mod key;
#[cfg(all(feature = "updater", desktop))]
mod plugin;
pub mod schedule;
pub mod store;
#[cfg(test)]
mod tests;

use std::{
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{SystemTime, UNIX_EPOCH},
};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::Notify;

use self::store::{StoredUpdates, UpdatesStore};

/// Why this app does not update itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdatesOff {
    /// This build has no updater: a phone, the Mac App Store, or a build without the feature `updater`. Its store updates it.
    NotInBuild,
    /// The build has the updater but not the real public key yet (#511): it would install nothing.
    NoKey,
    /// A `.deb` or `.rpm`: the user updates the system's packages (Brian's answer 8, 11 December 2026).
    PackageManaged,
    /// The app has a proxy that the updater would not go through, so nothing is asked of GitHub (White Noise's rule).
    Proxy,
}

/// What the updater failed at.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateStage {
    Check,
    Download,
    Install,
}

/// Where the updater is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdatePhase {
    /// No updater here, and why.
    Off {
        reason: UpdatesOff,
    },
    /// Nothing newer was found, or nothing was asked yet.
    Idle,
    Checking,
    /// A newer version is there. It is downloaded only when the user asks.
    Available {
        version: String,
        notes: Option<String>,
    },
    /// Bytes so far, of `total` when the server said.
    Downloading {
        version: String,
        #[specta(type = u32)]
        downloaded: u64,
        #[specta(type = Option<u32>)]
        total: Option<u64>,
    },
    /// Downloaded and its signature checked: "Restart now" installs it.
    Ready {
        version: String,
    },
    /// The last step failed. `version` is the update it was for, which can be downloaded again.
    Failed {
        stage: UpdateStage,
        version: Option<String>,
    },
}

/// The updater as the page shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub phase: UpdatePhase,
    /// The version that runs.
    pub current_version: String,
    /// Whether the app looks for updates by itself: at launch and a day after the last check.
    pub automatic_checks: bool,
    /// Unix seconds of the last check that got an answer.
    #[specta(type = Option<u32>)]
    pub last_checked_at: Option<u64>,
}

/// The updater moved on: a check, a download's progress, a choice.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusChanged {
    pub status: UpdateStatus,
}

/// Why an update command did nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateErrorCode {
    /// There is no updater here: `UpdatePhase::Off` says why.
    Off,
    /// No update was found to download.
    NothingToDownload,
    /// A download is under way.
    Busy,
    /// Nothing is downloaded to install.
    NotReady,
    /// The choice could not be written. Nothing changed.
    PreferencesUnwritable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct UpdateError {
    pub code: UpdateErrorCode,
}

impl From<UpdateErrorCode> for UpdateError {
    fn from(code: UpdateErrorCode) -> Self {
        Self { code }
    }
}

/// A newer version, as the manifest announced it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub version: String,
    pub notes: Option<String>,
}

/// The source failed. What went wrong stays out of the page: it can name addresses and paths.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SourceFailed;

/// Where updates come from: Tauri's updater in the app (`plugin.rs`), a fake in the tests.
#[async_trait]
pub trait UpdateSource: Send + Sync {
    /// Asks for the manifest. `None`: nothing newer.
    async fn check(&self) -> Result<Option<Found>, SourceFailed>;
    /// Downloads what the last check found and checks its signature, telling `progress` the bytes so far and the total.
    async fn download(
        &self,
        progress: &(dyn Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<(), SourceFailed>;
    /// Installs what was downloaded and starts the app again. On success the app ends.
    fn install_and_restart(&self) -> Result<(), SourceFailed>;
}

type Emit = Box<dyn Fn(&UpdateStatus) + Send + Sync>;
type Clock = Box<dyn Fn() -> u64 + Send + Sync>;

struct Inner {
    phase: UpdatePhase,
    stored: StoredUpdates,
    found: Option<Found>,
    /// The progress last told, so a download tells it about a hundred times and not at every chunk.
    told: u64,
}

/// The updater: its phase, its choice, and one check or download at a time.
pub struct Updates {
    current_version: String,
    source: Result<Arc<dyn UpdateSource>, UpdatesOff>,
    store: Option<UpdatesStore>,
    inner: Mutex<Inner>,
    /// A check ended: "Check now" waits for the one under way.
    settled: Notify,
    /// The choice changed: the automatic checker looks again.
    wake: Notify,
    emit: Emit,
    clock: Clock,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Whether a download's progress is worth an event: each whole percent, or each MiB when the size is not known.
pub fn progress_worth_telling(told: u64, downloaded: u64, total: Option<u64>) -> bool {
    match total {
        Some(total) if total > 0 => downloaded * 100 / total != told * 100 / total,
        _ => downloaded >> 20 != told >> 20,
    }
}

impl Updates {
    pub fn new(
        source: Result<Arc<dyn UpdateSource>, UpdatesOff>,
        store: Option<UpdatesStore>,
        emit: Emit,
        clock: Clock,
    ) -> Self {
        let stored = store.as_ref().map(UpdatesStore::read).unwrap_or_default();
        let phase = match &source {
            Ok(_) => UpdatePhase::Idle,
            Err(reason) => UpdatePhase::Off { reason: *reason },
        };
        Self {
            current_version: env!("CARGO_PKG_VERSION").to_owned(),
            source,
            store,
            inner: Mutex::new(Inner {
                phase,
                stored,
                found: None,
                told: 0,
            }),
            settled: Notify::new(),
            wake: Notify::new(),
            emit,
            clock,
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn shown(&self, inner: &Inner) -> UpdateStatus {
        UpdateStatus {
            phase: inner.phase.clone(),
            current_version: self.current_version.clone(),
            automatic_checks: inner.stored.automatic_checks,
            last_checked_at: inner.stored.last_success,
        }
    }

    pub fn status(&self) -> UpdateStatus {
        self.shown(&self.lock())
    }

    /// Moves to `phase` and tells the page.
    fn enter(&self, inner: &mut Inner, phase: UpdatePhase) -> UpdateStatus {
        inner.phase = phase;
        let status = self.shown(inner);
        (self.emit)(&status);
        status
    }

    fn keep(&self, stored: &StoredUpdates) {
        // A check's times that cannot be written only make the next automatic check come sooner.
        if let Some(store) = &self.store {
            let _ = store.write(stored);
        }
    }

    /// Looks for a newer version. `automatic`: only when the choice is on, the time has come and nothing is found or
    /// under way; otherwise ("Check now") at once, and a check under way is waited for instead of a second one.
    pub async fn check(&self, automatic: bool) -> UpdateStatus {
        let Ok(source) = &self.source else {
            return self.status();
        };
        enum Next<'a> {
            Answer(UpdateStatus),
            Join(tokio::sync::futures::Notified<'a>),
            Ask,
        }
        let next = {
            let mut inner = self.lock();
            let settled = matches!(inner.phase, UpdatePhase::Idle | UpdatePhase::Failed { .. });
            if automatic {
                let now = (self.clock)();
                let due = schedule::should_check(
                    now,
                    inner.stored.last_success,
                    inner.stored.last_failure,
                );
                if inner.stored.automatic_checks && due && settled {
                    self.enter(&mut inner, UpdatePhase::Checking);
                    Next::Ask
                } else {
                    Next::Answer(self.shown(&inner))
                }
            } else if inner.phase == UpdatePhase::Checking {
                // Registered before the lock is let go, so the end of that check cannot slip past.
                Next::Join(self.settled.notified())
            } else if settled || matches!(inner.phase, UpdatePhase::Available { .. }) {
                self.enter(&mut inner, UpdatePhase::Checking);
                Next::Ask
            } else {
                // A download under way or done: the user finishes that first.
                Next::Answer(self.shown(&inner))
            }
        };
        match next {
            Next::Answer(status) => return status,
            Next::Join(waiting) => {
                waiting.await;
                return self.status();
            }
            Next::Ask => {}
        }
        let answer = source.check().await;
        let status = {
            let mut inner = self.lock();
            let now = (self.clock)();
            let phase = match answer {
                Ok(found) => {
                    inner.stored.succeeded(now);
                    inner.found = found.clone();
                    match found {
                        Some(Found { version, notes }) => UpdatePhase::Available { version, notes },
                        None => UpdatePhase::Idle,
                    }
                }
                Err(SourceFailed) => {
                    inner.stored.failed(now);
                    inner.found = None;
                    UpdatePhase::Failed {
                        stage: UpdateStage::Check,
                        version: None,
                    }
                }
            };
            self.keep(&inner.stored);
            self.enter(&mut inner, phase)
        };
        self.settled.notify_waiters();
        status
    }

    /// Starts downloading what the last check found. `finish_download` does the work; the page follows the events.
    pub fn begin_download(&self) -> Result<UpdateStatus, UpdateError> {
        if self.source.is_err() {
            return Err(UpdateErrorCode::Off.into());
        }
        let mut inner = self.lock();
        match (&inner.phase, &inner.found) {
            (UpdatePhase::Downloading { .. }, _) => Err(UpdateErrorCode::Busy.into()),
            (UpdatePhase::Available { .. } | UpdatePhase::Failed { .. }, Some(found)) => {
                let version = found.version.clone();
                inner.told = 0;
                Ok(self.enter(
                    &mut inner,
                    UpdatePhase::Downloading {
                        version,
                        downloaded: 0,
                        total: None,
                    },
                ))
            }
            _ => Err(UpdateErrorCode::NothingToDownload.into()),
        }
    }

    pub async fn finish_download(&self) -> UpdateStatus {
        let Ok(source) = &self.source else {
            return self.status();
        };
        let progress = |downloaded: u64, total: Option<u64>| {
            let mut inner = self.lock();
            let UpdatePhase::Downloading { version, .. } = &inner.phase else {
                return;
            };
            let version = version.clone();
            let tell = progress_worth_telling(inner.told, downloaded, total);
            let phase = UpdatePhase::Downloading {
                version,
                downloaded,
                total,
            };
            if tell {
                inner.told = downloaded;
                self.enter(&mut inner, phase);
            } else {
                inner.phase = phase;
            }
        };
        let answer = source.download(&progress).await;
        let mut inner = self.lock();
        let version = inner.found.as_ref().map(|found| found.version.clone());
        let phase = match (answer, version.clone()) {
            (Ok(()), Some(version)) => UpdatePhase::Ready { version },
            _ => UpdatePhase::Failed {
                stage: UpdateStage::Download,
                version,
            },
        };
        self.enter(&mut inner, phase)
    }

    /// "Restart now": installs what was downloaded and starts the app again. When that fails, the phase says so.
    pub fn restart(&self) -> Result<UpdateStatus, UpdateError> {
        let source = self.source.as_ref().map_err(|_| UpdateErrorCode::Off)?;
        let mut inner = self.lock();
        let UpdatePhase::Ready { version } = &inner.phase else {
            return Err(UpdateErrorCode::NotReady.into());
        };
        let version = Some(version.clone());
        match source.install_and_restart() {
            Ok(()) => Ok(self.shown(&inner)),
            Err(SourceFailed) => Ok(self.enter(
                &mut inner,
                UpdatePhase::Failed {
                    stage: UpdateStage::Install,
                    version,
                },
            )),
        }
    }

    /// Turns automatic checks on or off. Kept even where the updater is off, as long as there is a folder for it.
    pub fn set_automatic_checks(&self, enabled: bool) -> Result<UpdateStatus, UpdateError> {
        let store = self
            .store
            .as_ref()
            .ok_or(UpdateErrorCode::PreferencesUnwritable)?;
        let status = {
            let mut inner = self.lock();
            let mut stored = inner.stored.clone();
            stored.automatic_checks = enabled;
            store
                .write(&stored)
                .map_err(|_| UpdateErrorCode::PreferencesUnwritable)?;
            inner.stored = stored;
            let phase = inner.phase.clone();
            self.enter(&mut inner, phase)
        };
        self.wake.notify_one();
        Ok(status)
    }

    /// How long the automatic checker sleeps now.
    fn next_wait(&self) -> std::time::Duration {
        let inner = self.lock();
        schedule::wait(
            (self.clock)(),
            inner.stored.last_success,
            inner.stored.last_failure,
        )
    }

    /// The automatic checker: at launch, then whenever one is due, until the app ends. Nothing where the updater is off.
    pub async fn run_automatic(self: Arc<Self>) {
        if self.source.is_err() {
            return;
        }
        loop {
            self.check(true).await;
            let wait = self.next_wait();
            tokio::select! {
                () = tokio::time::sleep(wait) => {}
                () = self.wake.notified() => {}
            }
        }
    }
}

/// The updater in Tauri's state.
pub struct UpdatesState(pub Arc<Updates>);

/// Starts the updater, after the runtime knows its folder. Where there is none, the phase says why.
pub(crate) fn launch(app: &AppHandle) {
    let store = app
        .state::<crate::runtime::AppRuntime>()
        .host()
        .app_data()
        .map(UpdatesStore::in_folder);
    let handle = app.clone();
    let updates = Arc::new(Updates::new(
        source(app),
        store,
        Box::new(move |status| {
            // The only failure is an app that is ending, which needs no event.
            let _ = UpdateStatusChanged {
                status: status.clone(),
            }
            .emit(&handle);
        }),
        Box::new(now),
    ));
    app.manage(UpdatesState(updates.clone()));
    tauri::async_runtime::spawn(updates.run_automatic());
}

#[cfg(all(feature = "updater", desktop))]
fn source(app: &AppHandle) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    plugin::source(app)
}

#[cfg(not(all(feature = "updater", desktop)))]
fn source<R: tauri::Runtime>(_app: &AppHandle<R>) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    Err(UpdatesOff::NotInBuild)
}
