// SPDX-License-Identifier: AGPL-3.0-only
//! What the app is to MDK, and nothing of an area: the error every command answers with and MDK's errors turned into it
//! (`error`), ids and references as the front end sends them (`ids`), what several areas put on the wire (`wire`), the
//! owner of the one `marmot-app` runtime and our deployment (`runtime`), the Tokio runtime it all runs on (`executor`)
//! and live data for the front end (`subscriptions`). It names MDK and no Tauri (docs/core-split/README.md, 4.2).

pub mod error;
pub mod executor;
pub mod ids;
pub mod runtime;
pub mod subscriptions;
pub mod wire;
