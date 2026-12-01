// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/group.rs (ensure_can_request_leave,
// welcome_id_bytes, rejoin_token_bytes).
//! What is refused before it reaches MDK.

use crate::{error::CommandError, groups::GroupManagementState};

/// A quick answer only: MDK decides under its own lock. `can_leave` is not asked: it is also false for invitations and
/// groups that end, where MDK says why itself.
pub(crate) fn ensure_can_request_leave(
    state: &GroupManagementState,
    group_id_hex: &str,
) -> Result<(), CommandError> {
    let group_id_hex = group_id_hex.to_owned();
    // First: a leave can be under way when the membership has ended here already.
    if state.leave_request_pending {
        return Err(CommandError::LeaveAlreadyRequested { group_id_hex });
    }
    if state.requires_self_demote_before_leave {
        return Err(CommandError::AdminCannotSelfRemove { group_id_hex });
    }
    if !state.member_actions.iter().any(|member| member.is_self) {
        return Err(CommandError::MemberNotInGroup {
            group_id_hex,
            member_id_hex: state.my_account_id_hex.clone(),
        });
    }
    Ok(())
}

pub(crate) fn welcome_id_bytes(value: &str) -> Result<Vec<u8>, CommandError> {
    hex::decode(value).map_err(|_| CommandError::InvalidHex {
        details: "invalid Welcome identifier".to_owned(),
    })
}

pub(crate) fn rejoin_token_bytes(value: &str) -> Result<Vec<u8>, CommandError> {
    if value.len() != 64 {
        return Err(CommandError::InvalidHex {
            details: "rejoin token must contain 32 bytes".to_owned(),
        });
    }
    hex::decode(value).map_err(|_| CommandError::InvalidHex {
        details: "invalid rejoin token".to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::groups::rules::tests::state;

    const GROUP: &str = "abcd";
    const ME: &str = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    const BO: &str = "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";

    fn leave(state: &GroupManagementState) -> Result<(), &'static str> {
        ensure_can_request_leave(state, GROUP).map_err(|error| error.code())
    }

    #[test]
    fn a_leave_is_refused_in_the_order_of_what_the_user_can_do() {
        let member = state(&[(ME, false), (BO, true)]);
        assert_eq!(leave(&member), Ok(()));
        // What can be offered decides nothing here.
        let mut hidden = member.clone();
        hidden.can_leave = false;
        assert_eq!(leave(&hidden), Ok(()));

        let mut admin = state(&[(ME, true), (BO, true)]);
        assert_eq!(leave(&admin), Ok(()), "MDK steps down for it");
        admin.requires_self_demote_before_leave = true;
        assert_eq!(leave(&admin), Err("AdminCannotSelfRemove"));
        admin.leave_request_pending = true;
        assert_eq!(leave(&admin), Err("LeaveAlreadyRequested"));

        let mut gone = member;
        gone.member_actions.retain(|action| !action.is_self);
        assert_eq!(
            ensure_can_request_leave(&gone, GROUP),
            Err(CommandError::MemberNotInGroup {
                group_id_hex: GROUP.into(),
                member_id_hex: ME.into(),
            })
        );
        gone.leave_request_pending = true;
        assert_eq!(leave(&gone), Err("LeaveAlreadyRequested"));
    }

    #[test]
    fn what_names_a_rejoin_is_checked() {
        assert_eq!(welcome_id_bytes("0aff"), Ok(vec![10, 255]));
        assert!(welcome_id_bytes("nothex").is_err());
        let token = "01".repeat(32);
        assert_eq!(rejoin_token_bytes(&token), Ok(vec![1; 32]));
        for bad in ["", "01", &"01".repeat(33), &"zz".repeat(32)] {
            let refused = rejoin_token_bytes(bad).expect_err("refused");
            assert_eq!(refused.code(), "InvalidHex");
        }
    }
}
