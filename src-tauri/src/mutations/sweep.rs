// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MessageRetentionSweep.swift
//! Removes expired messages while the app runs: at once whenever the runtime starts running, and then every 30 seconds,
//! for every signed-in account. MDK decides what has expired and what waits.
//!
//! This is maintenance, not something the user asked for: it holds no lease, so going to the background does not wait
//! for it, and a pass stops as soon as the runtime leaves `running`. The next start begins a new round.

use std::{
    future::Future,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use marmot_app::RetentionSweepReport;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::time::MissedTickBehavior;

use crate::{
    ipc::redact,
    runtime::{AppRuntime, Maintenance, OpenRuntime, RuntimeHost, RuntimeOwner},
};

const SWEEP_INTERVAL: Duration = Duration::from_secs(30);

/// Messages of these groups expired and are gone. MDK does not tell open windows: open those over the groups again.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MessagesExpired {
    pub account_id_hex: String,
    pub group_ids_hex: Vec<String>,
}
redact!(MessagesExpired);

/// Starts the sweeps. They end with the app.
pub(crate) fn launch(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let runtime = handle.state::<AppRuntime>().inner().clone();
        keep_sweeping(&runtime, |maintenance| {
            let handle = handle.clone();
            async move {
                for expired in sweep(&maintenance).await {
                    // The only failure is an app that is closing.
                    let _ = expired.emit(&handle);
                }
            }
        })
        .await;
    });
}

/// Runs `pass` at once each time the runtime starts running, then every 30 seconds while it runs. A pass is handed the
/// runtime it runs on, and ends early when that stops. Runs as long as the app does.
async fn keep_sweeping<H, F, P>(owner: &RuntimeOwner<H>, mut pass: P)
where
    H: RuntimeHost,
    F: Future<Output = ()>,
    P: FnMut(Maintenance<H::Runtime>) -> F,
{
    let mut states = owner.subscribe();
    loop {
        states.mark_unchanged();
        let Some(maintenance) = owner.maintenance() else {
            if states.changed().await.is_err() {
                return;
            }
            continue;
        };
        let mut ticks = tokio::time::interval(SWEEP_INTERVAL);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                biased;
                () = maintenance.stopped() => break,
                _ = ticks.tick() => {}
            }
            pass(maintenance.clone()).await;
        }
    }
}

/// One pass over the runtime that runs now, and what it removed; nothing while it does not run. See [`sweep`].
#[cfg(test)]
pub(crate) async fn sweep_accounts(runtime: &AppRuntime) -> Vec<MessagesExpired> {
    match runtime.maintenance() {
        Some(maintenance) => sweep(&maintenance).await,
        None => Vec::new(),
    }
}

/// One pass, and what it removed. An account that fails does not stop the others: the next pass tries again. When the
/// runtime stops running meanwhile, the pass ends at once with what it removed so far.
async fn sweep(maintenance: &Maintenance<OpenRuntime>) -> Vec<MessagesExpired> {
    let mut expired = Vec::new();
    let accounts = maintenance.runtime.accounts().clone();
    let listed = tokio::task::spawn_blocking(move || accounts.managed_accounts());
    let Some(Ok(Ok(accounts))) = maintenance.run(listed).await else {
        return expired;
    };
    for account in accounts.into_iter().filter(|account| !account.signed_out) {
        let swept = maintenance
            .runtime
            .sweep_expired_retention(&account.label, now_ms());
        let Some(swept) = maintenance.run(swept).await else {
            break;
        };
        let group_ids_hex = swept.map(pruned_groups).unwrap_or_default();
        if !group_ids_hex.is_empty() {
            expired.push(MessagesExpired {
                account_id_hex: account.account_id_hex,
                group_ids_hex,
            });
        }
    }
    expired
}

fn pruned_groups(report: RetentionSweepReport) -> Vec<String> {
    report
        .groups
        .into_iter()
        .filter(|group| group.pruned_messages > 0 || !group.media_ciphertext_sha256.is_empty())
        .map(|group| group.group_id_hex)
        .collect()
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|now| u64::try_from(now.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use std::sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    };

    use marmot_app::{RetentionSweepGroupOutcome, RetentionSweepStatus};
    use tokio::{sync::Mutex, time::Instant};

    use super::*;
    use crate::runtime::{RuntimeError, RuntimePhase};

    /// Opens runtimes numbered from 1.
    #[derive(Default)]
    struct Host(AtomicU32);

    impl RuntimeHost for Host {
        type Runtime = u32;

        async fn open(&self) -> Result<u32, RuntimeError> {
            Ok(self.0.fetch_add(1, Ordering::SeqCst) + 1)
        }

        async fn start(&self, _: &u32) -> Result<(), RuntimeError> {
            Ok(())
        }

        async fn close(&self, _: u32) {}
    }

    /// Lets every other task run until it waits.
    async fn settle() {
        for _ in 0..50 {
            tokio::task::yield_now().await;
        }
    }

    /// Each pass's runtime, and when it began.
    type Passes = Arc<std::sync::Mutex<Vec<(u32, Duration)>>>;

    /// Sweeps in the background; each pass records its runtime and the time, then waits on `hold` while it runs.
    fn sweeping(
        owner: &RuntimeOwner<Host>,
        hold: Arc<Mutex<()>>,
    ) -> (Passes, tokio::task::JoinHandle<()>) {
        let passes = Passes::default();
        let (owner, recorded, begun) = (owner.clone(), passes.clone(), Instant::now());
        let task = tokio::spawn(async move {
            keep_sweeping(&owner, |maintenance| {
                let (recorded, hold) = (recorded.clone(), hold.clone());
                async move {
                    recorded
                        .lock()
                        .unwrap()
                        .push((*maintenance, begun.elapsed()));
                    maintenance.run(async { drop(hold.lock().await) }).await;
                }
            })
            .await;
        });
        (passes, task)
    }

    #[tokio::test(start_paused = true)]
    async fn a_pass_runs_when_the_runtime_starts_and_then_every_30_seconds() {
        let owner = RuntimeOwner::new(Host::default());
        let (passes, sweeper) = sweeping(&owner, Arc::default());
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(passes.lock().unwrap().is_empty());
        owner.start().await.expect("start");
        tokio::time::sleep(Duration::from_secs(61)).await;
        let secs = |secs| Duration::from_secs(secs);
        assert_eq!(
            *passes.lock().unwrap(),
            [(1, secs(5)), (1, secs(35)), (1, secs(65))]
        );
        sweeper.abort();
    }

    #[tokio::test(start_paused = true)]
    async fn a_pass_under_way_neither_holds_up_the_background_nor_outlives_its_runtime() {
        let owner = RuntimeOwner::new(Host::default());
        owner.start().await.expect("start");
        let hold = Arc::new(Mutex::new(()));
        let held = hold.clone().lock_owned().await;
        let (passes, sweeper) = sweeping(&owner, hold);
        settle().await;
        assert_eq!(passes.lock().unwrap().len(), 1);

        // The pass never ends by itself, and the suspension does not wait for it.
        let begun = Instant::now();
        owner.suspend().await;
        assert_eq!(begun.elapsed(), Duration::ZERO);
        assert_eq!(owner.state().phase, RuntimePhase::Suspended);
        // No pass while the app is in the background.
        tokio::time::sleep(Duration::from_secs(90)).await;
        assert_eq!(passes.lock().unwrap().len(), 1);

        // Back in the foreground, a new round begins at once on the new runtime.
        drop(held);
        owner.resume().await.expect("resume");
        settle().await;
        let last = passes.lock().unwrap().last().copied();
        assert_eq!(last, Some((2, Duration::from_secs(90))));
        assert_eq!(passes.lock().unwrap().len(), 2);
        sweeper.abort();
    }

    #[test]
    fn groups_that_lost_messages_or_files_are_told_and_not_those_that_wait() {
        let group =
            |name: &str, status, pruned_messages, files: &[&str]| RetentionSweepGroupOutcome {
                group_id_hex: name.to_owned(),
                status,
                pruned_messages,
                secrets_deleted: 0,
                media_ciphertext_sha256: files.iter().map(|file| (*file).to_owned()).collect(),
                failure_kind: None,
            };
        let groups = vec![
            group("messages", RetentionSweepStatus::Pruned, 1, &[]),
            group("files", RetentionSweepStatus::Pruned, 0, &["hash"]),
            group("waits", RetentionSweepStatus::DeferredUnread, 0, &[]),
            group("failed", RetentionSweepStatus::Failed, 0, &[]),
        ];
        assert_eq!(
            pruned_groups(RetentionSweepReport { groups }),
            ["messages", "files"]
        );
    }
}
