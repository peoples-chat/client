// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (leaving, local deletion, ending,
// advisories, deliveries, recovery, quarantine).
//! Leaving, ending and recovering groups. Every command names the scope it is for, as those in groups.rs do. A group whose
//! syncing stopped gets another attempt from `retry_group_convergence` in mutations.rs. See docs/group-lifecycle.md.

use super::groups::Asked;
use crate::{
    Core,
    groups::{lifecycle::rules as lifecycle_rules, rules},
    ids::group_id_from_hex,
};
pub use crate::{
    chats::list::DisbandRequest,
    groups::{
        GroupMutationResult,
        lifecycle::{
            GroupChangeNotDelivered, GroupCommitDelivery, GroupPendingCommit, GroupRecoveryStatus,
            QuarantinedGroup,
        },
    },
    ipc::U64Text,
    messages::SendSummary,
    subscriptions::OpenError,
};

crate::api! { $ group_lifecycle as group_lifecycle_api;
    /// Asks to leave. An admin may have to step down first (`AdminCannotSelfRemove`). The request outlives the app: when this
    /// fails, read the group before another attempt.
    async fn leave_group(core, scope_id: U64Text, group_id_hex: String) -> Result<SendSummary, OpenError>;

    /// Takes back a leave that cannot finish because the account is the last admin, on this device only. `LeaveNotBlocked`
    /// in any other state.
    async fn cancel_leave(core, scope_id: U64Text, group_id_hex: String) -> Result<(), OpenError>;

    /// Removes everything of a group from this device without leaving it: messages, and what it needs to take part. Only an
    /// invitation made later brings it back. False: it was forgotten already. Close its windows first.
    async fn forget_group_local(core, scope_id: U64Text, group_id_hex: String) -> Result<bool, OpenError>;

    /// Removes a group's messages and its row from this device without leaving it. What comes for the group later can bring
    /// the row back. False: there was nothing. Close its windows first.
    async fn delete_group_local(core, scope_id: U64Text, group_id_hex: String) -> Result<bool, OpenError>;

    /// Makes a group one that can be ended.
    async fn enable_group_disbanding(core, scope_id: U64Text, group_id_hex: String)
        -> Result<GroupMutationResult, OpenError>;

    /// Ends a group for everybody, for good. The answer says that it was asked for: the group's state says when it has ended.
    async fn disband_group(core, scope_id: U64Text, group_id_hex: String) -> Result<DisbandRequest, OpenError>;

    /// Removes the record of a request to end the group that failed. False: there was none.
    async fn acknowledge_disband_failure(core, scope_id: U64Text, group_id_hex: String) -> Result<bool, OpenError>;

    /// After `GroupCatchingUp`, when the user accepts that the change can split the group: admits one attempt, also one that
    /// fails. False: the group is not catching up.
    async fn acknowledge_group_catching_up(core, scope_id: U64Text, group_id_hex: String) -> Result<bool, OpenError>;

    /// After `GroupCommitUndelivered`, when the user accepts that some members may not follow: admits one attempt, and
    /// dismisses every relay's refusal for good. False: there was nothing owed or refused.
    async fn acknowledge_group_commit_undelivered(core, scope_id: U64Text, group_id_hex: String)
        -> Result<bool, OpenError>;

    /// The account's change that not every relay of the group has: the oldest that one refused, or else that one is owed.
    /// No event says when it arrived: ask again while it is shown.
    async fn group_commit_delivery(core, scope_id: U64Text, group_id_hex: String)
        -> Result<Option<GroupCommitDelivery>, OpenError>;

    /// The account's changes that were given up, oldest first, each until it is acknowledged.
    async fn group_changes_not_delivered(core, scope_id: U64Text, group_id_hex: String)
        -> Result<Vec<GroupChangeNotDelivered>, OpenError>;

    /// The group's change that is not confirmed yet. No event says when it is: ask again while it is shown.
    async fn group_pending_commit(core, scope_id: U64Text, group_id_hex: String)
        -> Result<Option<GroupPendingCommit>, OpenError>;

    /// Removes one of the changes that were given up, once the user has seen it. False: there is no such one.
    async fn acknowledge_change_not_delivered(core, scope_id: U64Text, group_id_hex: String, commit_id_hex: String)
        -> Result<bool, OpenError>;

    /// Whether the group could be brought back in step, and the invitations to replace this device's copy. Read it again
    /// after `groupStateUpdated`.
    async fn group_recovery_status(core, scope_id: U64Text, group_id_hex: String)
        -> Result<GroupRecoveryStatus, OpenError>;

    /// Replaces this device's copy of the group by the invited one, which the user agreed to having seen who invites. Takes
    /// the offer's id and token as they were shown.
    async fn confirm_group_rejoin(core, scope_id: U64Text, welcome_id_hex: String, local_state_token: String)
        -> Result<GroupRecoveryStatus, OpenError>;

    async fn decline_group_rejoin(core, scope_id: U64Text, welcome_id_hex: String) -> Result<(), OpenError>;

    /// The stored groups that could not be opened.
    async fn quarantined_groups(core, scope_id: U64Text) -> Result<Vec<QuarantinedGroup>, OpenError>;

    /// Tries to open one of them again, which destroys nothing. True: it is a chat again. `UnknownGroup`: it is not one of them.
    async fn retry_hydrate_quarantined_group(core, scope_id: U64Text, group_id_hex: String) -> Result<bool, OpenError>;
}

pub async fn leave_group(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn cancel_leave(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<(), OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let cancelled = asked.lease.runtime.cancel_leave(asked.account(), &group_id);
    Ok(cancelled.await?)
}

pub async fn forget_group_local(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let forgotten = asked
        .lease
        .runtime
        .forget_group_local(asked.account(), &group_id);
    Ok(forgotten.await?)
}

pub async fn delete_group_local(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let deleted = asked
        .lease
        .runtime
        .delete_group_local(asked.account(), &group_id);
    Ok(deleted.await?)
}

pub async fn enable_group_disbanding(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    asked.check(&group_id, rules::ensure_group_admin).await?;
    let summary = asked
        .lease
        .runtime
        .enable_group_disbanding(asked.account(), &group_id)
        .await?;
    asked.changed(&group_id, summary).await
}

pub async fn disband_group(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<DisbandRequest, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    asked.check(&group_id, rules::ensure_group_admin).await?;
    let request = asked
        .lease
        .runtime
        .disband_group(asked.account(), &group_id)
        .await?;
    Ok(request.into())
}

pub async fn acknowledge_disband_failure(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let cleared = asked
        .lease
        .runtime
        .acknowledge_disband_failure(asked.account(), &group_id);
    Ok(cleared.await?)
}

pub async fn acknowledge_group_catching_up(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let admitted = asked
        .lease
        .runtime
        .acknowledge_group_catching_up(asked.account(), &group_id);
    Ok(admitted.await?)
}

pub async fn acknowledge_group_commit_undelivered(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let admitted = asked
        .lease
        .runtime
        .acknowledge_group_commit_undelivered(asked.account(), &group_id);
    Ok(admitted.await?)
}

pub async fn group_commit_delivery(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Option<GroupCommitDelivery>, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let delivery = asked
        .lease
        .runtime
        .group_commit_delivery(asked.account(), &group_id)
        .await?;
    let group_id_hex = hex::encode(group_id.as_slice());
    Ok(delivery.map(|delivery| GroupCommitDelivery::new(group_id_hex, delivery)))
}

pub async fn group_changes_not_delivered(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Vec<GroupChangeNotDelivered>, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let changes = asked
        .lease
        .runtime
        .group_changes_not_delivered(asked.account(), &group_id)
        .await?;
    Ok(changes.into_iter().map(Into::into).collect())
}

pub async fn group_pending_commit(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Option<GroupPendingCommit>, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let pending = asked
        .lease
        .runtime
        .group_pending_commit(asked.account(), &group_id)
        .await?;
    let group_id_hex = hex::encode(group_id.as_slice());
    Ok(pending.map(|commit| GroupPendingCommit::new(group_id_hex, commit)))
}

pub async fn acknowledge_change_not_delivered(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    commit_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let removed = asked.lease.runtime.acknowledge_change_not_delivered(
        asked.account(),
        &group_id,
        &commit_id_hex,
    );
    Ok(removed.await?)
}

pub async fn group_recovery_status(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupRecoveryStatus, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let status = asked
        .lease
        .runtime
        .group_recovery_status(asked.account(), &group_id)
        .await?;
    Ok(status.into())
}

pub async fn confirm_group_rejoin(
    core: &Core,
    scope_id: U64Text,
    welcome_id_hex: String,
    local_state_token: String,
) -> Result<GroupRecoveryStatus, OpenError> {
    let welcome_id =
        cgka_traits::MessageId::new(lifecycle_rules::welcome_id_bytes(&welcome_id_hex)?);
    let token = lifecycle_rules::rejoin_token_bytes(&local_state_token)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let status = asked
        .lease
        .runtime
        .confirm_group_rejoin(asked.account(), &welcome_id, &token)
        .await?;
    Ok(status.into())
}

pub async fn decline_group_rejoin(
    core: &Core,
    scope_id: U64Text,
    welcome_id_hex: String,
) -> Result<(), OpenError> {
    let welcome_id =
        cgka_traits::MessageId::new(lifecycle_rules::welcome_id_bytes(&welcome_id_hex)?);
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let declined = asked
        .lease
        .runtime
        .decline_group_rejoin(asked.account(), &welcome_id);
    Ok(declined.await?)
}

pub async fn quarantined_groups(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<QuarantinedGroup>, OpenError> {
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let groups = asked
        .lease
        .runtime
        .quarantined_groups(asked.account())
        .await?;
    Ok(groups.into_iter().map(Into::into).collect())
}

pub async fn retry_hydrate_quarantined_group(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<bool, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let recovered = asked
        .lease
        .runtime
        .retry_hydrate_quarantined_group(asked.account(), &group_id);
    Ok(recovered.await?)
}

#[cfg(test)]
#[path = "group_lifecycle_tests.rs"]
mod command_tests;
