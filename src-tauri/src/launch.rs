// SPDX-License-Identifier: AGPL-3.0-only
//! The core's start in the app: `Core` is built over the runtime, its state goes into Tauri's hands too, for the
//! commands that still take each kind of state from there (docs/core-split/README.md, P2.4), and what it tells becomes
//! Tauri events. lib.rs calls `core` in its setup, and starts the core when the shell is ready.
//!
//! Here too: where a missed call and a text over the radio are shown (`ports::Notices`).

use std::sync::Arc;

#[cfg(desktop)]
use pc_domain::notify::desktop_follow;
use pc_domain::{
    Core, CoreBuilder,
    ports::{CoreEvent, EventSink, Notices, notices::NotificationUpdate},
};
use tauri::{AppHandle, Manager, Runtime};

use crate::{
    calls::{self, missed::MissedCall},
    events::tell,
    notify::radio::Receiver,
    radio::scope::RadioPortsState,
    runtime::AppRuntime,
    updates::{UpdateSource, UpdatesOff},
};

/// Builds the core over the runtime, and puts it and its state in the app's hands. The runtime has to be there.
/// Nothing of it runs until `Core::start`.
pub(crate) fn core(app: &AppHandle, radio_ports: RadioPortsState) -> Core {
    let notices = Arc::new(Shown(app.clone()));
    // The system's clipboard is the app's alone: a test's core has none, so that no test empties the user's.
    let builder = builder(app, update_source(app))
        .notices(notices)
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
    // Android's service that keeps the runtime connected while the app is away. No other system has one.
    #[cfg(target_os = "android")]
    let builder = builder.background(Arc::new(crate::plugins::background::PluginDevice(
        app.clone(),
    )));
    held(app, crate::push::of_build(app, builder).build())
}

/// The same for a test's app, with the updater given: it has none, and shows no notices.
#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn core_with<R: Runtime>(
    app: &AppHandle<R>,
    updates: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> Core {
    held(app, build(app, updates))
}

/// Puts the core and its state in the app's hands.
fn held<R: Runtime>(app: &AppHandle<R>, core: Core) -> Core {
    app.manage(core.registry().clone());
    app.manage(core.session().clone());
    app.manage(core.accounts().clone());
    app.manage(core.people().clone());
    app.manage(core.link_previews().clone());
    app.manage(core.attachments().clone());
    app.manage(core.link_requests().clone());
    app.manage(core.updates().clone());
    app.manage(core.remote_signers().clone());
    app.manage(core.clone());
    core
}

#[cfg_attr(not(test), allow(dead_code))]
fn build<R: Runtime>(
    app: &AppHandle<R>,
    updates: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> Core {
    builder(app, updates).build()
}

/// The core of this app, before it is built. The version it is given is this crate's, which is the app's: the core's
/// crates have versions of their own. The recovery of the connection is the process's: on Android the background
/// service may have started it already (`plugins::background::process`).
fn builder<R: Runtime>(
    app: &AppHandle<R>,
    updates: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> CoreBuilder {
    let runtime = app.state::<AppRuntime>().inner().clone();
    Core::builder(
        runtime,
        crate::commands::app::about(),
        Arc::new(Front(app.clone())),
    )
    .connectivity(crate::plugins::background::process::connectivity())
    .device_folder(app.path().app_data_dir().ok())
    .cache_folder(app.path().app_cache_dir().ok())
    .update_source(updates)
    .push_relay(crate::push::server_relay_of_build())
}

struct Front<R: Runtime>(AppHandle<R>);

impl<R: Runtime> EventSink for Front<R> {
    fn tell(&self, event: CoreEvent) {
        let app = &self.0;
        match event {
            CoreEvent::AccountsChanged(payload) => tell(app, payload),
            CoreEvent::AccountScopeChanged(payload) => tell(app, payload),
            CoreEvent::AccountRemoved(payload) => tell(app, payload),
            CoreEvent::DevicesChanged(payload) => tell(app, payload),
            CoreEvent::DeviceUnlinked(payload) => tell(app, payload),
            CoreEvent::GroupNoticeRaised(payload) => tell(app, payload),
            CoreEvent::GroupStateUpdated(payload) => tell(app, payload),
            CoreEvent::InviteJoined(payload) => tell(app, payload),
            CoreEvent::MessagesExpired(payload) => tell(app, payload),
            CoreEvent::AttachmentPermissionChanged(payload) => tell(app, payload),
            CoreEvent::UpdateStatusChanged(payload) => tell(app, payload),
            CoreEvent::CodeLinkChanged(payload) => tell(app, payload),
            CoreEvent::OutgoingMediaChanged(payload) => tell(app, payload),
            CoreEvent::MediaPickChosen(payload) => tell(app, payload),
            CoreEvent::ShareReceived(payload) => tell(app, payload),
            CoreEvent::DesktopNotificationDue(payload) => tell(app, *payload),
            CoreEvent::DesktopNotificationOpened(payload) => tell(app, payload),
            CoreEvent::MenuCommandChosen(payload) => tell(app, payload),
            CoreEvent::PushStatusChanged(payload) => tell(app, payload),
            CoreEvent::PushRegistrationFailed(payload) => tell(app, payload),
            CoreEvent::BackgroundConnectionChanged(payload) => tell(app, payload),
            // The page shows it as a notification (#1046), on a computer: only a computer can pair a radio.
            CoreEvent::RadioContactInRange(payload) => {
                if cfg!(desktop) {
                    tell(app, payload);
                }
            }
        }
    }
}

/// A page is loading, so the one that held the subscriptions is gone. The system can do that to a web view at any time,
/// also before the core is there.
pub(crate) fn page_replaced<R: Runtime>(app: &AppHandle<R>) {
    if let Some(core) = app.try_state::<Core>() {
        core.page_replaced();
    }
}

/// The app's window got or lost the focus.
pub(crate) fn focus_changed<R: Runtime>(app: &AppHandle<R>, focused: bool) {
    if let Some(core) = app.try_state::<Core>() {
        core.focus_changed(focused);
    }
}

/// Where the app shows the core's notices: on a phone through the plugin notify, as MDK's messages are, which shows a
/// text over the radio also on a locked Android phone while the radio's foreground service keeps the app running; on a
/// computer through the core's desktop integration (`notify::desktop_follow`).
struct Shown(AppHandle);

impl Notices for Shown {
    fn missed_call(&self, receiver: Receiver, missed: MissedCall) {
        tauri::async_runtime::spawn(missed_call(self.0.clone(), receiver, missed));
    }

    fn radio_text(&self, update: NotificationUpdate) {
        let handle = self.0.clone();
        #[cfg(desktop)]
        if let Some(core) = handle.try_state::<Core>() {
            let core = core.inner().clone();
            tauri::async_runtime::spawn(desktop_follow::radio_text(core, update));
        }
        #[cfg(not(desktop))]
        tauri::async_runtime::spawn(crate::plugins::notify::radio_text(handle, update));
    }
}

async fn missed_call(app: AppHandle, receiver: Receiver, missed: MissedCall) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let name = calls::notice::known_name(&runtime, &missed.peer_account_id_hex).await;
    #[cfg(desktop)]
    if let Some(core) = app.try_state::<Core>() {
        desktop_follow::missed_call(core.inner().clone(), receiver, missed, name).await;
    }
    #[cfg(not(desktop))]
    crate::plugins::notify::missed_call(app, receiver, missed, name).await;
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
    use super::*;
    use crate::runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    };

    /// The updater compares what it finds with the app's version (the one of Cargo.toml and tauri.conf.json, as
    /// `commands::app`'s test holds), not with the version of the crate its code is in.
    #[test]
    fn the_updater_says_the_apps_version() {
        let app = tauri::test::mock_app();
        let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
            None,
            testing::config(Vec::new(), MemorySecretStore::default()),
        ));
        app.manage(owner);
        let core = build(app.handle(), Err(UpdatesOff::NotInBuild));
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
