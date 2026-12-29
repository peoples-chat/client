// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md sections 6.2 (flow
// A), 6.3 (flow B), 6.4 and 6.6 (the approval and the device's authentication).
//! Linking by code. The commands are the core's: core/crates/domain/src/api/linking.rs. See
//! docs/device-linking-protocol.md.

pub use pc_domain::api::linking::*;

pc_domain::linking_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../linking/command_tests.rs"]
mod command_tests;
