// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/mod.rs. Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! The radio fallback. See docs/radio.md.
//!
//! The radio of an account (the store, the records in a chat's state, the path a message takes, what the screens show)
//! is the crate pc-domain's `radio`, and the radio without an account pc-meshcore; this module names both again. Here is
//! what still names the rest of the app: the path of the active account (`scope`) and the notification of a text that
//! came over the radio (`notice`), until the scope and the notifier are the core's (docs/core-split/README.md, P1.9).

pub mod notice;
pub(crate) mod scope;

pub use pc_domain::radio::*;

/// Has the `log` calls of the radio write the radio log ([`radio_log::install`]): pc-meshcore's, pc-domain's, this
/// module's and those of the bridge to the phone's Bluetooth (`plugins::radio`). The app does it as it starts; tests
/// that read the log too.
pub fn install_radio_log() {
    radio_log::install(&[
        RADIO_LOG_MODULE,
        concat!(env!("CARGO_CRATE_NAME"), "::radio"),
        concat!(env!("CARGO_CRATE_NAME"), "::plugins::radio"),
    ]);
}
