// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (create, members, admins,
// profile, picture, invitations).
//! Groups: create, members, admins, profile, picture, invitations. Every command names the scope it is for, so one that
//! comes after a switch of accounts is refused instead of reaching the next account. See docs/groups.md.

use std::{sync::Arc, time::Instant};

use cgka_traits::GroupId;
use marmot_app::{DirectConversationOptions, MemberResolutionPolicy};

use crate::{
    Core,
    error::CommandError,
    groups::{GroupManagementState, rules},
    ids::{group_id_from_hex, normalize_member_ref},
    people::decode_picture,
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{AccountScope, SessionState, settings::SettingsStore},
};
pub use crate::{
    groups::{
        CreateGroupOptions, ExistingDirectConversation, GroupConversationSnapshot,
        GroupCreationResult, GroupInviteDeclineResult, GroupInviteResult, GroupMemberIds,
        GroupMutationResult, GroupRecord, GroupRoster, MemberKeyPackagePrewarmSummary,
        PendingWelcomeDelivery,
    },
    ipc::U64Text,
    messages::SendSummary,
    subscriptions::OpenError,
};

crate::api! { $ groups as groups_api;
    /// Looks up the people picked so far, so that creating the group is faster. Reserves nothing: creating looks again.
    async fn prewarm_group_member_key_packages(core, scope_id: U64Text, member_refs: Vec<String>)
        -> Result<MemberKeyPackagePrewarmSummary, OpenError>;

    /// The account's direct chat with somebody, if it has one that can be used again. `DirectConversationIndexNotReady` is not
    /// a no: ask again.
    async fn existing_direct_conversation(core, scope_id: U64Text, member_ref: String)
        -> Result<Option<ExistingDirectConversation>, OpenError>;

    /// The id of the account's direct chat with somebody, which is created when there is none. The disappearing time is only
    /// for a new one; without it, the device's default timer for new chats. Fails when the person cannot be added (`MissingKeyPackage` and others); nothing is created then.
    async fn start_direct_conversation(core, scope_id: U64Text, member_ref: String,
        disappearing_message_secs: Option<u32>) -> Result<String, OpenError>;

    /// Creates a group with those of the people who can be added, and says about each what became of them. With people but
    /// none who can be added, nothing is created; without people, the group is the account's alone.
    async fn create_group(core, scope_id: U64Text, name: String, member_refs: Vec<String>, options: CreateGroupOptions)
        -> Result<GroupCreationResult, OpenError>;

    /// A group, its members, and what the account can do there, all of one moment.
    async fn group_conversation_snapshot(core, scope_id: U64Text, group_id_hex: String)
        -> Result<GroupConversationSnapshot, OpenError>;

    /// Only who is in a group.
    async fn group_roster(core, scope_id: U64Text, group_id_hex: String) -> Result<GroupRoster, OpenError>;

    /// The members' ids of at most 100 groups. Fails when one of them is not known.
    async fn group_member_ids_page(core, scope_id: U64Text, group_ids_hex: Vec<String>)
        -> Result<Vec<GroupMemberIds>, OpenError>;

    /// Adds those of the people who can be added, and says about each what became of them. Those of them named in
    /// `initialAdminRefs` become admins with it.
    async fn invite_members(core, scope_id: U64Text, group_id_hex: String, member_refs: Vec<String>,
        initial_admin_refs: Vec<String>) -> Result<GroupInviteResult, OpenError>;

    async fn remove_members(core, scope_id: U64Text, group_id_hex: String, member_refs: Vec<String>)
        -> Result<GroupMutationResult, OpenError>;

    async fn promote_admin(core, scope_id: U64Text, group_id_hex: String, member_ref: String)
        -> Result<GroupMutationResult, OpenError>;

    async fn demote_admin(core, scope_id: U64Text, group_id_hex: String, member_ref: String)
        -> Result<GroupMutationResult, OpenError>;

    /// Steps down as an admin.
    async fn self_demote_admin(core, scope_id: U64Text, group_id_hex: String) -> Result<GroupMutationResult, OpenError>;

    /// Changes the name, the description or both. What is none stays.
    async fn update_group_profile(core, scope_id: U64Text, group_id_hex: String, name: Option<String>,
        description: Option<String>) -> Result<SendSummary, OpenError>;

    /// Encrypts and uploads a picture (base64), and makes it the group's.
    async fn update_group_image(core, scope_id: U64Text, group_id_hex: String, data: String, media_type: String)
        -> Result<SendSummary, OpenError>;

    /// Removes the group's encrypted picture.
    async fn clear_group_image(core, scope_id: U64Text, group_id_hex: String) -> Result<SendSummary, OpenError>;

    /// Sets the address of the group's unencrypted picture, or removes it (none). It has to be HTTPS without a user name and
    /// a fragment. Whether a host may be asked is decided when the picture is fetched.
    async fn update_group_avatar_url(core, scope_id: U64Text, group_id_hex: String, url: Option<String>,
        dim: Option<String>, thumbhash: Option<String>) -> Result<SendSummary, OpenError>;

    /// Accepts an invitation. `GroupInviteNotPending`: it was answered already.
    async fn accept_group_invite(core, scope_id: U64Text, group_id_hex: String) -> Result<GroupRecord, OpenError>;

    /// Declines an invitation, which is leaving the group: one that was accepted too, so offer it only for an invitation. An
    /// admin may have to step down first (`AdminCannotSelfRemove`). The group is archived at once, and left a moment later.
    async fn decline_group_invite(core, scope_id: U64Text, group_id_hex: String)
        -> Result<GroupInviteDeclineResult, OpenError>;

    /// The invitations that are still owed to people who were added, the oldest first.
    async fn pending_welcome_deliveries(core, scope_id: U64Text) -> Result<Vec<PendingWelcomeDelivery>, OpenError>;
}

pub async fn prewarm_group_member_key_packages(
    core: &Core,
    scope_id: U64Text,
    member_refs: Vec<String>,
) -> Result<MemberKeyPackagePrewarmSummary, OpenError> {
    let members = account_ids(&member_refs)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let summary = asked
        .lease
        .runtime
        .prewarm_group_member_key_packages(asked.account(), &members)
        .await?;
    Ok(summary.into())
}

pub async fn existing_direct_conversation(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
) -> Result<Option<ExistingDirectConversation>, OpenError> {
    let peer = normalize_member_ref(&member_ref)?.account_id_hex;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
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

pub async fn start_direct_conversation(
    core: &Core,
    scope_id: U64Text,
    member_ref: String,
    disappearing_message_secs: Option<u32>,
) -> Result<String, OpenError> {
    let peer = normalize_member_ref(&member_ref)?.account_id_hex;
    // Without a time, the device's default timer for new chats (m-privacy).
    let disappearing_message_secs = disappearing_message_secs.unwrap_or_else(|| {
        SettingsStore::in_folder(core.device_folder())
            .read()
            .default_timer_seconds
    });
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn create_group(
    core: &Core,
    scope_id: U64Text,
    name: String,
    member_refs: Vec<String>,
    options: CreateGroupOptions,
) -> Result<GroupCreationResult, OpenError> {
    let options = options.try_into()?;
    let members = account_ids(&member_refs)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let result = asked
        .lease
        .runtime
        .create_group_with_options_detailed(asked.account(), &name, &members, options)
        .await?;
    Ok(result.into())
}

pub async fn group_conversation_snapshot(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupConversationSnapshot, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    Ok(asked.snapshot(&group_id).await?)
}

pub async fn group_roster(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupRoster, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let roster = asked
        .lease
        .runtime
        .group_roster(asked.account(), &group_id)
        .await?;
    Ok(GroupRoster::try_from(roster)?)
}

pub async fn group_member_ids_page(
    core: &Core,
    scope_id: U64Text,
    group_ids_hex: Vec<String>,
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
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let page = asked
        .lease
        .runtime
        .group_member_ids_page(asked.account(), &group_ids)
        .await?;
    Ok(page.into_iter().map(Into::into).collect())
}

pub async fn invite_members(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    member_refs: Vec<String>,
    initial_admin_refs: Vec<String>,
) -> Result<GroupInviteResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn remove_members(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    member_refs: Vec<String>,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn promote_admin(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    member_ref: String,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn demote_admin(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    member_ref: String,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn self_demote_admin(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupMutationResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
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

pub async fn update_group_profile(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    name: Option<String>,
    description: Option<String>,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_profile(asked.account(), &group_id, name, description)
        .await?;
    Ok(summary.into())
}

pub async fn update_group_image(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    data: String,
    media_type: String,
) -> Result<SendSummary, OpenError> {
    let plaintext = decode_picture(&data)?;
    rules::ensure_group_image(&plaintext)?;
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_image(asked.account(), &group_id, plaintext, media_type)
        .await?;
    Ok(summary.into())
}

pub async fn clear_group_image(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_image(asked.account(), &group_id, Vec::new(), String::new())
        .await?;
    Ok(summary.into())
}

pub async fn update_group_avatar_url(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    url: Option<String>,
    dim: Option<String>,
    thumbhash: Option<String>,
) -> Result<SendSummary, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let summary = asked
        .lease
        .runtime
        .update_group_avatar_url(asked.account(), &group_id, url, dim, thumbhash)
        .await?;
    Ok(summary.into())
}

pub async fn accept_group_invite(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupRecord, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let group = asked
        .lease
        .runtime
        .accept_group_invite(asked.account(), &group_id)
        .await?;
    Ok(group.into())
}

pub async fn decline_group_invite(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<GroupInviteDeclineResult, OpenError> {
    let group_id = group_id_from_hex(&group_id_hex)?;
    let asked = Asked::to_change(scope_id, core.runtime(), core.session()).await?;
    let result = asked
        .lease
        .runtime
        .decline_group_invite(asked.account(), &group_id)
        .await?;
    Ok(result.into())
}

pub async fn pending_welcome_deliveries(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<PendingWelcomeDelivery>, OpenError> {
    let asked = Asked::to_read(scope_id, core.runtime(), core.session())?;
    let owed = asked
        .lease
        .runtime
        .pending_welcome_deliveries(asked.account())
        .await?;
    Ok(owed.into_iter().map(Into::into).collect())
}

/// The account ids of people, in whichever form they were named.
fn account_ids(member_refs: &[String]) -> Result<Vec<String>, CommandError> {
    let ids = member_refs.iter().map(|text| normalize_member_ref(text));
    ids.map(|member| Ok(member?.account_id_hex)).collect()
}

/// An open runtime and the account a command is for.
pub struct Asked {
    pub lease: RuntimeLease<OpenRuntime>,
    scope: Arc<AccountScope>,
}

impl Asked {
    pub fn to_read(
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
    pub async fn to_change(
        scope_id: U64Text,
        runtime: &AppRuntime,
        session: &SessionState,
    ) -> Result<Self, OpenError> {
        let lease = runtime.lease_for_user().await?;
        let scope = session.scope(scope_id.into())?;
        Ok(Self { lease, scope })
    }

    pub fn account(&self) -> &str {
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
    pub async fn check(
        &self,
        group_id: &GroupId,
        rule: impl FnOnce(&GroupManagementState, &str) -> Result<(), CommandError>,
    ) -> Result<(), OpenError> {
        let state = self.snapshot(group_id).await?.management_state;
        Ok(rule(&state, &hex::encode(group_id.as_slice()))?)
    }

    pub async fn changed(
        &self,
        group_id: &GroupId,
        summary: marmot_app::SendSummary,
    ) -> Result<GroupMutationResult, OpenError> {
        let after = self.snapshot(group_id).await?;
        Ok(GroupMutationResult::new(summary, after))
    }
}

#[cfg(test)]
#[path = "groups_tests.rs"]
pub(crate) mod command_tests;
