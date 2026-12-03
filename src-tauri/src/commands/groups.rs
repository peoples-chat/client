// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (create, members, admins,
// profile, picture, invitations).
//! Groups: create, members, admins, profile, picture, invitations. Every command names the scope it is for, so one that
//! comes after a switch of accounts is refused instead of reaching the next account. See docs/groups.md.

use std::{sync::Arc, time::Instant};

use cgka_traits::GroupId;
use marmot_app::{DirectConversationOptions, MemberResolutionPolicy};
use tauri::State;

use crate::{
    error::CommandError,
    groups::{
        CreateGroupOptions, ExistingDirectConversation, GroupConversationSnapshot,
        GroupCreationResult, GroupInviteDeclineResult, GroupInviteResult, GroupManagementState,
        GroupMemberIds, GroupMutationResult, GroupRecord, GroupRoster,
        MemberKeyPackagePrewarmSummary, PendingWelcomeDelivery, rules,
    },
    ids::{group_id_from_hex, normalize_member_ref},
    ipc::U64Text,
    messages::SendSummary,
    people::decode_picture,
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{AccountScope, SessionState},
    subscriptions::OpenError,
};

/// Looks up the people picked so far, so that creating the group is faster. Reserves nothing: creating looks again.
#[tauri::command]
#[specta::specta]
pub async fn prewarm_group_member_key_packages(
    scope_id: U64Text,
    member_refs: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<MemberKeyPackagePrewarmSummary, OpenError> {
    let members = account_ids(&member_refs)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let summary = asked
        .lease
        .runtime
        .prewarm_group_member_key_packages(asked.account(), &members)
        .await?;
    Ok(summary.into())
}

/// The account's direct chat with somebody, if it has one that can be used again. `DirectConversationIndexNotReady` is not
/// a no: ask again.
#[tauri::command]
#[specta::specta]
pub async fn existing_direct_conversation(
    scope_id: U64Text,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<ExistingDirectConversation>, OpenError> {
    let peer = normalize_member_ref(&member_ref)?.account_id_hex;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let started_at = Instant::now();
    let found = asked
        .lease
        .runtime
        .existing_direct_conversation(asked.account(), &peer)
        .await;
    asked
        .lease
        .runtime
        .record_existing_direct_conversation_read(started_at.elapsed(), found.is_ok());
    Ok(found?.map(Into::into))
}

/// The id of the account's direct chat with somebody, which is created when there is none. The disappearing time is only
/// for a new one. Fails when the person cannot be added (`MissingKeyPackage` and others); nothing is created then.
#[tauri::command]
#[specta::specta]
pub async fn start_direct_conversation(
    scope_id: U64Text,
    member_ref: String,
    disappearing_message_secs: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<String, OpenError> {
    let peer = normalize_member_ref(&member_ref)?.account_id_hex;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let options = DirectConversationOptions {
        disappearing_message_secs: disappearing_message_secs.into(),
    };
    let group_id = asked
        .lease
        .runtime
        .start_direct_conversation_with_options(asked.account(), &peer, options)
        .await?;
    Ok(hex::encode(group_id.as_slice()))
}

/// Creates a group with those of the people who can be added, and says about each what became of them. With people but
/// none who can be added, nothing is created; without people, the group is the account's alone.
#[tauri::command]
#[specta::specta]
pub async fn create_group(
    scope_id: U64Text,
    name: String,
    member_refs: Vec<String>,
    options: CreateGroupOptions,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupCreationResult, OpenError> {
    let options = options.try_into()?;
    let members = account_ids(&member_refs)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let result = asked
        .lease
        .runtime
        .create_group_with_options_detailed(asked.account(), &name, &members, options)
        .await?;
    Ok(result.into())
}

/// A group, its members, and what the account can do there, all of one moment.
#[tauri::command]
#[specta::specta]
pub async fn group_conversation_snapshot(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupConversationSnapshot, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    Ok(asked.snapshot(&group_id).await?)
}

/// Only who is in a group.
#[tauri::command]
#[specta::specta]
pub async fn group_roster(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupRoster, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let roster = asked
        .lease
        .runtime
        .group_roster(asked.account(), &group_id)
        .await?;
    Ok(GroupRoster::try_from(roster)?)
}

/// The members' ids of at most 100 groups. Fails when one of them is not known.
#[tauri::command]
#[specta::specta]
pub async fn group_member_ids_page(
    scope_id: U64Text,
    group_ids_hex: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<GroupMemberIds>, OpenError> {
    let max = marmot_app::MAX_GROUP_MEMBER_IDS_PAGE_SIZE;
    if group_ids_hex.len() > max {
        return Err(CommandError::InvalidGroupMembershipPage {
            max_groups: crate::ipc::saturating_u32(max),
        }
        .into());
    }
    let group_ids = group_ids_hex
        .iter()
        .map(|id| group_id_from_hex(id))
        .collect::<Result<Vec<_>, _>>()?;
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let page = asked
        .lease
        .runtime
        .group_member_ids_page(asked.account(), &group_ids)
        .await?;
    Ok(page.into_iter().map(Into::into).collect())
}

/// Adds those of the people who can be added, and says about each what became of them. Those of them named in
/// `initialAdminRefs` become admins with it.
#[tauri::command]
#[specta::specta]
pub async fn invite_members(
    scope_id: U64Text,
    group_id_hex: String,
    member_refs: Vec<String>,
    initial_admin_refs: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupInviteResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked.check(&group_id, rules::ensure_group_admin).await?;
    let (members, initial_admins) = (
        account_ids(&member_refs)?,
        account_ids(&initial_admin_refs)?,
    );
    let invite = asked
        .lease
        .runtime
        .invite_members_with_initial_admins(
            asked.account(),
            &group_id,
            &members,
            &initial_admins,
            MemberResolutionPolicy::Partial,
        )
        .await?;
    let after = asked.snapshot(&group_id).await?;
    Ok(GroupInviteResult::new(invite.into(), after))
}

#[tauri::command]
#[specta::specta]
pub async fn remove_members(
    scope_id: U64Text,
    group_id_hex: String,
    member_refs: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked
        .check(&group_id, |state, id| {
            rules::ensure_can_remove_members(state, id, &member_refs)
        })
        .await?;
    let summary = asked
        .lease
        .runtime
        .remove_members(asked.account(), &group_id, &account_ids(&member_refs)?)
        .await?;
    asked.changed(&group_id, summary).await
}

#[tauri::command]
#[specta::specta]
pub async fn promote_admin(
    scope_id: U64Text,
    group_id_hex: String,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked
        .check(&group_id, |state, id| {
            rules::ensure_can_promote_admin(state, id, &member_ref)
        })
        .await?;
    let member = normalize_member_ref(&member_ref)?.account_id_hex;
    let summary = asked
        .lease
        .runtime
        .promote_admin(asked.account(), &group_id, &member)
        .await?;
    asked.changed(&group_id, summary).await
}

#[tauri::command]
#[specta::specta]
pub async fn demote_admin(
    scope_id: U64Text,
    group_id_hex: String,
    member_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked
        .check(&group_id, |state, id| {
            rules::ensure_can_demote_admin(state, id, &member_ref)
        })
        .await?;
    let member = normalize_member_ref(&member_ref)?.account_id_hex;
    let summary = asked
        .lease
        .runtime
        .demote_admin(asked.account(), &group_id, &member)
        .await?;
    asked.changed(&group_id, summary).await
}

/// Steps down as an admin.
#[tauri::command]
#[specta::specta]
pub async fn self_demote_admin(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    asked
        .check(&group_id, rules::ensure_can_self_demote_admin)
        .await?;
    let summary = asked
        .lease
        .runtime
        .self_demote_admin(asked.account(), &group_id)
        .await?;
    asked.changed(&group_id, summary).await
}

/// Changes the name, the description or both. What is none stays.
#[tauri::command]
#[specta::specta]
pub async fn update_group_profile(
    scope_id: U64Text,
    group_id_hex: String,
    name: Option<String>,
    description: Option<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_profile(asked.account(), &group_id, name, description)
        .await?;
    Ok(summary.into())
}

/// Encrypts and uploads a picture (base64), and makes it the group's.
#[tauri::command]
#[specta::specta]
pub async fn update_group_image(
    scope_id: U64Text,
    group_id_hex: String,
    data: String,
    media_type: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let plaintext = decode_picture(&data)?;
    rules::ensure_group_image(&plaintext)?;
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_image(asked.account(), &group_id, plaintext, media_type)
        .await?;
    Ok(summary.into())
}

/// Removes the group's encrypted picture.
#[tauri::command]
#[specta::specta]
pub async fn clear_group_image(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_image(asked.account(), &group_id, Vec::new(), String::new())
        .await?;
    Ok(summary.into())
}

/// Sets the address of the group's unencrypted picture, or removes it (none). It has to be HTTPS without a user name and
/// a fragment. Whether a host may be asked is decided when the picture is fetched.
#[tauri::command]
#[specta::specta]
pub async fn update_group_avatar_url(
    scope_id: U64Text,
    group_id_hex: String,
    url: Option<String>,
    dim: Option<String>,
    thumbhash: Option<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_avatar_url(asked.account(), &group_id, url, dim, thumbhash)
        .await?;
    Ok(summary.into())
}

/// Accepts an invitation. `GroupInviteNotPending`: it was answered already.
#[tauri::command]
#[specta::specta]
pub async fn accept_group_invite(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupRecord, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let group = asked
        .lease
        .runtime
        .accept_group_invite(asked.account(), &group_id)
        .await?;
    Ok(group.into())
}

/// Declines an invitation, which is leaving the group: one that was accepted too, so offer it only for an invitation. An
/// admin may have to step down first (`AdminCannotSelfRemove`). The group is archived at once, and left a moment later.
#[tauri::command]
#[specta::specta]
pub async fn decline_group_invite(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<GroupInviteDeclineResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, &runtime, &session).await?;
    let result = asked
        .lease
        .runtime
        .decline_group_invite(asked.account(), &group_id)
        .await?;
    Ok(result.into())
}

/// The invitations that are still owed to people who were added, the oldest first.
#[tauri::command]
#[specta::specta]
pub async fn pending_welcome_deliveries(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<PendingWelcomeDelivery>, OpenError> {
    let asked = Asked::to_read(scope_id, &runtime, &session)?;
    let owed = asked
        .lease
        .runtime
        .pending_welcome_deliveries(asked.account())
        .await?;
    Ok(owed.into_iter().map(Into::into).collect())
}

area_commands!($ groups [
    prewarm_group_member_key_packages,
    existing_direct_conversation,
    start_direct_conversation,
    create_group,
    group_conversation_snapshot,
    group_roster,
    group_member_ids_page,
    invite_members,
    remove_members,
    promote_admin,
    demote_admin,
    self_demote_admin,
    update_group_profile,
    update_group_image,
    clear_group_image,
    update_group_avatar_url,
    accept_group_invite,
    decline_group_invite,
    pending_welcome_deliveries,
]);

/// The account ids of people, in whichever form they were named.
fn account_ids(member_refs: &[String]) -> Result<Vec<String>, CommandError> {
    let ids = member_refs.iter().map(|text| normalize_member_ref(text));
    ids.map(|member| Ok(member?.account_id_hex)).collect()
}

/// An open runtime and the account a command is for.
pub(super) struct Asked {
    pub(super) lease: RuntimeLease<OpenRuntime>,
    scope: Arc<AccountScope>,
}

impl Asked {
    pub(super) fn to_read(
        scope_id: U64Text,
        runtime: &AppRuntime,
        session: &SessionState,
    ) -> Result<Self, OpenError> {
        let lease = runtime.lease()?;
        let scope = session.scope(scope_id.into())?;
        Ok(Self { lease, scope })
    }

    /// What the user asked for brings a suspended runtime back. The scope is asked for after that, which can take a
    /// while: the account may have been switched since.
    pub(super) async fn to_change(
        scope_id: U64Text,
        runtime: &AppRuntime,
        session: &SessionState,
    ) -> Result<Self, OpenError> {
        let lease = runtime.lease_for_user().await?;
        let scope = session.scope(scope_id.into())?;
        Ok(Self { lease, scope })
    }

    pub(super) fn account(&self) -> &str {
        &self.scope.account().account_ref
    }

    async fn snapshot(
        &self,
        group_id: &GroupId,
    ) -> Result<GroupConversationSnapshot, CommandError> {
        let started_at = Instant::now();
        let read = self
            .lease
            .runtime
            .group_conversation_snapshot(self.account(), group_id)
            .await
            .map_err(CommandError::from)
            .and_then(|snapshot| {
                GroupConversationSnapshot::new(snapshot, self.lease.app.admin_leave_steps_down())
            });
        self.lease
            .runtime
            .record_group_conversation_snapshot_read(started_at.elapsed(), read.is_ok());
        read
    }

    /// Refuses a change by what the group is now. `rule` gets the group's id in lowercase hex.
    pub(super) async fn check(
        &self,
        group_id: &GroupId,
        rule: impl FnOnce(&GroupManagementState, &str) -> Result<(), CommandError>,
    ) -> Result<(), OpenError> {
        let state = self.snapshot(group_id).await?.management_state;
        Ok(rule(&state, &hex::encode(group_id.as_slice()))?)
    }

    pub(super) async fn changed(
        &self,
        group_id: &GroupId,
        summary: marmot_app::SendSummary,
    ) -> Result<GroupMutationResult, OpenError> {
        let after = self.snapshot(group_id).await?;
        Ok(GroupMutationResult::new(summary, after))
    }
}

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../groups/command_tests.rs"]
pub(crate) mod command_tests;
