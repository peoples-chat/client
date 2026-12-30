// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/mod.rs. Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! Radio transports: the meshes the app talks to through a paired radio. See docs/radio.md.
//!
//! Each mesh is a separate transport behind [`Radio`]. Radios of different meshes can't talk to
//! each other, and a radio runs one mesh at a time, so a user with two meshes pairs two radios.
//! MeshCore comes first ([`MeshCoreRadio`], through meshcore-rs); Meshtastic follows later.
//! [`MockMesh`] puts mock radios behind the same interface, for tests and for interface work
//! without hardware.
//!
//! Connecting is specific to a mesh and a link (USB serial, Bluetooth), so each implementation
//! has its own constructors; everything after that goes through [`Radio`]. [`RadioPorts`] finds
//! and opens radios plugged in over USB, for pairing. Public keys are hex strings.
//!
//! Nothing here changes a radio's firmware. The app reads its frequency, preset and power, and writes
//! the radio's contacts; it changes the settings only when the person asks ([`Radio::set_settings`],
//! [`settings`], #486).
//!
//! What travels over a radio is a packet of [`format`] v0, sealed with the sender's radio key ([`keys`]). The
//! [`RadioStore`] keeps the keys, their counters and the messages that travelled by radio, encrypted, in the account's
//! folder; the [`RadioInbox`] decides which packets to accept. The keys travel in each member's [`RadioRecord`] in the
//! direct chat's state, which [`RadioRecords`] writes and reads.

pub mod background;
#[cfg(test)]
mod ble_tests;
#[cfg(test)]
mod cable_tests;
#[cfg(test)]
mod collect_tests;
#[cfg(any(test, feature = "test-support"))]
#[doc(hidden)]
pub mod fake_state;
mod inbox;
pub mod notice;
#[cfg(test)]
mod on_air_tests;
pub mod overlay;
mod path;
mod records;
pub mod scope;
pub mod settings_view;
mod store;
pub mod view;

pub use self::inbox::{
    ChatKeys, InboxKey, REPLAY_WINDOW, RadioInbox, ReceiveError, ReceivedText, Refusal,
    receive_text_message,
};
pub use self::path::{
    ApplyOutcome, ApplyProblem, Battery, CONFIRM_MARGIN, Carrying, ChatReach, Connection,
    ContactInRange, HEARD_RECENTLY_MS, HeardContact, InRange, KnownMessage, OUT_OF_RANGE_AFTER_MS,
    RADIO_RETRIES, REACH_REFRESH, RadioChannelProblem, RadioPairingProblem, RadioPath, RadioStatus,
    RadioUpdate, RelaysBack, SendPath, StatusRadio, TextReceived, came_within_range, follow_relays,
};
pub use self::records::{
    ChatState, ChatStateError, ContactsByMesh, MdkChatState, RECORD_REFRESH, RadioRecords,
    chat_to_sync, follow,
};
pub use self::store::{
    AIRTIME_WINDOW_MS, AccountSecret, Arrival, CHANNEL_HISTORY, ChannelMessage, ContactKey,
    ContactRadio, KEEP_TRANSMISSIONS_MS, LoadedContact, Members, OLD_KEY_GRACE_MS, OwnKey,
    OwnRecord, Pairing, RadioMessage, RadioStore, STORE_FILE, SendingKey, StoreError, Transmission,
    TransmissionReason, account_secret,
};

// The radio without an account is the crate pc-meshcore (docs/core-split/README.md, phase 1): the transports, the packet
// format, the keys, the record, reach, the settings and the log. Its names are this module's too, so the rest of the app
// and the files here name them as before.
pub use pc_meshcore::*;

/// The module of this crate whose `log` calls are the radio's.
pub const RADIO_LOG_MODULE: &str = concat!(env!("CARGO_CRATE_NAME"), "::radio");

/// Has the `log` calls of the radio write the radio log ([`radio_log::install`]): pc-meshcore's and this module's. The
/// app has its own, which adds its modules; tests that read the log call this.
pub fn install_radio_log() {
    radio_log::install(&[RADIO_LOG_MODULE]);
}
