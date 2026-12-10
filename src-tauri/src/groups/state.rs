// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/group.rs (members, roster, details,
// management state).
//! Who is in a group, and what the account can do there.

use std::collections::HashSet;

use marmot_app::{self as app, conversation_presentation::ConversationAuthority};
use serde::Serialize;
use specta::Type;

use super::record::{GroupMlsState, GroupRecord};
use crate::{
    chats::{DisbandRequest, GroupLifecycleState},
    conversation::lifecycle,
    error::CommandError,
    ipc::{SelfMembership, U64Text, redact, saturating_u32},
};

/// One member account, however many of its devices are in the group.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberDetails {
    pub member_id_hex: String,
    /// The label of one of this device's accounts.
    pub account: Option<String>,
    /// One of this device's accounts.
    pub local: bool,
    pub is_admin: bool,
    pub is_self: bool,
    pub npub: String,
    /// As the directory has it.
    pub display_name: Option<String>,
    pub device_count: u32,
}
redact!(GroupMemberDetails);

/// The ids of a group's members and admins, each account once.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberIds {
    pub group_id_hex: String,
    pub member_ids_hex: Vec<String>,
    pub admin_ids_hex: Vec<String>,
}
redact!(GroupMemberIds);

impl From<app::AppGroupMemberIds> for GroupMemberIds {
    fn from(value: app::AppGroupMemberIds) -> Self {
        Self {
            group_id_hex: value.group_id_hex,
            member_ids_hex: value.member_ids_hex,
            admin_ids_hex: value.admin_ids_hex,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupRoster {
    pub group_id_hex: String,
    pub members: Vec<GroupMemberDetails>,
    pub epoch: U64Text,
    /// Grows when the members or the account's own membership change. A commit can grow it too; a new name does not.
    pub roster_revision: U64Text,
    pub self_membership: SelfMembership,
    pub member_count: u32,
    pub lifecycle_state: GroupLifecycleState,
}
redact!(GroupRoster);

impl TryFrom<app::AppGroupRoster> for GroupRoster {
    type Error = CommandError;

    fn try_from(roster: app::AppGroupRoster) -> Result<Self, CommandError> {
        let members = roster
            .members
            .into_iter()
            .map(|member| {
                Ok(GroupMemberDetails {
                    npub: npub(&member.member_id_hex)?,
                    member_id_hex: member.member_id_hex,
                    account: member.account,
                    local: member.local,
                    is_admin: member.is_admin,
                    is_self: member.is_self,
                    display_name: member.display_name,
                    device_count: member.device_count,
                })
            })
            .collect::<Result<_, CommandError>>()?;
        Ok(Self {
            group_id_hex: roster.group_id_hex,
            members,
            epoch: U64Text(roster.epoch),
            roster_revision: U64Text(roster.roster_revision),
            self_membership: roster.self_membership.into(),
            member_count: saturating_u32(roster.member_count),
            lifecycle_state: lifecycle(roster.lifecycle_state),
        })
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupDetails {
    pub group: GroupRecord,
    pub members: Vec<GroupMemberDetails>,
    pub mls_state: GroupMlsState,
}
redact!(GroupDetails);

/// What can be offered for one member.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupMemberActionState {
    pub member_id_hex: String,
    pub is_self: bool,
    pub is_admin: bool,
    pub can_remove: bool,
    pub can_promote: bool,
    pub can_demote: bool,
}
redact!(GroupMemberActionState);

/// What can be offered to the account. The commands check again.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupManagementState {
    pub my_account_id_hex: String,
    pub is_self_admin: bool,
    pub is_last_admin: bool,
    pub can_invite: bool,
    pub can_leave: bool,
    /// An admin has to step down (`selfDemoteAdmin`) before it leaves or declines the invitation. A last admin first makes
    /// somebody else an admin.
    pub requires_self_demote_before_leave: bool,
    /// Show progress, and no Leave.
    pub leave_request_pending: bool,
    #[specta(type = Option<u32>)]
    pub leave_requested_at_ms: Option<u64>,
    pub leave_blocked: bool,
    pub can_cancel_leave: bool,
    pub lifecycle_state: GroupLifecycleState,
    pub disbanding_enabled: bool,
    /// Hide the composer.
    pub disbanding: bool,
    pub can_enable_disbanding: bool,
    pub can_disband: bool,
    pub disbanding_blockers: Vec<String>,
    pub disband_request: Option<DisbandRequest>,
    pub member_actions: Vec<GroupMemberActionState>,
}
redact!(GroupManagementState);

/// A group at one moment: what it is and what the account can do there.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupConversationSnapshot {
    pub details: GroupDetails,
    pub management_state: GroupManagementState,
}
redact!(GroupConversationSnapshot);

impl GroupConversationSnapshot {
    pub(crate) fn new(
        snapshot: app::AppGroupConversationSnapshot,
        admin_leave_steps_down: bool,
    ) -> Result<Self, CommandError> {
        let me = snapshot.my_account_id_hex.clone();
        let members = members(&snapshot)?;
        let management_state = management_state(&snapshot, &me, &members, admin_leave_steps_down);
        Ok(Self {
            details: GroupDetails {
                group: snapshot.group.into(),
                members,
                mls_state: snapshot.mls_state.into(),
            },
            management_state,
        })
    }
}

fn members(
    snapshot: &app::AppGroupConversationSnapshot,
) -> Result<Vec<GroupMemberDetails>, CommandError> {
    let admins: HashSet<&String> = snapshot.group.admin_policy.admins.iter().collect();
    snapshot
        .members
        .iter()
        .map(|member| {
            let id = &member.member_id_hex;
            Ok(GroupMemberDetails {
                npub: npub(id)?,
                is_admin: admins.contains(id),
                is_self: *id == snapshot.my_account_id_hex,
                display_name: snapshot.display_names.get(id).cloned(),
                member_id_hex: id.clone(),
                account: member.account.clone(),
                local: member.local,
                device_count: member.device_count,
            })
        })
        .collect()
}

fn management_state(
    snapshot: &app::AppGroupConversationSnapshot,
    me: &str,
    members: &[GroupMemberDetails],
    admin_leave_steps_down: bool,
) -> GroupManagementState {
    let (group, mls) = (&snapshot.group, &snapshot.mls_state);
    let own = members.iter().find(|member| member.is_self);
    let authority = ConversationAuthority {
        is_member: own.is_some(),
        self_membership: group.self_membership,
        is_admin: own.is_some_and(|member| member.is_admin),
        admin_count: members.iter().filter(|member| member.is_admin).count(),
        pending_confirmation: group.pending_confirmation,
        leave_request_pending: group.leave_requested_at_ms.is_some(),
        leave_blocked: group.leave_blocked,
        lifecycle: mls.lifecycle_state,
        unrecoverable: group.unrecoverable || mls.unrecoverable,
        disbanding: mls.disbanding,
        disbanding_enabled: mls.disbanding_enabled,
        // From MDK v0.20.0 the list is filled for an active admin only; this flag is every member's (its CHANGELOG).
        has_disbanding_blockers: mls.has_disbanding_blockers,
        admin_leave_steps_down,
    };
    let capabilities = authority.capabilities();
    let member_actions = members
        .iter()
        .map(|member| {
            let actions = authority.member_actions(member.is_self, member.is_admin);
            GroupMemberActionState {
                member_id_hex: member.member_id_hex.clone(),
                is_self: member.is_self,
                is_admin: member.is_admin,
                can_remove: actions.can_remove,
                can_promote: actions.can_promote,
                can_demote: actions.can_demote,
            }
        })
        .collect();
    GroupManagementState {
        my_account_id_hex: me.to_owned(),
        is_self_admin: capabilities.is_self_admin,
        is_last_admin: capabilities.is_last_admin,
        can_invite: capabilities.can_invite,
        can_leave: capabilities.can_leave,
        requires_self_demote_before_leave: capabilities.requires_self_demote_before_leave,
        leave_request_pending: authority.leave_request_pending,
        leave_requested_at_ms: group.leave_requested_at_ms,
        leave_blocked: authority.leave_blocked,
        can_cancel_leave: capabilities.can_cancel_leave,
        lifecycle_state: lifecycle(mls.lifecycle_state),
        disbanding_enabled: mls.disbanding_enabled,
        disbanding: mls.disbanding,
        can_enable_disbanding: capabilities.can_enable_disbanding,
        can_disband: capabilities.can_disband,
        disbanding_blockers: mls.disbanding_blockers.clone(),
        disband_request: mls.disband_request.clone().map(Into::into),
        member_actions,
    }
}

fn npub(account_id_hex: &str) -> Result<String, CommandError> {
    app::npub_for_account_id(account_id_hex).map_err(|error| CommandError::InvalidIdentity {
        details: error.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_roster_keeps_its_revision_the_membership_and_the_devices() {
        let me = "aa4fc8665f5696e33db7e1a572e3b0f5b3d615837b0f362dcb1c8068b098c7b4";
        let native = |member_id_hex: &str| app::AppGroupRoster {
            group_id_hex: "01".repeat(16),
            members: vec![app::AppGroupRosterMember {
                member_id_hex: member_id_hex.to_owned(),
                account: Some("alice".to_owned()),
                local: true,
                is_admin: true,
                is_self: true,
                display_name: Some("PRIVATE".to_owned()),
                device_count: 2,
            }],
            epoch: 12,
            roster_revision: u64::MAX,
            self_membership: app::SelfMembership::Removed,
            member_count: 1,
            lifecycle_state: app::AppGroupLifecycleState::Stable,
        };
        let roster = GroupRoster::try_from(native(me)).expect("roster");
        let wire = serde_json::to_value(&roster).expect("serialise");
        assert_eq!(wire["epoch"], "12");
        assert_eq!(wire["rosterRevision"], u64::MAX.to_string());
        assert_eq!(wire["selfMembership"], "removed");
        assert_eq!(wire["members"][0]["displayName"], "PRIVATE");
        assert_eq!(wire["members"][0]["deviceCount"], 2);
        assert!(roster.members[0].npub.starts_with("npub1"));
        assert_eq!(
            format!("{roster:?} {:?}", roster.members[0]),
            "GroupRoster { .. } GroupMemberDetails { .. }"
        );
        let bad = GroupRoster::try_from(native("nobody")).expect_err("no identity");
        assert_eq!(bad.code(), "InvalidIdentity");
    }
}
