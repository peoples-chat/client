// SPDX-License-Identifier: AGPL-3.0-only
//! A computer's own integration, as far as it is rules: what the badge counts, what the menus offer, the user's
//! choices and where they are kept, launch at login, and how a saved file gets to the disk. The window, the tray, the
//! menu bar and the panels are the app's (src-tauri/src/desktop). Which notifications a computer shows is
//! `notify::desktop`. See docs/desktop.md.

pub mod badge;
pub mod launch_at_login;
pub mod menu;
pub mod preferences;
pub mod save;

pub use pc_rules::links;
