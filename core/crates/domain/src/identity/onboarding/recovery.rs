// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/OnboardingRecoveryPresentation.swift,
// OnboardingRecoverySection.swift (what its actions do) and whitenoise-ios/whitenoise-ios/Core/AppState.swift
// (recoverOnboardingSetup, removeOnboardingRecoveryAccount)
//! The profiles on this device that cannot be opened, before the key form: their setup cannot be read (`broken`), or
//! they only need their key again (`ready`). A setup is reset or the profile removed from here; what the recovery did
//! is kept for as long as the app runs.

use std::{
    collections::BTreeSet,
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::Serialize;
use specta::Type;

use crate::{
    accounts::{AccountItem, UserProfile},
    ipc::redact,
    onboarding::{AccountOnboarding, AccountOnboardingState},
};

/// A profile as it is shown before it is signed in.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryProfile {
    pub account: AccountItem,
    /// What its owner published, as far as it is known here. Never the account's label.
    pub name: Option<String>,
    /// Its Nostr address (NIP-05), when it is one.
    pub address: Option<String>,
}
redact!(RecoveryProfile);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryProfiles {
    /// Their setup cannot be read: reset it, or remove the profile.
    pub broken: Vec<RecoveryProfile>,
    /// They only need their key.
    pub ready: Vec<RecoveryProfile>,
}
redact!(RecoveryProfiles);

/// What the recovery did while the app runs.
#[derive(Default)]
pub struct Recoveries(Mutex<Done>);

#[derive(Default)]
struct Done {
    /// Reset, signed out: also ready when the accounts could not be listed again since.
    reset: Vec<AccountItem>,
    /// Reset to be removed, and still here: the user can remove them again, and they are not ready.
    to_remove: BTreeSet<String>,
}

impl Recoveries {
    fn done(&self) -> MutexGuard<'_, Done> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Which of `accounts` are broken and which ready, by what MDK lists of their setups (`listed`).
    pub(crate) fn sorted(
        &self,
        accounts: &[AccountItem],
        listed: &[AccountOnboarding],
    ) -> (Vec<AccountItem>, Vec<AccountItem>) {
        let done = self.done();
        let unread: BTreeSet<&str> = listed
            .iter()
            .filter(|it| matches!(it.state, AccountOnboardingState::RecoveryRequired))
            .map(|it| it.account_id_hex.as_str())
            .collect();
        let held_back: BTreeSet<&str> = listed
            .iter()
            .map(|it| it.account_id_hex.as_str())
            .chain(done.to_remove.iter().map(String::as_str))
            .collect();
        let broken = accounts
            .iter()
            .filter(|it| {
                unread.contains(it.account_id_hex.as_str())
                    || done.to_remove.contains(&it.account_id_hex)
            })
            .cloned()
            .collect();
        let reset = done.reset.iter().filter(|it| {
            accounts
                .iter()
                .all(|listed| listed.account_id_hex != it.account_id_hex)
        });
        let ready = accounts
            .iter()
            .chain(reset)
            .filter(|it| {
                it.local_signing && it.signed_out && !held_back.contains(it.account_id_hex.as_str())
            })
            .cloned()
            .collect();
        (broken, ready)
    }

    /// Whether `account_id_hex` was reset to be removed and is still here: it needs no reset again.
    pub(crate) fn to_remove(&self, account_id_hex: &str) -> bool {
        self.done().to_remove.contains(account_id_hex)
    }

    pub(crate) fn mark_to_remove(&self, account_id_hex: &str) {
        self.done().to_remove.insert(account_id_hex.to_owned());
    }

    /// Recovered: no longer to be removed, and ready.
    pub(crate) fn recovered(&self, account: &AccountItem) {
        let mut done = self.done();
        done.to_remove.remove(&account.account_id_hex);
        done.reset
            .retain(|it| it.account_id_hex != account.account_id_hex);
        done.reset.push(AccountItem {
            signed_out: true,
            running: false,
            ..account.clone()
        });
    }

    pub(crate) fn removed(&self, account_id_hex: &str) {
        let mut done = self.done();
        done.to_remove.remove(account_id_hex);
        done.reset.retain(|it| it.account_id_hex != account_id_hex);
    }
}

/// `account` with what its owner published.
pub(crate) fn shown(account: AccountItem, profile: Option<&UserProfile>) -> RecoveryProfile {
    let name = profile.and_then(|it| {
        pc_rules::text::display_name(it.display_name.as_deref())
            .or_else(|| pc_rules::text::display_name(it.name.as_deref()))
    });
    let address = profile
        .and_then(|it| it.nip05.as_deref())
        .and_then(pc_rules::address::profile_address)
        .map(|(name, domain)| format!("{name}@{domain}"));
    RecoveryProfile {
        account,
        name,
        address,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: &str, signed_out: bool) -> AccountItem {
        AccountItem {
            label: format!("label of {id}"),
            account_id_hex: id.to_owned(),
            npub: None,
            display_name: Some(format!("label of {id}")),
            picture_url: None,
            local_signing: true,
            external_signing: false,
            signed_out,
            running: !signed_out,
            unlinked: false,
            key_missing: false,
        }
    }

    fn listed(id: &str, state: AccountOnboardingState) -> AccountOnboarding {
        AccountOnboarding {
            account_id_hex: id.to_owned(),
            state,
        }
    }

    fn ids(accounts: &[AccountItem]) -> Vec<&str> {
        accounts
            .iter()
            .map(|it| it.account_id_hex.as_str())
            .collect()
    }

    #[test]
    fn broken_profiles_are_those_whose_setup_cannot_be_read_and_ready_ones_only_need_their_key() {
        let recoveries = Recoveries::default();
        let remote = AccountItem {
            local_signing: false,
            ..account("remote", true)
        };
        let accounts = [
            account("broken", false),
            account("unread", true),
            account("out", true),
            account("in", false),
            remote,
        ];
        let setups = [
            listed("broken", AccountOnboardingState::RecoveryRequired),
            listed("unread", AccountOnboardingState::Unreadable),
        ];
        let (broken, ready) = recoveries.sorted(&accounts, &setups);
        assert_eq!(ids(&broken), ["broken"]);
        // A setup that could not be read this time is neither; one signed in, or without its key here, needs nothing.
        assert_eq!(ids(&ready), ["out"]);
    }

    #[test]
    fn what_the_recovery_did_counts_until_the_accounts_say_otherwise() {
        let recoveries = Recoveries::default();
        let broken = account("broken", false);
        recoveries.mark_to_remove("broken");
        assert!(recoveries.to_remove("broken"));
        // Reset to be removed: still broken, and not ready, though it is signed out now.
        let signed_out = [account("broken", true)];
        let (to_remove, ready) = recoveries.sorted(&signed_out, &[]);
        assert_eq!((ids(&to_remove), ids(&ready)), (vec!["broken"], vec![]));

        // Recovered: ready, also while the accounts cannot list it.
        recoveries.recovered(&broken);
        assert!(!recoveries.to_remove("broken"));
        let (none, ready) = recoveries.sorted(&[], &[]);
        assert_eq!((ids(&none), ids(&ready)), (vec![], vec!["broken"]));
        assert!(ready[0].signed_out && !ready[0].running);
        let (_, listed_once) = recoveries.sorted(&signed_out, &[]);
        assert_eq!(ids(&listed_once), ["broken"]);

        recoveries.removed("broken");
        assert!(recoveries.sorted(&[], &[]).1.is_empty());
    }

    #[test]
    fn a_profile_is_shown_by_what_its_owner_published_never_by_its_label() {
        let profile = UserProfile {
            display_name: Some("  \u{200B}  ".to_owned()),
            name: Some(" Ana\nLund ".to_owned()),
            nip05: Some("Ana@Example.COM".to_owned()),
            ..UserProfile::default()
        };
        let shown = shown(account("a", true), Some(&profile));
        assert_eq!(shown.name.as_deref(), Some("Ana Lund"));
        assert_eq!(shown.address.as_deref(), Some("ana@example.com"));
        let local = UserProfile {
            nip05: Some("ana@localhost".to_owned()),
            ..UserProfile::default()
        };
        let unknown = super::shown(account("a", true), Some(&local));
        assert_eq!((unknown.name, unknown.address), (None, None));
        assert_eq!(super::shown(account("a", true), None).name, None);
    }
}
