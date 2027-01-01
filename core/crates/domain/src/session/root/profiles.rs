// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AccountsView.swift (switcherAccounts, Status)
//! The profiles the settings show (S-33): which are in the switcher and in what order, which are the others beside the
//! active one, which only their key brings back, and how a row is marked. Of the newest list of the accounts the core
//! read or told, whose names and pictures the page shows: here they are named by their refs.

use serde::Serialize;
use specta::Type;

use crate::{accounts::AccountItem, ipc::redact};

/// What a row of the switcher says of its profile besides its name. Being the active one outranks the other.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProfileMark {
    Active,
    /// Its private key is not on this device.
    ReadOnly,
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootProfile {
    pub account_ref: String,
    pub mark: Option<ProfileMark>,
}
redact!(RootProfile);

#[derive(Clone, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RootProfiles {
    /// The signed-in accounts, the active one first: the switcher, and the choice after signing out.
    pub signed_in: Vec<RootProfile>,
    /// What the switcher offers besides the active one: the signed-in others, then those whose key is missing. The
    /// settings' home has "Switch profile" while there is one (#529).
    pub others: Vec<String>,
    /// Signed out because their private key is not on this device: only signing in with it brings them back. Other
    /// signed-out accounts stay out of sight.
    pub key_missing: Vec<String>,
}
redact!(RootProfiles);

/// `active` is the active account's ref.
pub(super) fn profiles_of(accounts: &[AccountItem], active: Option<&str>) -> RootProfiles {
    let is_active = |item: &AccountItem| Some(item.label.as_str()) == active;
    let signed_in = || accounts.iter().filter(|item| !item.signed_out);
    let key_missing: Vec<String> = accounts
        .iter()
        .filter(|item| item.signed_out && item.key_missing && !item.unlinked)
        .map(|item| item.label.clone())
        .collect();
    let mark = |item: &AccountItem| {
        if is_active(item) {
            Some(ProfileMark::Active)
        } else if item.local_signing {
            None
        } else {
            Some(ProfileMark::ReadOnly)
        }
    };
    RootProfiles {
        signed_in: signed_in()
            .filter(|item| is_active(item))
            .chain(signed_in().filter(|item| !is_active(item)))
            .map(|item| RootProfile {
                account_ref: item.label.clone(),
                mark: mark(item),
            })
            .collect(),
        others: signed_in()
            .filter(|item| !is_active(item))
            .map(|item| item.label.clone())
            .chain(key_missing.iter().cloned())
            .collect(),
        key_missing,
    }
}

#[cfg(test)]
mod tests {
    //! From what was the page's src/features/settings/account/rules.test.ts (after whitenoise-ios AccountsViewTests).

    use super::*;

    fn account(label: &str, signed_out: bool) -> AccountItem {
        AccountItem {
            label: label.to_owned(),
            account_id_hex: format!("{label}{label}"),
            npub: Some(format!("npub1{label}")),
            display_name: Some(label.to_owned()),
            picture_url: None,
            local_signing: true,
            external_signing: false,
            signed_out,
            running: !signed_out,
            unlinked: false,
            key_missing: false,
        }
    }

    fn signed_in(accounts: &[AccountItem], active: Option<&str>) -> Vec<String> {
        profiles_of(accounts, active)
            .signed_in
            .into_iter()
            .map(|profile| profile.account_ref)
            .collect()
    }

    #[test]
    fn the_switcher_has_no_signed_out_profiles_and_the_active_one_first() {
        let (a, b, c) = (
            account("a", false),
            account("b", false),
            account("c", false),
        );
        let b_out = account("b", true);
        assert_eq!(
            signed_in(&[a.clone(), b_out, c.clone()], Some("a")),
            ["a", "c"]
        );
        assert_eq!(
            signed_in(&[a.clone(), b.clone(), c.clone()], Some("c")),
            ["c", "a", "b"]
        );
        assert_eq!(signed_in(&[account("a", true), b, c], None), ["b", "c"]);
    }

    #[test]
    fn a_row_is_marked_active_before_read_only() {
        let mut read_only = account("a", false);
        read_only.local_signing = false;
        let mut other = read_only.clone();
        other.label = "b".to_owned();
        let own = account("c", false);
        let marks: Vec<_> = profiles_of(&[read_only, other, own], Some("a"))
            .signed_in
            .into_iter()
            .map(|profile| profile.mark)
            .collect();
        assert_eq!(
            marks,
            [Some(ProfileMark::Active), Some(ProfileMark::ReadOnly), None]
        );
    }

    #[test]
    fn the_others_are_the_signed_in_ones_then_those_whose_key_is_missing_and_no_other_signed_out_one()
     {
        let mut missing = account("m", true);
        missing.key_missing = true;
        let mut unlinked = account("u", true);
        unlinked.key_missing = true;
        unlinked.unlinked = true;
        let accounts = [
            missing,
            account("a", false),
            account("out", true),
            unlinked,
            account("b", false),
        ];
        let profiles = profiles_of(&accounts, Some("a"));
        assert_eq!(profiles.others, ["b", "m"]);
        assert_eq!(profiles.key_missing, ["m"]);
        assert_eq!(profiles_of(&accounts, None).others, ["a", "b", "m"]);
    }

    #[test]
    fn they_are_in_camel_case_and_not_in_debug_output() {
        let profiles = profiles_of(&[account("a", false)], Some("a"));
        assert_eq!(
            serde_json::to_value(&profiles).expect("json"),
            serde_json::json!({
                "signedIn": [{ "accountRef": "a", "mark": "active" }],
                "others": [],
                "keyMissing": []
            })
        );
        assert_eq!(format!("{profiles:?}"), "RootProfiles { .. }");
    }
}
