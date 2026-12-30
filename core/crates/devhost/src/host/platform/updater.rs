// SPDX-License-Identifier: AGPL-3.0-only
//! A computer's updater, as the core asks it (docs/updates.md): what a check finds, a download, and "Restart now". It
//! answers as the fake back end's does (src/backend/fake/areas/updates.ts), with one difference: a newer version that
//! was found is found again by the next check, as one that is published is. The fake's is found once.

use std::{
    sync::{Mutex, PoisonError},
    time::Duration,
};

use async_trait::async_trait;
use pc_domain::updates::{Found, SourceFailed, UpdateSource};

/// What the address says of the updater's checks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Checks {
    /// Nothing newer.
    Nothing,
    /// That version is newer.
    Find(String),
    /// The first fails; the next finds nothing newer.
    FailOnce,
}

/// The fake's: a download of 48 MB that comes in quarters.
const SIZE: u64 = 48_000_000;
const QUARTER: Duration = Duration::from_millis(250);
const NOTES: &str = "Faster start, and fixes.";

pub(super) struct Updater {
    checks: Mutex<Checks>,
}

impl Updater {
    pub(super) fn new(checks: Checks) -> Self {
        Self {
            checks: Mutex::new(checks),
        }
    }
}

#[async_trait]
impl UpdateSource for Updater {
    async fn check(&self) -> Result<Option<Found>, SourceFailed> {
        let mut checks = self.checks.lock().unwrap_or_else(PoisonError::into_inner);
        match &*checks {
            Checks::Nothing => Ok(None),
            Checks::Find(version) => Ok(Some(Found {
                version: version.clone(),
                notes: Some(NOTES.to_owned()),
            })),
            Checks::FailOnce => {
                *checks = Checks::Nothing;
                Err(SourceFailed)
            }
        }
    }

    async fn download(
        &self,
        progress: &(dyn Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<(), SourceFailed> {
        for quarter in 1..=4 {
            tokio::time::sleep(QUARTER).await;
            progress(SIZE / 4 * quarter, Some(SIZE));
        }
        Ok(())
    }

    /// In the app this ends the app. A world has no app to start again: nothing is installed, and its page stays
    /// where it is, with the update ready.
    fn install_and_restart(&self) -> Result<(), SourceFailed> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;

    #[tokio::test]
    async fn a_version_is_found_by_every_check_and_a_failure_is_the_first_check_s_alone() {
        let finds = Updater::new(Checks::Find("0.2.0".to_owned()));
        for _ in 0..2 {
            let found = finds.check().await.expect("a check").expect("a version");
            assert_eq!(found.version, "0.2.0");
            assert!(found.notes.is_some());
        }
        let fails = Updater::new(Checks::FailOnce);
        assert_eq!(fails.check().await, Err(SourceFailed));
        assert_eq!(fails.check().await, Ok(None));
        assert_eq!(Updater::new(Checks::Nothing).check().await, Ok(None));
    }

    #[tokio::test]
    async fn a_download_tells_its_quarters_and_ends_with_all_of_it() {
        let told = AtomicU64::new(0);
        let times = AtomicU64::new(0);
        let progress = |downloaded: u64, total: Option<u64>| {
            assert_eq!(total, Some(SIZE));
            told.store(downloaded, Ordering::SeqCst);
            times.fetch_add(1, Ordering::SeqCst);
        };
        let updater = Updater::new(Checks::Nothing);
        updater.download(&progress).await.expect("a download");
        assert_eq!(told.load(Ordering::SeqCst), SIZE);
        assert_eq!(times.load(Ordering::SeqCst), 4);
        assert_eq!(updater.install_and_restart(), Ok(()));
    }
}
