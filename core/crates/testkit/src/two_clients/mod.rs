// SPDX-License-Identifier: AGPL-3.0-only
// Translated from mdk/crates/marmot-uniffi/tests/native_host_smoke.swift
//! The two-client test harness: see docs/two-client-tests.md.

mod client;
mod relay;

use std::{future::Future, sync::Arc, time::Duration};

use cgka_traits::GroupId;
use tokio::{
    sync::{
        Notify, Semaphore,
        broadcast::{self, error::RecvError},
    },
    task::JoinHandle,
    time::{Instant, sleep, timeout, timeout_at},
};

pub use client::Client;
/// An event as the relay stores it ([`TestRelay::events`]).
pub use nostr_relay_builder::prelude::Event as RelayEvent;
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

/// How often [`until`] looks again without being woken: for what changes without being announced, such as a fake radio's
/// contact list. Everything the app announces wakes it at once.
pub const LOOK_AGAIN: Duration = Duration::from_secs(1);

/// What the app announces, as one signal that a state may have changed: MDK's events of the clients added with
/// [`Wake::app`], and any broadcast channel added with [`Wake::channel`] (a radio's events, a radio path's updates).
/// A channel that lags still wakes: the state is looked at, not the events.
#[derive(Default)]
pub struct Wake {
    changed: Arc<Notify>,
    followers: Vec<JoinHandle<()>>,
}

impl Wake {
    /// Wakes on each of MDK's events of `client`.
    pub fn app(mut self, client: &Client) -> Self {
        let mut events = client.lease().runtime.subscribe_events();
        let changed = Arc::clone(&self.changed);
        self.followers.push(tokio::spawn(async move {
            while events.recv().await.is_some() {
                changed.notify_waiters();
            }
        }));
        self
    }

    /// Wakes on each message of `channel`.
    pub fn channel<T: Clone + Send + 'static>(
        mut self,
        mut channel: broadcast::Receiver<T>,
    ) -> Self {
        let changed = Arc::clone(&self.changed);
        self.followers.push(tokio::spawn(async move {
            loop {
                match channel.recv().await {
                    Ok(_) | Err(RecvError::Lagged(_)) => changed.notify_waiters(),
                    Err(RecvError::Closed) => return,
                }
            }
        }));
        self
    }
}

impl Drop for Wake {
    fn drop(&mut self) {
        for follower in &self.followers {
            follower.abort();
        }
    }
}

/// Waits until `ready` gives something, looking each time `wake` tells that something changed, and every [`LOOK_AGAIN`].
/// [`STAGE_DEADLINE`] is only a safety net for what never comes: then it fails, naming the `stage`.
pub async fn until<T>(stage: &str, wake: &Wake, mut ready: impl AsyncFnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + STAGE_DEADLINE;
    loop {
        // Listening before looking: a change while `ready` looks wakes the next wait.
        let changed = wake.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        if let Some(found) = ready().await {
            return found;
        }
        assert!(
            Instant::now() < deadline,
            "never came: {stage} (nothing the app announced in {STAGE_DEADLINE:?} brought it)"
        );
        let _ = timeout_at(deadline.min(Instant::now() + LOOK_AGAIN), changed).await;
    }
}

/// [`until`] for a state that is read without waiting: its future can be spawned on any thread.
pub async fn until_true(stage: &str, wake: &Wake, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + STAGE_DEADLINE;
    loop {
        let changed = wake.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        if ready() {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "never came: {stage} (nothing the app announced in {STAGE_DEADLINE:?} brought it)"
        );
        let _ = timeout_at(deadline.min(Instant::now() + LOOK_AGAIN), changed).await;
    }
}

/// Alice's group with Bob, who has accepted.
pub async fn group_of_two(alice: &Client, bob: &Client) -> GroupId {
    let group = alice.create_group("Two clients", &[bob]).await;
    bob.accept_invite(&group).await;
    group
}
