// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/tests/native_host_smoke.swift
//! The two-client test harness: see docs/two-client-tests.md.

// Each test binary uses its own part.
#![allow(dead_code, unused_imports)]

mod client;
mod relay;

use std::{future::Future, time::Duration};

use cgka_traits::GroupId;
use tokio::{
    sync::Semaphore,
    time::{Instant, sleep, timeout},
};

pub use client::Client;
pub use relay::TestRelay;

/// Twice what MDK's recipe waits: several builds and test runs share a machine here.
pub const STAGE_DEADLINE: Duration = Duration::from_secs(60);
pub const POLL_INTERVAL: Duration = Duration::from_millis(20);
const SCENARIO_DEADLINE: Duration = Duration::from_secs(180);

/// One at a time in a process: measured, 12 scenarios take 40 s after one another and over 120 s four at a time, close to
/// the deadlines. With `cargo nextest` each is its own process, and src-tauri/.config/nextest.toml says how many run.
static TURNS: Semaphore = Semaphore::const_new(1);

/// Runs a whole test when it is its turn, with an end to a call that never returns.
pub async fn scenario(test: impl Future<Output = ()>) {
    storage_sqlite::relax_storage_for_test_process();
    let _turn = TURNS.acquire().await.expect("a turn");
    timeout(SCENARIO_DEADLINE, test)
        .await
        .expect("the test ends in time");
}

/// Polls a state until it is true: neither a returned call nor a pause proves that a message arrived.
pub async fn wait_until(stage: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + STAGE_DEADLINE;
    while !ready() {
        assert!(Instant::now() < deadline, "timed out: {stage}");
        sleep(POLL_INTERVAL).await;
    }
}

/// Alice's group with Bob, who has accepted.
pub async fn group_of_two(alice: &Client, bob: &Client) -> GroupId {
    let group = alice.create_group("Two clients", &[bob]).await;
    bob.accept_invite(&group).await;
    group
}
