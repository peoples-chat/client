// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/MessageRetentionSweep.swift
//! Removes expired messages while the app runs: at once and then every 30 seconds, for every signed-in account. MDK decides
//! what has expired and what waits.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use marmot_app::RetentionSweepReport;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::time::MissedTickBehavior;

use crate::{ipc::redact, runtime::AppRuntime};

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
        let mut ticks = tokio::time::interval(SWEEP_INTERVAL);
        ticks.set_missed_tick_behavior(MissedTickBehavior::Delay);
        loop {
            ticks.tick().await;
            for expired in sweep_accounts(&runtime).await {
                // The only failure is an app that is closing.
                let _ = expired.emit(&handle);
            }
        }
    });
}

/// One pass, and what it removed. It does nothing while the runtime is not running, and an account that fails does not stop
/// the others: the next pass tries again.
pub(crate) async fn sweep_accounts(runtime: &AppRuntime) -> Vec<MessagesExpired> {
    let mut expired = Vec::new();
    let Ok(lease) = runtime.lease() else {
        return expired;
    };
    let accounts = lease.runtime.accounts().clone();
    let listed = tokio::task::spawn_blocking(move || accounts.managed_accounts()).await;
    let Ok(Ok(accounts)) = listed else {
        return expired;
    };
    for account in accounts.into_iter().filter(|account| !account.signed_out) {
        let swept = lease
            .runtime
            .sweep_expired_retention(&account.label, now_ms());
        let group_ids_hex = swept.await.map(pruned_groups).unwrap_or_default();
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
    use marmot_app::{RetentionSweepGroupOutcome, RetentionSweepStatus};

    use super::*;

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
