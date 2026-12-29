// SPDX-License-Identifier: AGPL-3.0-only
//! Linked devices. Every command but `device_link_requests` names the scope it is for, as those in groups.rs do. What MDK
//! refuses is `Runtime` with `device group refused: <reason>`. See docs/devices.md.

pub use pc_domain::api::devices::*;

pc_domain::devices_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../devices/command_tests.rs"]
mod command_tests;
