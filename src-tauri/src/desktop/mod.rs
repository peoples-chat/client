// SPDX-License-Identifier: AGPL-3.0-only
//! The computer itself, for the core's desktop integration: the window, the tray, the menu bar of a Mac, the system's
//! notifications and panels, one running app that takes over links and second launches, and the login items. It is the
//! core's port `DesktopShell` (`shell::Computer`); what is shown and when, the state and the commands are the core's
//! (`pc_domain::session::desktop`, `notify::desktop`, `api::desktop`). See docs/desktop.md. A phone has none of it.

pub mod owner;
#[cfg(desktop)]
mod shell;

pub use pc_domain::{
    notify::desktop as notifications,
    session::desktop::{badge, launch_at_login, links, menu},
};
use tauri::{AppHandle, Runtime};

/// The plugins of a computer. Before anything else: a second launch must not get as far as opening the runtime.
pub(crate) fn plugins<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(desktop)]
    let builder = shell::plugins(builder);
    builder
}

/// Starts what the computer shows, once the core is in the app's hands. Nothing on a phone.
pub(crate) fn launch(app: &AppHandle) {
    #[cfg(desktop)]
    shell::launch(app);
    let _ = app;
}

/// A Mac's Dock icon was clicked: the hidden window comes back.
#[cfg(target_os = "macos")]
pub(crate) fn reopen(app: &AppHandle) {
    shell::show_main(app);
}

#[cfg(desktop)]
pub(crate) use shell::{Computer, choose_attachments};
