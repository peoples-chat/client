// SPDX-License-Identifier: AGPL-3.0-only
//! The updater's phases against a source of our own: what a check, a download and "Restart now" do, and when the automatic
//! checker asks.

use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, AtomicUsize, Ordering},
};

use async_trait::async_trait;
use tokio::sync::Semaphore;

use super::*;

const NOW: u64 = 1_800_000_000;
/// The app's version, as the app would say it.
const VERSION: &str = "9.8.7";

#[derive(Default)]
struct FakeSource {
    answers: Mutex<Vec<Result<Option<Found>, SourceFailed>>>,
    checks: AtomicUsize,
    downloads: Mutex<Vec<Result<(), SourceFailed>>>,
    installs: Mutex<Vec<Result<(), SourceFailed>>>,
    installed: AtomicUsize,
    /// While it has no permits, a check waits.
    gate: Option<Arc<Semaphore>>,
}

#[async_trait]
impl UpdateSource for FakeSource {
    async fn check(&self) -> Result<Option<Found>, SourceFailed> {
        self.checks.fetch_add(1, Ordering::SeqCst);
        if let Some(gate) = &self.gate {
            gate.acquire().await.expect("gate").forget();
        }
        self.answers.lock().unwrap().remove(0)
    }

    async fn download(
        &self,
        progress: &(dyn Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<(), SourceFailed> {
        for step in 1..=400u64 {
            progress(step * 1000, Some(400_000));
        }
        self.downloads.lock().unwrap().remove(0)
    }

    fn install_and_restart(&self) -> Result<(), SourceFailed> {
        self.installed.fetch_add(1, Ordering::SeqCst);
        self.installs.lock().unwrap().remove(0)
    }
}

fn found(version: &str) -> Found {
    Found {
        version: version.into(),
        notes: Some("Fixes".into()),
    }
}

struct Harness {
    updates: Arc<Updates>,
    source: Arc<FakeSource>,
    told: Arc<Mutex<Vec<UpdateStatus>>>,
    clock: Arc<AtomicU64>,
    _folder: tempfile::TempDir,
    folder: std::path::PathBuf,
}

fn harness(source: FakeSource) -> Harness {
    let folder = tempfile::tempdir().expect("folder");
    let path = folder.path().to_owned();
    let source = Arc::new(source);
    let told = Arc::new(Mutex::new(Vec::new()));
    let clock = Arc::new(AtomicU64::new(NOW));
    let updates = Arc::new(Updates::new(
        VERSION,
        Ok(source.clone() as Arc<dyn UpdateSource>),
        Some(UpdatesStore::in_folder(&path)),
        {
            let told = told.clone();
            Box::new(move |status| told.lock().unwrap().push(status.clone()))
        },
        {
            let clock = clock.clone();
            Box::new(move || clock.load(Ordering::SeqCst))
        },
    ));
    Harness {
        updates,
        source,
        told,
        clock,
        _folder: folder,
        folder: path,
    }
}

fn phases(told: &Mutex<Vec<UpdateStatus>>) -> Vec<UpdatePhase> {
    told.lock()
        .unwrap()
        .iter()
        .map(|status| status.phase.clone())
        .collect()
}

#[test]
fn a_build_without_the_updater_is_off_and_every_command_says_so() {
    for reason in [
        UpdatesOff::NotInBuild,
        UpdatesOff::NoKey,
        UpdatesOff::PackageManaged,
        UpdatesOff::Proxy,
    ] {
        let updates = Updates::new(
            VERSION,
            Err(reason),
            None,
            Box::new(|_| {}),
            Box::new(|| NOW),
        );
        let status = updates.status();
        assert_eq!(status.phase, UpdatePhase::Off { reason });
        assert_eq!(status.current_version, VERSION);
        assert!(status.automatic_checks);
        let rt = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("runtime");
        assert_eq!(rt.block_on(updates.check(false)).phase, status.phase);
        assert_eq!(
            updates.begin_download().unwrap_err().code,
            UpdateErrorCode::Off
        );
        assert_eq!(updates.restart().unwrap_err().code, UpdateErrorCode::Off);
    }
}

#[tokio::test]
async fn check_finds_a_newer_version_and_nothing_is_downloaded_until_asked() {
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(Some(found("0.2.0")))]),
        ..Default::default()
    });
    let status = h.updates.check(false).await;
    assert_eq!(
        status.phase,
        UpdatePhase::Available {
            version: "0.2.0".into(),
            notes: Some("Fixes".into())
        }
    );
    assert_eq!(status.last_checked_at, Some(NOW));
    assert_eq!(
        phases(&h.told),
        [UpdatePhase::Checking, status.phase.clone()]
    );
    assert_eq!(h.source.downloads.lock().unwrap().len(), 0);
    // The time of the check is kept for the next launch.
    assert_eq!(
        UpdatesStore::in_folder(&h.folder).read().last_success,
        Some(NOW)
    );
}

#[tokio::test]
async fn nothing_newer_is_idle_and_a_failure_says_which_step() {
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(None), Err(SourceFailed)]),
        ..Default::default()
    });
    assert_eq!(h.updates.check(false).await.phase, UpdatePhase::Idle);
    h.clock.store(NOW + 60, Ordering::SeqCst);
    let failed = h.updates.check(false).await;
    assert_eq!(
        failed.phase,
        UpdatePhase::Failed {
            stage: UpdateStage::Check,
            version: None
        }
    );
    // The last check that got an answer is still the one shown.
    assert_eq!(failed.last_checked_at, Some(NOW));
    let stored = UpdatesStore::in_folder(&h.folder).read();
    assert_eq!(
        (stored.last_success, stored.last_failure),
        (Some(NOW), Some(NOW + 60))
    );
    assert_eq!(
        h.updates.begin_download().unwrap_err().code,
        UpdateErrorCode::NothingToDownload
    );
}

#[tokio::test]
async fn download_tells_its_progress_by_the_percent_then_is_ready_and_restart_installs() {
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(Some(found("0.2.0")))]),
        downloads: Mutex::new(vec![Ok(())]),
        installs: Mutex::new(vec![Ok(())]),
        ..Default::default()
    });
    assert_eq!(
        h.updates.restart().unwrap_err().code,
        UpdateErrorCode::NotReady
    );
    h.updates.check(false).await;
    h.told.lock().unwrap().clear();
    let started = h.updates.begin_download().expect("download");
    assert_eq!(
        started.phase,
        UpdatePhase::Downloading {
            version: "0.2.0".into(),
            downloaded: 0,
            total: None
        }
    );
    assert_eq!(
        h.updates.begin_download().unwrap_err().code,
        UpdateErrorCode::Busy
    );
    let ready = h.updates.finish_download().await;
    assert_eq!(
        ready.phase,
        UpdatePhase::Ready {
            version: "0.2.0".into()
        }
    );
    let told = phases(&h.told);
    // The start, a hundred percents of 400 chunks, and ready.
    assert_eq!(told.len(), 1 + 100 + 1, "{told:?}");
    assert_eq!(
        told[100],
        UpdatePhase::Downloading {
            version: "0.2.0".into(),
            downloaded: 400_000,
            total: Some(400_000)
        }
    );
    // A check now leaves the download alone.
    assert_eq!(h.updates.check(false).await.phase, ready.phase);
    assert_eq!(h.source.checks.load(Ordering::SeqCst), 1);
    h.updates.restart().expect("restart");
    assert_eq!(h.source.installed.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_failed_download_or_install_can_be_tried_again() {
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(Some(found("0.2.0")))]),
        downloads: Mutex::new(vec![Err(SourceFailed), Ok(())]),
        installs: Mutex::new(vec![Err(SourceFailed)]),
        ..Default::default()
    });
    h.updates.check(false).await;
    h.updates.begin_download().expect("download");
    assert_eq!(
        h.updates.finish_download().await.phase,
        UpdatePhase::Failed {
            stage: UpdateStage::Download,
            version: Some("0.2.0".into())
        }
    );
    h.updates.begin_download().expect("again");
    h.updates.finish_download().await;
    assert_eq!(
        h.updates.restart().expect("restart").phase,
        UpdatePhase::Failed {
            stage: UpdateStage::Install,
            version: Some("0.2.0".into())
        }
    );
    // Downloaded again from the failure.
    assert!(h.updates.begin_download().is_ok());
}

#[tokio::test]
async fn automatic_checks_wait_their_time_and_stop_when_turned_off() {
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(None), Ok(None), Err(SourceFailed), Ok(None)]),
        ..Default::default()
    });
    let checks = || h.source.checks.load(Ordering::SeqCst);
    // At launch: due at once.
    h.updates.check(true).await;
    assert_eq!(checks(), 1);
    // Not again within the day.
    h.clock.store(NOW + 23 * 3600, Ordering::SeqCst);
    h.updates.check(true).await;
    assert_eq!(checks(), 1);
    h.clock.store(NOW + 24 * 3600, Ordering::SeqCst);
    h.updates.check(true).await;
    assert_eq!(checks(), 2);
    // "Check now" skips the timing.
    h.updates.check(false).await;
    assert_eq!(checks(), 3);
    // After that failure, a quarter of an hour.
    h.clock.store(NOW + 24 * 3600 + 14 * 60, Ordering::SeqCst);
    h.updates.check(true).await;
    assert_eq!(checks(), 3);
    // Turned off: never automatically, still by hand.
    let off = h.updates.set_automatic_checks(false).expect("off");
    assert!(!off.automatic_checks);
    assert!(!UpdatesStore::in_folder(&h.folder).read().automatic_checks);
    h.clock.store(NOW + 3 * 24 * 3600, Ordering::SeqCst);
    h.updates.check(true).await;
    assert_eq!(checks(), 3);
    h.updates.check(false).await;
    assert_eq!(checks(), 4);
}

#[tokio::test]
async fn an_automatic_check_leaves_a_found_update_alone() {
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(Some(found("0.2.0")))]),
        ..Default::default()
    });
    h.updates.check(true).await;
    h.clock.store(NOW + 2 * 24 * 3600, Ordering::SeqCst);
    let status = h.updates.check(true).await;
    assert!(matches!(status.phase, UpdatePhase::Available { .. }));
    assert_eq!(h.source.checks.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn check_now_during_a_check_waits_for_it_instead_of_asking_twice() {
    let gate = Arc::new(Semaphore::new(0));
    let h = harness(FakeSource {
        answers: Mutex::new(vec![Ok(Some(found("0.2.0")))]),
        gate: Some(gate.clone()),
        ..Default::default()
    });
    let first = tokio::spawn({
        let updates = h.updates.clone();
        async move { updates.check(true).await }
    });
    while h.source.checks.load(Ordering::SeqCst) == 0 {
        tokio::task::yield_now().await;
    }
    let second = tokio::spawn({
        let updates = h.updates.clone();
        async move { updates.check(false).await }
    });
    tokio::task::yield_now().await;
    gate.add_permits(1);
    let (first, second) = (first.await.unwrap(), second.await.unwrap());
    assert_eq!(first, second);
    assert!(matches!(second.phase, UpdatePhase::Available { .. }));
    assert_eq!(h.source.checks.load(Ordering::SeqCst), 1);
}

#[test]
fn a_choice_that_cannot_be_written_changes_nothing() {
    let updates = Updates::new(
        VERSION,
        Err(UpdatesOff::NotInBuild),
        None,
        Box::new(|_| {}),
        Box::new(|| NOW),
    );
    assert_eq!(
        updates.set_automatic_checks(false).unwrap_err().code,
        UpdateErrorCode::PreferencesUnwritable
    );
    assert!(updates.status().automatic_checks);
    let folder = tempfile::tempdir().expect("folder");
    let blocked = folder.path().join("file");
    std::fs::write(&blocked, b"").expect("write");
    let updates = Updates::new(
        VERSION,
        Err(UpdatesOff::Proxy),
        Some(UpdatesStore::in_folder(&blocked)),
        Box::new(|_| {}),
        Box::new(|| NOW),
    );
    assert!(updates.set_automatic_checks(false).is_err());
    assert!(updates.status().automatic_checks);
}

#[test]
fn progress_is_told_by_the_percent_or_the_mib() {
    assert!(!progress_worth_telling(0, 999, Some(100_000)));
    assert!(progress_worth_telling(0, 1000, Some(100_000)));
    assert!(!progress_worth_telling(1000, 1999, Some(100_000)));
    assert!(!progress_worth_telling(0, (1 << 20) - 1, None));
    assert!(progress_worth_telling(0, 1 << 20, None));
}

#[test]
fn the_status_is_camel_case_with_a_typed_phase() {
    let status = UpdateStatus::new(
        UpdatePhase::Downloading {
            version: "0.2.0".into(),
            downloaded: 5,
            total: Some(10),
        },
        "0.1.11".into(),
        true,
        Some(NOW),
    );
    assert_eq!(
        serde_json::to_value(&status).unwrap(),
        serde_json::json!({
            "phase": { "type": "downloading", "version": "0.2.0", "downloaded": 5, "total": 10 },
            "currentVersion": "0.1.11",
            "automaticChecks": true,
            "lastCheckedAt": NOW,
            "shown": true,
            "rowAction": "show",
            "band": "downloading",
        })
    );
    assert_eq!(
        serde_json::to_value(UpdatePhase::Off {
            reason: UpdatesOff::PackageManaged
        })
        .unwrap(),
        serde_json::json!({ "type": "off", "reason": "packageManaged" })
    );
}

/// From what was the page's src/features/updates/rules.test.ts (after White Noise's SettingsAppUpdates.kt).
#[test]
fn what_about_and_the_band_offer_fits_the_phase() {
    let failed = |stage, version: Option<&str>| UpdatePhase::Failed {
        stage,
        version: version.map(str::to_owned),
    };
    let available = UpdatePhase::Available {
        version: "0.2.0".into(),
        notes: None,
    };
    let ready = UpdatePhase::Ready {
        version: "0.2.0".into(),
    };
    let cases = [
        (UpdatePhase::Idle, Some(UpdateRowAction::Check), None),
        (UpdatePhase::Checking, Some(UpdateRowAction::Check), None),
        (
            failed(UpdateStage::Check, Some("0.2.0")),
            Some(UpdateRowAction::Check),
            None,
        ),
        (
            failed(UpdateStage::Download, None),
            Some(UpdateRowAction::Check),
            None,
        ),
        (
            failed(UpdateStage::Download, Some("0.2.0")),
            Some(UpdateRowAction::Download),
            Some(UpdateBand::Failed),
        ),
        (
            failed(UpdateStage::Install, Some("0.2.0")),
            Some(UpdateRowAction::Download),
            Some(UpdateBand::Failed),
        ),
        (
            available,
            Some(UpdateRowAction::Download),
            Some(UpdateBand::Available),
        ),
        (
            ready,
            Some(UpdateRowAction::Restart),
            Some(UpdateBand::Ready),
        ),
        (
            UpdatePhase::Off {
                reason: UpdatesOff::Proxy,
            },
            None,
            None,
        ),
    ];
    for (phase, action, band) in cases {
        assert_eq!(phase.row_action(), action, "{phase:?}");
        assert_eq!(phase.band(), band, "{phase:?}");
    }
    let shown =
        |reason| UpdateStatus::new(UpdatePhase::Off { reason }, "0.1.0".into(), true, None).shown;
    assert!(!shown(UpdatesOff::NotInBuild));
    for reason in [
        UpdatesOff::NoKey,
        UpdatesOff::PackageManaged,
        UpdatesOff::Proxy,
    ] {
        assert!(shown(reason), "{reason:?}");
    }
}
