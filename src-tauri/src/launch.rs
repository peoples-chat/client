// SPDX-License-Identifier: AGPL-3.0-only
//! The core's start in the app: `Core` is built over the runtime with what this app has for it, and goes into Tauri's
//! hands, where the commands of pc-tauri find it. What it tells becomes Tauri events there too. lib.rs calls `core` in
//! its setup, and starts the core when the shell is ready.

use std::sync::Arc;

use pc_domain::{
    Core, CoreBuilder,
    api::app::AppInfo,
    radio::scope::RadioPortsState,
    updates::{UpdateSource, UpdatesOff},
};
use pc_marmot::runtime::AppRuntime;
use tauri::{AppHandle, Manager, Runtime};

/// Builds the core over the runtime, and puts it and its state in the app's hands. The runtime has to be there.
/// Nothing of it runs until `Core::start`.
pub(crate) fn core(app: &AppHandle, radio_ports: RadioPortsState) -> Core {
    // The system's clipboard is the app's alone: a test's core has none, so that no test empties the user's.
    let builder = builder(app, update_source(app))
        // The process's: on Android the background connection may have shown notifications with them already.
        .local_notifications(crate::plugins::notify::process())
        .radio_ports(radio_ports)
        .pasteboard(crate::onboarding::clipboard::system())
        .secret_clipboard(crate::key_export::clipboard::system(app))
        .call_screen(Arc::new(crate::plugins::call::Screen(app.clone())))
        .owner_auth(Arc::new(crate::plugins::phone::System(app.clone())))
        .platform(Arc::new(crate::plugins::phone::System(app.clone())))
        .network(Arc::new(crate::plugins::background::Networks))
        .picker(Arc::new(crate::plugins::share::Files(app.clone())))
        .video_shrinker(crate::plugins::share::video_shrinker(app));
    // A computer's tray, menu bar, notifications and panels. A phone's core has none.
    #[cfg(desktop)]
    let builder = builder.desktop_shell(Arc::new(crate::desktop::Computer::new(app)));
    // A phone's notifications, through the plugin. A computer's are its shell's.
    let builder = if cfg!(mobile) {
        use tauri_plugin_notify::NotifyExt;
        builder.notifier(Arc::new(crate::plugins::notify::Phone(app.notify())))
    } else {
        builder
    };
    // A phone's own call screen, through the plugin. A computer's call screen is the app's.
    let builder = if cfg!(mobile) {
        use tauri_plugin_call::SystemCallExt;
        builder.phone_call_screen(Arc::new(crate::plugins::call::Phone(app.system_call())))
    } else {
        builder
    };
    // Android's service that keeps the runtime connected while the app is away. No other system has one.
    #[cfg(target_os = "android")]
    let builder = builder.background(Arc::new(crate::plugins::background::PluginDevice(
        app.clone(),
    )));
    pc_tauri::hold(app, crate::push::of_build(app, builder).build())
}

/// What this build is. Cargo and the build script say it of the app; the core's crates have versions of their own.
pub(crate) fn about() -> AppInfo {
    AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        mdk_version: env!("MDK_VERSION").to_owned(),
        mdk_commit: env!("MDK_COMMIT").to_owned(),
    }
}

/// The core of this app, before it is built. The version it is given is this crate's, which is the app's: the core's
/// crates have versions of their own. The recovery of the connection is the process's: on Android the background
/// service may have started it already (`plugins::background::process`).
fn builder<R: Runtime>(
    app: &AppHandle<R>,
    updates: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> CoreBuilder {
    let runtime = app.state::<AppRuntime>().inner().clone();
    Core::builder(runtime, about(), pc_tauri::events(app))
        .connectivity(crate::plugins::background::process::connectivity())
        .device_folder(app.path().app_data_dir().ok())
        .cache_folder(app.path().app_cache_dir().ok())
        .update_source(updates)
        .push_relay(crate::push::server_relay_of_build())
}

#[cfg(all(feature = "updater", desktop))]
fn update_source(app: &AppHandle) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    crate::updates::plugin::source(app)
}

#[cfg(not(all(feature = "updater", desktop)))]
fn update_source<R: Runtime>(_app: &AppHandle<R>) -> Result<Arc<dyn UpdateSource>, UpdatesOff> {
    Err(UpdatesOff::NotInBuild)
}

#[cfg(test)]
mod tests {
    use pc_marmot::runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    };

    use super::*;

    #[test]
    fn app_info_names_the_app_and_mdk_versions() {
        let info = about();
        // Cargo built in the version of Cargo.toml; the release sets the same one in tauri.conf.json (scripts/version.ts).
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(Some(info.version.as_str()), conf["version"].as_str());
        assert_eq!(info.mdk_version, "0.24.0");
        assert_eq!(info.mdk_commit, "17ed88612429cab69d16886fd2660a4572bbfd75");
    }

    #[test]
    fn app_info_is_serialised_in_camel_case() {
        let json = serde_json::to_value(about()).expect("serialise");
        assert!(json.get("mdkVersion").is_some());
        assert!(json.get("mdkCommit").is_some());
    }

    /// Cargo drops a patch without failing when another version is locked; MDK v0.24.0 relies on this one for SQLCipher
    /// 4.20.0 (its Cargo.toml, RUSTSEC-2026-0502).
    #[test]
    fn sqlcipher_is_the_one_mdk_patches_in() {
        let lock = include_str!("../Cargo.lock");
        assert!(!lock.contains("[[patch.unused]]"));
        assert!(lock.contains(
            "name = \"libsqlite3-sys\"\nversion = \"0.39.1\"\nsource = \"git+https://github.com/rusqlite/rusqlite.git?rev=0f1ab7393ae5d62d44a94a5a5107c00b23d4ed58"
        ));
    }

    /// The updater compares what it finds with the app's version (the one of Cargo.toml and tauri.conf.json, as the
    /// test above holds), not with the version of the crate its code is in.
    #[test]
    fn the_updater_says_the_apps_version() {
        let app = tauri::test::mock_app();
        let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
            None,
            testing::config(Vec::new(), MemorySecretStore::default()),
        ));
        app.manage(owner);
        let core = builder(app.handle(), Err(UpdatesOff::NotInBuild)).build();
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json");
        assert_eq!(
            Some(core.updates().0.status().current_version.as_str()),
            conf["version"].as_str()
        );
    }

    /// Without the feature `updater` (as `npm run test:rust` builds), the app's source is off: not in the build.
    #[cfg(not(feature = "updater"))]
    #[test]
    fn without_the_feature_the_app_has_no_updater() {
        let app = tauri::test::mock_app();
        assert_eq!(
            update_source(app.handle()).err(),
            Some(UpdatesOff::NotInBuild)
        );
    }
}
