// SPDX-License-Identifier: AGPL-3.0-only
//! The core's start in the app: `Core` is built over the runtime, its state goes into Tauri's hands too, for the
//! commands that still take each kind of state from there (docs/core-split/README.md, P2.4), and what it tells becomes
//! Tauri events. lib.rs calls `core` in its setup, and starts the core when the shell is ready.
//!
//! Here too, until they are ports (P2.2): where a missed call and a text over the radio are shown.

use std::sync::Arc;

use pc_domain::{
    Core,
    ports::{CoreEvent, EventSink},
};
use tauri::{AppHandle, Manager, Runtime};

use crate::{
    calls::{self, missed::MissedCall},
    events::tell,
    notify::radio::Receiver,
    radio,
    runtime::AppRuntime,
    updates::{UpdateSource, UpdatesOff},
};

/// Builds the core over the runtime, and puts it and its state in the app's hands. The runtime has to be there.
/// Nothing of it runs until `Core::start`.
pub(crate) fn core(app: &AppHandle) -> Core {
    core_with(app, update_source(app))
}

/// The same, with the updater given: a test's app has none.
pub(crate) fn core_with<R: Runtime>(
    app: &AppHandle<R>,
    updates: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> Core {
    let core = build(app, updates);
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

/// The core of this app. The version it is given is this crate's, which is the app's: the core's crates have versions
/// of their own.
fn build<R: Runtime>(
    app: &AppHandle<R>,
    updates: Result<Arc<dyn UpdateSource>, UpdatesOff>,
) -> Core {
    let runtime = app.state::<AppRuntime>().inner().clone();
    Core::builder(
        runtime,
        crate::commands::app::about(),
        Arc::new(Front(app.clone())),
    )
    .device_folder(app.path().app_data_dir().ok())
    .update_source(updates)
    .build()
}

/// Gives each thing the core tells its Tauri event.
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

/// From now on the missed calls of every account are notified. Before any account's calls start.
pub(crate) fn missed_calls(app: &AppHandle) {
    let handle = app.clone();
    calls::notice::on_missed_call(move |receiver, missed| {
        tauri::async_runtime::spawn(missed_call(handle.clone(), receiver, missed));
    });
}

async fn missed_call(app: AppHandle, receiver: Receiver, missed: MissedCall) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let name = calls::notice::known_name(&runtime, &missed.peer_account_id_hex).await;
    #[cfg(desktop)]
    crate::desktop::missed_call(app, receiver, missed, name).await;
    #[cfg(not(desktop))]
    crate::plugins::notify::missed_call(app, receiver, missed, name).await;
}

/// From now on a text that comes over the radio is notified (#1047): on a phone through the plugin notify, as MDK's
/// messages are, which shows it also on a locked Android phone while the radio's foreground service keeps the app
/// running; on a computer through the desktop integration. Every platform: the path is the same on each.
pub(crate) fn radio_texts(app: &AppHandle) {
    let handle = app.clone();
    radio::notice::on_text(move |update| {
        #[cfg(desktop)]
        tauri::async_runtime::spawn(crate::desktop::radio_text(handle.clone(), update));
        #[cfg(not(desktop))]
        tauri::async_runtime::spawn(crate::plugins::notify::radio_text(handle.clone(), update));
    });
}

/// From now on the page is told of a contact that came within radio range. Called on a computer only: a phone can't
/// pair a radio yet (P21).
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) fn radio_contacts(app: &AppHandle) {
    let handle = app.clone();
    radio::notice::on_contact_in_range(move |arrival| tell(&handle, arrival));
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
