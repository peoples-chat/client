// SPDX-License-Identifier: AGPL-3.0-only
//! Tauri's updater as the source of updates (docs/updates.md). It reads `plugins.updater` from the configuration, which
//! only the direct-download builds merge in (`--config src-tauri/tauri.updater.conf.json`). The page cannot reach the
//! plugin: no capability names it, and everything goes through our commands.

use std::{
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use async_trait::async_trait;
use pc_domain::updates::{
    Found, SourceFailed, UpdateSource, UpdatesOff,
    schedule::{self, ProxySetting},
};
use tauri::AppHandle;
use tauri_plugin_updater::{Update, UpdaterExt};
use transport_nostr_adapter::network_proxy;

use super::key;

/// How long a request for the manifest may take.
const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

struct PluginSource {
    app: AppHandle,
    /// What the last check found, and its bytes once they are downloaded and their signature checked.
    found: Mutex<Option<Update>>,
    downloaded: Mutex<Option<Vec<u8>>>,
}

fn proxy_setting() -> ProxySetting {
    match network_proxy::socks5_proxy() {
        Ok(None) => ProxySetting::None,
        Ok(Some(_)) => ProxySetting::Set,
        Err(_) => ProxySetting::Invalid,
    }
}

/// The updater, or why there is none here.
pub(crate) fn source(app: &AppHandle) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    let Some(config) = app.config().plugins.0.get("updater") else {
        // Built with the feature but without the updater's configuration: `npm run dev`, a test build.
        return Err(UpdatesOff::NotInBuild);
    };
    if key::is_placeholder(config["pubkey"].as_str().unwrap_or_default()) {
        return Err(UpdatesOff::NoKey);
    }
    // On Linux only the AppImage updates itself; a .deb or .rpm is the system's (Brian's answer 8).
    #[cfg(target_os = "linux")]
    if tauri::Manager::env(app).appimage.is_none() {
        return Err(UpdatesOff::PackageManaged);
    }
    if !schedule::proxy_allows(proxy_setting()) {
        return Err(UpdatesOff::Proxy);
    }
    app.plugin(tauri_plugin_updater::Builder::new().build())
        .map_err(|_| UpdatesOff::NotInBuild)?;
    Ok(Arc::new(PluginSource {
        app: app.clone(),
        found: Mutex::new(None),
        downloaded: Mutex::new(None),
    }))
}

impl PluginSource {
    fn found(&self) -> Option<Update> {
        self.found
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

#[async_trait]
impl UpdateSource for PluginSource {
    async fn check(&self) -> Result<Option<Found>, SourceFailed> {
        let updater = self
            .app
            .updater_builder()
            .timeout(CHECK_TIMEOUT)
            .build()
            .map_err(|_| SourceFailed)?;
        let update = updater.check().await.map_err(|_| SourceFailed)?;
        let found = update.as_ref().map(|update| Found {
            version: update.version.clone(),
            notes: update.body.clone().filter(|notes| !notes.trim().is_empty()),
        });
        *self.found.lock().unwrap_or_else(PoisonError::into_inner) = update;
        *self
            .downloaded
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = None;
        Ok(found)
    }

    async fn download(
        &self,
        progress: &(dyn Fn(u64, Option<u64>) + Send + Sync),
    ) -> Result<(), SourceFailed> {
        let update = self.found().ok_or(SourceFailed)?;
        let mut downloaded = 0u64;
        // The plugin checks the signature against the built-in key before it answers.
        let bytes = update
            .download(
                |chunk, total| {
                    downloaded += chunk as u64;
                    progress(downloaded, total);
                },
                || {},
            )
            .await
            .map_err(|_| SourceFailed)?;
        *self
            .downloaded
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(bytes);
        Ok(())
    }

    fn install_and_restart(&self) -> Result<(), SourceFailed> {
        let update = self.found().ok_or(SourceFailed)?;
        let downloaded = self
            .downloaded
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let bytes = downloaded.as_ref().ok_or(SourceFailed)?;
        // Checks the signature again, then replaces the app. On Windows the installer takes over and this process ends.
        update.install(bytes).map_err(|_| SourceFailed)?;
        // Through the event loop, so the runtime closes its databases as at any other exit.
        self.app.request_restart();
        Ok(())
    }
}
