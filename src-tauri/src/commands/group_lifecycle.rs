// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (leaving, local deletion, ending,
// advisories, deliveries, recovery, quarantine).
//! Leaving, ending and recovering groups. Every command names the scope it is for, as those in groups.rs do. A group whose
//! syncing stopped gets another attempt from `retry_group_convergence` in mutations.rs. See docs/group-lifecycle.md.

use tauri::State;

use super::groups::Asked;
use crate::{
    chats::DisbandRequest,
    groups::{
        GroupMutationResult,
        lifecycle::{
            GroupChangeNotDelivered, GroupCommitDelivery, GroupPendingCommit, GroupRecoveryStatus,
            QuarantinedGroup, rules as lifecycle_rules,
        },
        rules,
    },
    ids::group_id_from_hex,
    ipc::U64Text,
    messages::SendSummary,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// Asks to leave. An admin may have to step down first (`AdminCannotSelfRemove`). The request outlives the app: when this
/// fails, read the group before another attempt.
#[tauri::command]
#[specta::specta]
pub async fn leave_group(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked
        .check(&group_id, lifecycle_rules::ensure_can_request_leave)
        .await?;
    let summary = asked
        .lease
        .runtime
        .leave_group(asked.account(), &group_id)
        .await?;
    Ok(summary.into())
}

/// Takes back a leave that cannot finish because the account is the last admin, on this device only. `LeaveNotBlocked`
/// in any other state.
#[tauri::command]
#[specta::specta]
pub async fn cancel_leave(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let cancelled = asked.lease.runtime.cancel_leave(asked.account(), &group_id);
    Ok(cancelled.await?)
}

/// Removes everything of a group from this device without leaving it: messages, and what it needs to take part. Only an
/// invitation made later brings it back. False: it was forgotten already. Close its windows first.
#[tauri::command]
#[specta::specta]
pub async fn forget_group_local(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let forgotten = asked
        .lease
        .runtime
        .forget_group_local(asked.account(), &group_id);
    Ok(forgotten.await?)
}

/// Removes a group's messages and its row from this device without leaving it. What comes for the group later can bring
/// the row back. False: there was nothing. Close its windows first.
#[tauri::command]
#[specta::specta]
pub async fn delete_group_local(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let deleted = asked
        .lease
        .runtime
        .delete_group_local(asked.account(), &group_id);
    Ok(deleted.await?)
}

/// Makes a group one that can be ended.
#[tauri::command]
#[specta::specta]
pub async fn enable_group_disbanding(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked.check(&group_id, rules::ensure_group_admin).await?;
    let summary = asked
        .lease
        .runtime
        .enable_group_disbanding(asked.account(), &group_id)
        .await?;
    asked.changed(&group_id, summary).await
}

/// Ends a group for everybody, for good. The answer says that it was asked for: the group's state says when it has ended.
#[tauri::command]
#[specta::specta]
pub async fn disband_group(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DisbandRequest, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked.check(&group_id, rules::ensure_group_admin).await?;
    let request = asked
        .lease
        .runtime
        .disband_group(asked.account(), &group_id)
        .await?;
    Ok(request.into())
}

/// Removes the record of a request to end the group that failed. False: there was none.
#[tauri::command]
#[specta::specta]
pub async fn acknowledge_disband_failure(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let cleared = asked
        .lease
        .runtime
        .acknowledge_disband_failure(asked.account(), &group_id);
    Ok(cleared.await?)
}

/// After `GroupCatchingUp`, when the user accepts that the change can split the group: admits one attempt, also one that
/// fails. False: the group is not catching up.
#[tauri::command]
#[specta::specta]
pub async fn acknowledge_group_catching_up(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let admitted = asked
        .lease
        .runtime
        .acknowledge_group_catching_up(asked.account(), &group_id);
    Ok(admitted.await?)
}

/// After `GroupCommitUndelivered`, when the user accepts that some members may not follow: admits one attempt, and
/// dismisses every relay's refusal for good. False: there was nothing owed or refused.
#[tauri::command]
#[specta::specta]
pub async fn acknowledge_group_commit_undelivered(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let admitted = asked
        .lease
        .runtime
        .acknowledge_group_commit_undelivered(asked.account(), &group_id);
    Ok(admitted.await?)
}

/// The account's change that not every relay of the group has: the oldest that one refused, or else that one is owed.
/// No event says when it arrived: ask again while it is shown.
#[tauri::command]
#[specta::specta]
pub async fn group_commit_delivery(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<GroupCommitDelivery>, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let delivery = asked
        .lease
        .runtime
        .group_commit_delivery(asked.account(), &group_id)
        .await?;
    let group_id_hex = hex::encode(group_id.as_slice());
    Ok(delivery.map(|delivery| GroupCommitDelivery::new(group_id_hex, delivery)))
}

/// The account's changes that were given up, oldest first, each until it is acknowledged.
#[tauri::command]
#[specta::specta]
pub async fn group_changes_not_delivered(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<GroupChangeNotDelivered>, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let changes = asked
        .lease
        .runtime
        .group_changes_not_delivered(asked.account(), &group_id)
        .await?;
    Ok(changes.into_iter().map(Into::into).collect())
}

/// The group's change that is not confirmed yet. No event says when it is: ask again while it is shown.
#[tauri::command]
#[specta::specta]
pub async fn group_pending_commit(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<GroupPendingCommit>, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let pending = asked
        .lease
        .runtime
        .group_pending_commit(asked.account(), &group_id)
        .await?;
    let group_id_hex = hex::encode(group_id.as_slice());
    Ok(pending.map(|commit| GroupPendingCommit::new(group_id_hex, commit)))
}

/// Removes one of the changes that were given up, once the user has seen it. False: there is no such one.
#[tauri::command]
#[specta::specta]
pub async fn acknowledge_change_not_delivered(
    scope_id: U64Text,
    group_id_hex: String,
    commit_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let removed = asked.lease.runtime.acknowledge_change_not_delivered(
        asked.account(),
        &group_id,
        &commit_id_hex,
    );
    Ok(removed.await?)
}

/// Whether the group could be brought back in step, and the invitations to replace this device's copy. Read it again
/// after `groupStateUpdated`.
#[tauri::command]
#[specta::specta]
pub async fn group_recovery_status(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupRecoveryStatus, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let status = asked
        .lease
        .runtime
        .group_recovery_status(asked.account(), &group_id)
        .await?;
    Ok(status.into())
}

/// Replaces this device's copy of the group by the invited one, which the user agreed to having seen who invites. Takes
/// the offer's id and token as they were shown.
#[tauri::command]
#[specta::specta]
pub async fn confirm_group_rejoin(
    scope_id: U64Text,
    welcome_id_hex: String,
    local_state_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupRecoveryStatus, OpenError> {
    let welcome_id =
        cgka_traits::MessageId::new(lifecycle_rules::welcome_id_bytes(&welcome_id_hex)?);
    let token = lifecycle_rules::rejoin_token_bytes(&local_state_token)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let status = asked
        .lease
        .runtime
        .confirm_group_rejoin(asked.account(), &welcome_id, &token)
        .await?;
    Ok(status.into())
}

#[tauri::command]
#[specta::specta]
pub async fn decline_group_rejoin(
    scope_id: U64Text,
    welcome_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let welcome_id =
        cgka_traits::MessageId::new(lifecycle_rules::welcome_id_bytes(&welcome_id_hex)?);
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let declined = asked
        .lease
        .runtime
        .decline_group_rejoin(asked.account(), &welcome_id);
    Ok(declined.await?)
}

/// The stored groups that could not be opened.
#[tauri::command]
#[specta::specta]
pub async fn quarantined_groups(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<QuarantinedGroup>, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let groups = asked
        .lease
        .runtime
        .quarantined_groups(asked.account())
        .await?;
    Ok(groups.into_iter().map(Into::into).collect())
}

/// Tries to open one of them again, which destroys nothing. True: it is a chat again. `UnknownGroup`: it is not one of them.
#[tauri::command]
#[specta::specta]
pub async fn retry_hydrate_quarantined_group(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let recovered = asked
        .lease
        .runtime
        .retry_hydrate_quarantined_group(asked.account(), &group_id);
    Ok(recovered.await?)
}

area_commands!($ group_lifecycle [
    leave_group,
    cancel_leave,
    forget_group_local,
    delete_group_local,
    enable_group_disbanding,
    disband_group,
    acknowledge_disband_failure,
    acknowledge_group_catching_up,
    acknowledge_group_commit_undelivered,
    group_commit_delivery,
    group_changes_not_delivered,
    group_pending_commit,
    acknowledge_change_not_delivered,
    group_recovery_status,
    confirm_group_rejoin,
    decline_group_rejoin,
    quarantined_groups,
    retry_hydrate_quarantined_group,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../groups/lifecycle/command_tests.rs"]
mod command_tests;
