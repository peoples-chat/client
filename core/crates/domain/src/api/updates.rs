// SPDX-License-Identifier: AGPL-3.0-only
//! The updater of the direct downloads (docs/updates.md). Where there is none, the status says `off` and why, and the
//! commands that would act answer `off`.

pub use crate::updates::{UpdateError, UpdateStatus};
use crate::{Core, executor};

crate::api! { $ updates as updates_api;
    /// Where the updater is, the version that runs and the choice of automatic checks.
    fn update_status(core) -> UpdateStatus;

    /// "Check now": asks at once, whatever the time of the last check. A check under way is waited for.
    async fn check_for_update(core) -> UpdateStatus;

    /// Downloads the update the last check found, after the user agreed. `updateStatusChanged` tells its progress.
    fn download_update(core) -> Result<UpdateStatus, UpdateError>;

    /// "Restart now": installs the downloaded update and starts the app again. When installing fails, the status says so.
    async fn restart_to_update(core) -> Result<UpdateStatus, UpdateError>;

    /// Turns the automatic checks on or off. They are on until the user turns them off.
    fn set_automatic_update_checks(core, enabled: bool) -> Result<UpdateStatus, UpdateError>;
}

pub fn update_status(core: &Core) -> UpdateStatus {
    core.updates().0.status()
}

pub async fn check_for_update(core: &Core) -> UpdateStatus {
    let updates = core.updates().0.clone();
    updates.check(false).await
}

pub fn download_update(core: &Core) -> Result<UpdateStatus, UpdateError> {
    let updates = core.updates().0.clone();
    let status = updates.begin_download()?;
    executor::spawn(async move { updates.finish_download().await });
    Ok(status)
}

pub async fn restart_to_update(core: &Core) -> Result<UpdateStatus, UpdateError> {
    let updates = core.updates().0.clone();
    // Off the main thread: on a Mac the plugin may ask for the password there, and waits for it.
    executor::spawn_blocking(move || updates.restart())
        .await
        .unwrap_or(Err(crate::updates::UpdateErrorCode::NotReady.into()))
}

pub fn set_automatic_update_checks(
    core: &Core,
    enabled: bool,
) -> Result<UpdateStatus, UpdateError> {
    core.updates().0.set_automatic_checks(enabled)
}
