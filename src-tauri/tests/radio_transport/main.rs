// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio.rs, core/tests/issue_132_radio_over_tcp.rs,
// core/tests/issue_35_radio_contacts.rs, core/tests/issue_135_ble_link.rs and fake-radio/tests/. Brian allowed taking the
// radio code from main (2026-12-03). White Noise has no radio.
//! The radio transport (#1026, docs/radio.md): the `Radio` trait over mock radios on a mock mesh and mock ports, and
//! `MeshCoreRadio` over meshcore-rs against fake companion radios, in memory and over TCP; and packets of format v0
//! between two accounts' radio stores through the inbox (#1027). No hardware.

mod fake_radio;
mod meshcore;
mod mock;
mod packets;

use std::time::Duration;

use peoples_chat_lib::radio::RadioEvent;
use tokio::sync::broadcast;

/// Long enough for a slow machine; only a failure waits this long.
const WAIT: Duration = Duration::from_secs(10);

async fn next_event(events: &mut broadcast::Receiver<RadioEvent>) -> RadioEvent {
    tokio::time::timeout(WAIT, events.recv())
        .await
        .expect("no radio event in time")
        .expect("the radio stopped sending events")
}
