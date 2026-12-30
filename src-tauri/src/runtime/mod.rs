// SPDX-License-Identifier: AGPL-3.0-only
//! The one `marmot-app` runtime in the app. How it is configured, opened, started, suspended and closed is the crate
//! pc-marmot's (`runtime` there); what needs Tauri is here: the launch. See docs/runtime.md.

pub(crate) mod launch;
