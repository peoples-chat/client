// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (the checks before a change).
//! What is refused before a change reaches MDK, so that the error says why. What can be offered (`can_remove` and the
//! like) refuses nothing here: MDK checks its current policy itself.

use super::state::{GroupManagementState, GroupMemberActionState};
use crate::{error::CommandError, ids::normalize_member_ref};

fn member_action<'a>(
    state: &'a GroupManagementState,
    group_id_hex: &str,
    member_ref: &str,
) -> Result<&'a GroupMemberActionState, CommandError> {
    let member = normalize_member_ref(member_ref)?;
    state
        .member_actions
        .iter()
        .find(|action| action.member_id_hex == member.account_id_hex)
        .ok_or_else(|| CommandError::MemberNotInGroup {
            group_id_hex: group_id_hex.to_owned(),
            member_id_hex: member.account_id_hex,
        })
}

pub(crate) fn ensure_group_admin(
    state: &GroupManagementState,
    group_id_hex: &str,
) -> Result<(), CommandError> {
    if state.is_self_admin {
        return Ok(());
    }
    Err(CommandError::NotGroupAdmin {
        group_id_hex: group_id_hex.to_owned(),
    })
}

pub(crate) fn ensure_can_remove_members(
    state: &GroupManagementState,
    group_id_hex: &str,
    member_refs: &[String],
) -> Result<(), CommandError> {
    ensure_group_admin(state, group_id_hex)?;
    let actions = state.member_actions.iter();
    let admin_count = actions.filter(|action| action.is_admin).count();
    for member_ref in member_refs {
        let action = member_action(state, group_id_hex, member_ref)?;
        if action.is_self {
            return Err(CommandError::AdminCannotSelfRemove {
                group_id_hex: group_id_hex.to_owned(),
            });
        }
        if action.is_admin && admin_count == 1 {
            return Err(would_remove_last_admin(group_id_hex));
        }
    }
    Ok(())
}

pub(crate) fn ensure_can_promote_admin(
    state: &GroupManagementState,
    group_id_hex: &str,
    member_ref: &str,
) -> Result<(), CommandError> {
    ensure_group_admin(state, group_id_hex)?;
    let action = member_action(state, group_id_hex, member_ref)?;
    if action.is_admin {
        return Err(CommandError::AlreadyAdmin {
            group_id_hex: group_id_hex.to_owned(),
            member_id_hex: action.member_id_hex.clone(),
        });
    }
    Ok(())
}

pub(crate) fn ensure_can_demote_admin(
    state: &GroupManagementState,
    group_id_hex: &str,
    member_ref: &str,
) -> Result<(), CommandError> {
    ensure_group_admin(state, group_id_hex)?;
    let action = member_action(state, group_id_hex, member_ref)?;
    if !action.is_admin {
        return Err(CommandError::NotAdmin {
            group_id_hex: group_id_hex.to_owned(),
            member_id_hex: action.member_id_hex.clone(),
        });
    }
    if state.is_last_admin {
        return Err(would_remove_last_admin(group_id_hex));
    }
    Ok(())
}

pub(crate) fn ensure_can_self_demote_admin(
    state: &GroupManagementState,
    group_id_hex: &str,
) -> Result<(), CommandError> {
    if !state.is_self_admin {
        return Err(CommandError::NotAdmin {
            group_id_hex: group_id_hex.to_owned(),
            member_id_hex: state.my_account_id_hex.clone(),
        });
    }
    if state.is_last_admin {
        return Err(would_remove_last_admin(group_id_hex));
    }
    Ok(())
}

/// A picture to set. MDK would take an empty one as "no picture".
pub(crate) fn ensure_group_image(plaintext: &[u8]) -> Result<(), CommandError> {
    if plaintext.is_empty() {
        return Err(CommandError::InvalidMediaReference {
            details: "group image cannot be empty; use clear_group_image to remove it".to_owned(),
        });
    }
    Ok(())
}

fn would_remove_last_admin(group_id_hex: &str) -> CommandError {
    CommandError::WouldRemoveLastAdmin {
        group_id_hex: group_id_hex.to_owned(),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::chats::GroupLifecycleState;

    const GROUP: &str = "abcd";
    const ME: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const BO: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
    const CLEO: &str = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";

    /// A group of everybody in `members`, who are admins or not. The first one is the account.
    pub(crate) fn state(members: &[(&str, bool)]) -> GroupManagementState {
        let is_self_admin = members[0].1;
        let admins = members.iter().filter(|(_, is_admin)| *is_admin).count();
        GroupManagementState {
            my_account_id_hex: members[0].0.to_owned(),
            is_self_admin,
            is_last_admin: is_self_admin && admins == 1,
            can_invite: is_self_admin,
            can_leave: true,
            requires_self_demote_before_leave: false,
            leave_request_pending: false,
            leave_requested_at_ms: None,
            leave_blocked: false,
            can_cancel_leave: false,
            lifecycle_state: GroupLifecycleState::Stable,
            disbanding_enabled: false,
            disbanding: false,
            can_enable_disbanding: false,
            can_disband: false,
            disbanding_blockers: vec![],
            disband_request: None,
            member_actions: members
                .iter()
                .enumerate()
                .map(|(index, (id, is_admin))| GroupMemberActionState {
                    member_id_hex: (*id).to_owned(),
                    is_self: index == 0,
                    is_admin: *is_admin,
                    // What can be offered decides nothing here.
                    can_remove: false,
                    can_promote: false,
                    can_demote: false,
                })
                .collect(),
        }
    }

    fn code(result: Result<(), CommandError>) -> Result<(), &'static str> {
        result.map_err(|error| error.code())
    }

    fn remove(state: &GroupManagementState, members: &[&str]) -> Result<(), &'static str> {
        let members: Vec<String> = members.iter().map(|id| (*id).to_owned()).collect();
        code(ensure_can_remove_members(state, GROUP, &members))
    }

    #[test]
    fn only_admins_change_members_and_admins() {
        let state = state(&[(ME, false), (BO, true)]);
        assert_eq!(
            ensure_group_admin(&state, GROUP),
            Err(CommandError::NotGroupAdmin {
                group_id_hex: GROUP.into()
            })
        );
        assert_eq!(remove(&state, &[BO]), Err("NotGroupAdmin"));
        // The admin check comes first, also for somebody who is no person.
        assert_eq!(remove(&state, &["nobody"]), Err("NotGroupAdmin"));
        let promoted = ensure_can_promote_admin(&state, GROUP, BO);
        assert_eq!(code(promoted), Err("NotGroupAdmin"));
        let demoted = ensure_can_demote_admin(&state, GROUP, BO);
        assert_eq!(code(demoted), Err("NotGroupAdmin"));
    }

    #[test]
    fn an_admin_removes_others_but_not_itself_or_strangers() {
        let state = state(&[(ME, true), (BO, true), (CLEO, false)]);
        assert_eq!(remove(&state, &[BO, CLEO]), Ok(()));
        assert_eq!(remove(&state, &[&format!("nostr:{CLEO}")]), Ok(()));
        assert_eq!(remove(&state, &[]), Ok(()));
        assert_eq!(remove(&state, &[CLEO, ME]), Err("AdminCannotSelfRemove"));
        assert_eq!(remove(&state, &["nobody"]), Err("InvalidIdentity"));
        let stranger = "2f8bde4d1a07209355b4a7250a5c5128e88b84bddc619ab7cba8d569b240efe4";
        assert_eq!(
            ensure_can_remove_members(&state, GROUP, &[stranger.to_owned()]),
            Err(CommandError::MemberNotInGroup {
                group_id_hex: GROUP.into(),
                member_id_hex: stranger.into()
            })
        );
    }

    #[test]
    fn the_last_admin_is_not_removed() {
        // MDK's list and the account's own right can differ for a moment.
        let mut state = state(&[(ME, false), (BO, true)]);
        state.is_self_admin = true;
        assert_eq!(remove(&state, &[BO]), Err("WouldRemoveLastAdmin"));
    }

    #[test]
    fn who_is_an_admin_is_not_made_one_again() {
        let state = state(&[(ME, true), (BO, true), (CLEO, false)]);
        let promote = |id| code(ensure_can_promote_admin(&state, GROUP, id));
        assert_eq!(promote(CLEO), Ok(()));
        assert_eq!(promote(BO), Err("AlreadyAdmin"));
        assert_eq!(promote("nobody"), Err("InvalidIdentity"));
    }

    #[test]
    fn one_admin_stays() {
        let two = state(&[(ME, true), (BO, true), (CLEO, false)]);
        let demote =
            |state: &GroupManagementState, id| code(ensure_can_demote_admin(state, GROUP, id));
        assert_eq!(demote(&two, BO), Ok(()));
        assert_eq!(demote(&two, ME), Ok(()));
        assert_eq!(demote(&two, CLEO), Err("NotAdmin"));
        assert_eq!(code(ensure_can_self_demote_admin(&two, GROUP)), Ok(()));

        let one = state(&[(ME, true), (CLEO, false)]);
        assert_eq!(demote(&one, ME), Err("WouldRemoveLastAdmin"));
        assert_eq!(demote(&one, CLEO), Err("NotAdmin"));
        let step_down = ensure_can_self_demote_admin(&one, GROUP);
        assert_eq!(code(step_down), Err("WouldRemoveLastAdmin"));

        let none = state(&[(ME, false), (BO, true)]);
        assert_eq!(
            ensure_can_self_demote_admin(&none, GROUP),
            Err(CommandError::NotAdmin {
                group_id_hex: GROUP.into(),
                member_id_hex: ME.into()
            })
        );
    }

    #[test]
    fn an_empty_picture_is_refused() {
        assert!(ensure_group_image(&[1]).is_ok());
        let refused = ensure_group_image(&[]);
        assert_eq!(code(refused), Err("InvalidMediaReference"));
    }
}
