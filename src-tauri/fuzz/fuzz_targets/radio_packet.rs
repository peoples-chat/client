// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/fuzz/fuzz_targets/radio_packet.rs. Brian allowed
// taking the radio code from main (2026-12-03). White Noise has no radio.
//! Whatever arrives over the air must be refused or opened, never panic. This feeds arbitrary input to the radio
//! format's decoder, as raw packets and as MeshCore text messages, and checks that a packet that opens seals back to the
//! same bytes (`radio::format::fuzz::check`, which the app's tests also run on the seeds).
//!
//! The keys are those of the format's test vectors, so the seeds in `seeds/radio_packet` open, and their mutations reach
//! every check after the header.

#![no_main]

use libfuzzer_sys::fuzz_target;
use peoples_chat_lib::radio::format::fuzz;

fuzz_target!(|data: &[u8]| {
    fuzz::check(data);
});
