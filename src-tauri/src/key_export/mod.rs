// SPDX-License-Identifier: AGPL-3.0-only
//! The account key leaves the app. The rules are the core's (`pc_domain::identity::key_export`); here is the system's
//! clipboard (`clipboard`), and what the app's start and end do for them. See docs/key-export.md.

pub mod clipboard;

use tauri::{AppHandle, Manager};

/// Deletes what a share sheet may have kept when the app ended.
pub(crate) fn launch(app: &AppHandle) {
    pc_domain::identity::key_export::forget_shared_copies(&app.state::<pc_domain::Core>());
}

/// The app ends: a key it copied, and that is still there, goes with it.
pub(crate) fn exit(app: &AppHandle) {
    if let Some(core) = app.try_state::<pc_domain::Core>()
        && let Some(clipboard) = core.secret_clipboard()
    {
        clipboard.clear_now();
    }
}
