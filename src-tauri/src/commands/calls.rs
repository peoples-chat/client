// SPDX-License-Identifier: AGPL-3.0-only
// Translated from Pika (MIT) at dd226e2: rust/src/core/call_control.rs (handle_start_call_action, handle_accept_call_action,
// handle_reject_call_action, handle_end_call_action) and the call state Pika's apps follow. White Noise has no calls.
//! Calls of the active account. Every command names the scope it is for. See docs/calls.md.

pub use pc_domain::api::calls::*;

pc_domain::calls_api!(table_commands $);

#[cfg(test)]
#[path = "../calls/command_tests.rs"]
mod command_tests;
