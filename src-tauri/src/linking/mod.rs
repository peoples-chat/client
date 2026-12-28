// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Built from docs/device-linking-protocol.md.
//! The handover of the account key to a new device, for an account: [`device`] drives the protocol, which is the crate
//! pc-linking (docs/core-split/README.md, phase 1): the QR code, the key schedule, sealed frames, limits, the two flows
//! and a session over the app's relays. Its names are this module's too. See docs/device-linking-protocol.md, which is
//! the source of truth.

pub mod device;

#[cfg(test)]
mod relays_tests;

pub use pc_linking::*;
