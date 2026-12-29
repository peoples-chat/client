// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift (what the system answers) and
// whitenoise-android's ui/ChatLinkRoute.kt (accountsHoldingChat)
//! The phone's system: authentication, screen privacy, the camera's permission, opened links. The commands are the
//! core's (core/crates/domain/src/api/phone.rs); what they ask of the system is plugins/phone.rs. See
//! plugins/phone/README.md.

pub use pc_domain::api::phone::*;

pc_domain::phone_api!(table_commands $);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../plugins/phone_tests.rs"]
mod tests;
