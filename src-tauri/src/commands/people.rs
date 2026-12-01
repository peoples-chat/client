// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi (normalize_member_ref).
//! People: directory, profiles, follows, avatars.

use crate::{
    error::CommandError,
    ids::{self, MemberRef},
};

/// The person named by a hex account id or an `npub`, alone or in a `nostr:` or `marmot://profile/` link.
#[tauri::command]
#[specta::specta]
pub fn normalize_member_ref(member_ref: String) -> Result<MemberRef, CommandError> {
    ids::normalize_member_ref(&member_ref)
}

area_commands!($ people [normalize_member_ref]);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_outcomes_cross_as_the_front_end_expects_them() {
        let account = "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
        let member = normalize_member_ref(account.into()).expect("member");
        assert_eq!(
            serde_json::to_value(member).expect("serialise"),
            serde_json::json!({
                "memberRef": account,
                "accountIdHex": account,
                "npub": "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d",
            })
        );
        let error = normalize_member_ref("nobody".into()).expect_err("refused");
        assert_eq!(
            serde_json::to_value(error).expect("serialise")["code"],
            "InvalidIdentity"
        );
    }
}
