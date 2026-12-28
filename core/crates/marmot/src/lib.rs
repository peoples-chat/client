// SPDX-License-Identifier: AGPL-3.0-only
//! What the app is to MDK, and nothing of an area: the error every command answers with and MDK's errors turned into it
//! (`error`), ids and references as the front end sends them (`ids`), and what several areas put on the wire (`wire`).
//! It names MDK and no Tauri (docs/core-split/README.md, 4.2).

pub mod error;
pub mod ids;
pub mod wire;
