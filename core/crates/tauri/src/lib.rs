// SPDX-License-Identifier: AGPL-3.0-only
//! The core as Tauri has it (docs/core-split/README.md, 4.4). From the core's tables: a Tauri command for every entry,
//! whose body is the call and nothing else, and `src/backend/bindings.ts`. Beside them: a Tauri channel as a
//! subscription's sink, a Tauri event for everything the core tells, and the three schemes the web view loads
//! pictures and attachments from. Nothing here checks, converts or decides (D1): that is the core's.
//!
//! Who runs the app calls `install` on Tauri's builder and `Installed::mount_events` in its setup, builds the core
//! with `events` as what it tells, and gives the core to `hold`.

use std::sync::Arc;

use pc_domain::{Core, ports::EventSink};
use tauri::{AppHandle, Manager, Runtime, Wry};

mod bindings;
mod channel;
mod commands;
pub mod dispatch;
mod events;
mod schemes;

/// The commands and events as Tauri knows them, once `install` has run. The app keeps it for its setup.
pub struct Installed(tauri_specta::Builder<Wry>);

/// Gives Tauri the core's commands, each dispatched as `dispatch` says, and the schemes `avatar`, `sticker` and
/// `attachment`. Call it after the runtime was given to Tauri (the app's `executor::install`). Until there is a core
/// (`hold`), a command answers that there is none and a scheme "not found".
pub fn install(builder: tauri::Builder<Wry>) -> (tauri::Builder<Wry>, Installed) {
    let bindings = bindings::builder();
    let builder = builder
        .invoke_handler(dispatch::on_the_runtime(
            commands::all_commands(),
            bindings.invoke_handler(),
        ))
        .register_asynchronous_uri_scheme_protocol("avatar", schemes::avatar)
        .register_asynchronous_uri_scheme_protocol("sticker", schemes::sticker)
        .register_asynchronous_uri_scheme_protocol("attachment", schemes::attachment);
    (builder, Installed(bindings))
}

impl Installed {
    /// In the app's setup, before the core tells anything: the events need the app.
    pub fn mount_events(&self, app: &tauri::App) {
        self.0.mount_events(app);
    }
}

/// What a core of this app is built with as its `EventSink`: each thing it tells becomes the Tauri event of its name.
pub fn events<R: Runtime>(app: &AppHandle<R>) -> Arc<dyn EventSink> {
    Arc::new(events::Front(app.clone()))
}

/// Puts the core in Tauri's hands, where the commands and the schemes find it.
pub fn hold<R: Runtime>(app: &AppHandle<R>, core: Core) -> Core {
    app.manage(core.clone());
    core
}

/// A page is loading, so the one that held the subscriptions is gone. The system can do that to a web view at any time,
/// also before the core is there.
pub fn page_replaced<R: Runtime>(app: &AppHandle<R>) {
    if let Some(core) = app.try_state::<Core>() {
        core.page_replaced();
    }
}

/// The app's window got or lost the focus.
pub fn focus_changed<R: Runtime>(app: &AppHandle<R>, focused: bool) {
    if let Some(core) = app.try_state::<Core>() {
        core.focus_changed(focused);
    }
}

/// What the tests of this crate build a core with.
#[cfg(test)]
mod testing {
    use pc_domain::api::app::AppInfo;

    /// Some build: no test here reads what it says.
    pub(crate) fn about() -> AppInfo {
        AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        }
    }
}
