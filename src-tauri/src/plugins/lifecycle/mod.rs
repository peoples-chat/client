// SPDX-License-Identifier: AGPL-3.0-only
//! The app's life on iOS is the core's (`pc_domain::session::lifecycle`): when the runtime is closed and opened as the
//! app goes and comes, the background tasks, and where the App Group keeps the files. Here is UIKit, which tells of
//! the phases and gives the time (`ios.rs`). Elsewhere `launch` does nothing and the files are in the app's data
//! directory. See docs/runtime.md.

#[cfg(target_os = "ios")]
mod ios;

#[cfg(target_os = "ios")]
use std::path::PathBuf;

#[cfg(target_os = "ios")]
use pc_domain::session::lifecycle::{app_group, background_task, scene};
use tauri::AppHandle;

/// The directory the storage root is in on iOS. `None` without an App Group container: then nothing can be opened.
#[cfg(target_os = "ios")]
pub(crate) fn app_data(_app: &AppHandle) -> Option<PathBuf> {
    app_group::app_data(ios::app_group_identifier(), ios::group_container)
}

/// Whether the app has no screen yet. With scenes iOS says so in every launch, until the first one is shown. Call it on
/// the main thread.
#[cfg(not(target_os = "ios"))]
pub(crate) fn launched_in_background() -> bool {
    false
}

#[cfg(target_os = "ios")]
pub(crate) fn launched_in_background() -> bool {
    ios::in_background()
}

/// Follows the app to the background and back. Call it on the main thread, after `runtime::launch::launch`.
#[cfg(not(target_os = "ios"))]
pub(crate) fn launch(_app: &AppHandle) {}

#[cfg(target_os = "ios")]
pub(crate) fn launch(app: &AppHandle) {
    ios::launch(app);
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use std::path::Path;

    use objc2_foundation::{NSNumber, NSString, NSURL, NSURLIsExcludedFromBackupKey};
    use pc_domain::session::lifecycle::app_group;

    use pc_marmot::runtime::{
        MarmotHost, RuntimeHost,
        testing::{self, MemorySecretStore},
    };

    /// In the container, as in the data directory, the root carries the flag that keeps it out of iCloud and device
    /// backups. Here and not with the lifecycle's other tests, which are the core's: this one reads the flag with
    /// Foundation, which the app links.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_app_group_s_root_is_kept_out_of_backups() {
        let container = tempfile::tempdir().expect("temporary directory");
        let app_data = app_group::app_data(Some("group".to_owned()), |_| {
            Some(Path::to_owned(container.path()))
        });
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let host = MarmotHost::new(app_data, config);
        let open = host.open().await.expect("open");
        let root = container.path().join("peoples.chat/Marmot");
        let url = NSURL::fileURLWithPath(&NSString::from_str(root.to_str().expect("utf-8")));
        let mut value = None;
        // SAFETY: the key is a constant of Foundation, and the value is read as the type it documents.
        unsafe {
            url.getResourceValue_forKey_error(&mut value, NSURLIsExcludedFromBackupKey)
                .expect("read the backup flag");
        }
        let excluded = value.expect("a value");
        assert!(
            excluded
                .downcast_ref::<NSNumber>()
                .expect("a number")
                .as_bool()
        );
        host.close(open).await;
    }
}
