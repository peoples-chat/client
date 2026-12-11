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

/// Set in the process [`alone`] starts: the name of the one test it runs.
const ALONE: &str = "PEOPLES_CHAT_TEST_ALONE";

/// Whether the test `name` (`module::function`) is to run its body here: when no other test shares the process.
///
/// The radio log is the process's (`radio_log::use_folder`: the lines go to the log opened last), as the app has one.
/// `cargo nextest` runs each test in a process of its own; plain `cargo test`, which `npm run test:rust` falls back to
/// where nextest is not installed (GitHub's Verify), runs every test of this binary in one process at once, and another
/// test's radio writes its commands into the log a test reads (#504: a second `SET_RADIO_TX_POWER: OK` from the settings
/// tests). Then the test runs itself again, alone, in a new process of this test binary, waits for it, and fails with its
/// output when it fails. As `radio::ble_tests::alone` in the library's tests (#501).
async fn alone(name: &str) -> bool {
    if std::env::var(ALONE).is_ok_and(|alone| alone == name)
        || std::env::var("NEXTEST_EXECUTION_MODE").is_ok_and(|mode| mode == "process-per-test")
    {
        return true;
    }
    let exe = std::env::current_exe().unwrap();
    let run = name.to_owned();
    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new(exe)
            .args([run.as_str(), "--exact", "--test-threads=1", "--nocapture"])
            .env(ALONE, &run)
            .output()
    })
    .await
    .unwrap()
    .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success() && stdout.contains("1 passed;"),
        "{name}, alone in a process of its own, failed:\n{stdout}\n{stderr}"
    );
    false
}

async fn next_event(events: &mut broadcast::Receiver<RadioEvent>) -> RadioEvent {
    tokio::time::timeout(WAIT, events.recv())
        .await
        .expect("no radio event in time")
        .expect("the radio stopped sending events")
}
