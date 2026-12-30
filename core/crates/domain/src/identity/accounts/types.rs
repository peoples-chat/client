// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/account.rs, and
// whitenoise-mac/whitenoise-mac/Models/MessengerModels.swift (AccountItem)
//! What the accounts area puts on the wire.

use marmot_app::{UserProfileMetadata, WipeOutcome as NativeWipe};
use serde::{Deserialize, Serialize};
use specta::Type;
use zeroize::Zeroizing;

use crate::{
    ipc::{U64Text, redact},
    scope::{AccountScopeInfo, ScopeAccount},
};

/// An account on this device, with the name and picture it is shown with.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountItem {
    /// What commands take as `accountRef`.
    pub label: String,
    pub account_id_hex: String,
    pub npub: Option<String>,
    /// The profile's name, or the account's label. None when only its key is known.
    pub display_name: Option<String>,
    /// From the profile, so not to be trusted: fetch it through MDK only.
    pub picture_url: Option<String>,
    /// Its private key is on this device.
    pub local_signing: bool,
    pub external_signing: bool,
    /// Its data is kept here, but it is not active until it is signed in again.
    pub signed_out: bool,
    pub running: bool,
    /// Another of the account's devices unlinked this one. It stays signed out, and can only be removed.
    pub unlinked: bool,
    /// Signed out because its private key is not on this device: it comes back when it is signed in with its key again.
    pub key_missing: bool,
}
redact!(AccountItem);

impl AccountItem {
    pub fn scope_account(&self) -> ScopeAccount {
        ScopeAccount {
            account_ref: self.label.clone(),
            account_id_hex: self.account_id_hex.clone(),
        }
    }
}

/// The accounts, in MDK's order. A list with a lower revision than one already shown is old: ignore it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountList {
    pub revision: U64Text,
    pub accounts: Vec<AccountItem>,
}
redact!(AccountList);

impl AccountList {
    pub fn is_signed_in(&self, account_id_hex: &str) -> bool {
        self.accounts
            .iter()
            .any(|account| account.account_id_hex == account_id_hex && !account.signed_out)
    }
}

/// The accounts changed: one was added, removed, signed in or signed out.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountsChanged {
    pub list: AccountList,
}
redact!(AccountsChanged);

/// A command of this area, or an unlink, changed the active account.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountScopeChanged {
    /// None when no account is active.
    pub scope: Option<AccountScopeInfo>,
}
redact!(AccountScopeChanged);

/// An account and its data left this device, by any path: deleted, removed here only, wiped after an unlink, or
/// erased with everything else. What the front end keeps of it goes too. Comes before the `accountsChanged` without it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountRemoved {
    /// What it was known by in commands, and so in the front end's own keys.
    pub label: String,
    pub account_id_hex: String,
}
redact!(AccountRemoved);

/// Where the app goes after the accounts changed. Which account is active next is the front end's choice: the back end
/// never activates another one by itself.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AccountNext {
    /// The active account is signed in: the same one as before, or one the user switched to meanwhile.
    Stay,
    /// No account is active, and one or more are signed in.
    Choose,
    /// No account is signed in.
    Onboarding,
}
redact!(AccountNext);

/// A profile (Nostr kind 0).
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub name: Option<String>,
    pub display_name: Option<String>,
    pub about: Option<String>,
    pub picture: Option<String>,
    pub banner: Option<String>,
    pub nip05: Option<String>,
    pub lud16: Option<String>,
}
redact!(UserProfile);

impl From<UserProfileMetadata> for UserProfile {
    fn from(value: UserProfileMetadata) -> Self {
        Self {
            name: value.name,
            display_name: value.display_name,
            about: value.about,
            picture: value.picture,
            banner: value.banner,
            nip05: value.nip05,
            lud16: value.lud16,
        }
    }
}

impl From<UserProfile> for UserProfileMetadata {
    fn from(value: UserProfile) -> Self {
        Self {
            name: value.name,
            display_name: value.display_name,
            about: value.about,
            picture: value.picture,
            banner: value.banner,
            nip05: value.nip05,
            lud16: value.lud16,
            created_at: 0,
            source_relays: Vec::new(),
            extra: Default::default(),
        }
    }
}

/// How far an account's setup is. Only `networkReady` can be invited.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AccountSetupReadiness {
    Initializing,
    LocalReady,
    Publishing,
    NetworkReady,
    RecoveryRequired,
}

impl From<marmot_app::AccountSetupReadiness> for AccountSetupReadiness {
    fn from(value: marmot_app::AccountSetupReadiness) -> Self {
        use marmot_app::AccountSetupReadiness as Native;
        match value {
            Native::Initializing => Self::Initializing,
            Native::LocalReady => Self::LocalReady,
            Native::Publishing => Self::Publishing,
            Native::NetworkReady => Self::NetworkReady,
            Native::RecoveryRequired => Self::RecoveryRequired,
        }
    }
}

/// An account that was signed in or created.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SignedInAccount {
    pub account: AccountItem,
    /// None when the user switched to another account meanwhile, or the page was replaced.
    pub scope: Option<AccountScopeInfo>,
}
redact!(SignedInAccount);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CreatedIdentity {
    pub account: AccountItem,
    pub scope: Option<AccountScopeInfo>,
    /// What setup publishes. Not what was asked for when MDK resumed an earlier setup.
    pub profile: UserProfile,
    pub readiness: AccountSetupReadiness,
}
redact!(CreatedIdentity);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GroupLeaveFailure {
    pub group_id_hex: String,
    /// For diagnostics, never for the screen.
    pub reason: String,
}
redact!(GroupLeaveFailure);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RelayFailure {
    pub event_id_hex: String,
    /// For diagnostics, never for the screen.
    pub reason: String,
}
redact!(RelayFailure);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalCleanupReport {
    pub completed: bool,
    /// For diagnostics, never for the screen.
    pub reason: Option<String>,
}
redact!(LocalCleanupReport);

/// What signing out did. Failures are final: MDK does not try them again.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SignOutOutcome {
    pub key_packages_deleted: u32,
    pub key_package_failures: Vec<RelayFailure>,
    pub local_cleanup: LocalCleanupReport,
}
redact!(SignOutOutcome);

/// What each stage of removing an account's data did.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WipeOutcome {
    pub groups_left: u32,
    pub group_leave_failures: Vec<GroupLeaveFailure>,
    pub key_packages_deleted: u32,
    pub key_package_failures: Vec<RelayFailure>,
    pub local_cleanup: LocalCleanupReport,
    /// Chats the account's other devices take this one out of.
    pub groups_left_to_siblings: u32,
    /// The account's other devices could not be asked. They may list this one until the user removes it there.
    pub siblings_not_reached: bool,
}
redact!(WipeOutcome);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SignedOutAccount {
    /// False when the cleanup stopped before the account was signed out: it is still signed in here, and signing out
    /// can be tried again.
    pub signed_out: bool,
    /// None when another device had signed it out already.
    pub outcome: Option<SignOutOutcome>,
    pub next: AccountNext,
}
redact!(SignedOutAccount);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemovedAccount {
    /// False when its data is still here and it can be tried again.
    pub removed: bool,
    /// None when there was nothing to tell the network.
    pub outcome: Option<WipeOutcome>,
    pub next: AccountNext,
}
redact!(RemovedAccount);

/// A private key, raw or encrypted. Show it for a moment and let go of it: its memory is wiped when it is dropped, once
/// it was sent (White Noise keeps secrets in `Zeroizing` the same way). It crosses as plain text.
#[derive(Clone, PartialEq, Eq, Type)]
#[specta(transparent)]
pub struct SecretText(#[specta(type = String)] pub Zeroizing<String>);
redact!(SecretText);

impl SecretText {
    pub fn new(text: impl Into<String>) -> Self {
        Self(Zeroizing::new(text.into()))
    }
}

impl Serialize for SecretText {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.0)
    }
}

fn relay_failures(failures: Vec<marmot_app::RelayFailure>) -> Vec<RelayFailure> {
    failures
        .into_iter()
        .map(|failure| RelayFailure {
            event_id_hex: failure.event_id_hex,
            reason: failure.reason,
        })
        .collect()
}

impl From<marmot_app::LocalCleanupReport> for LocalCleanupReport {
    fn from(value: marmot_app::LocalCleanupReport) -> Self {
        Self {
            completed: value.completed,
            reason: value.reason,
        }
    }
}

impl From<marmot_app::SignOutOutcome> for SignOutOutcome {
    fn from(value: marmot_app::SignOutOutcome) -> Self {
        Self {
            key_packages_deleted: value.key_packages_deleted,
            key_package_failures: relay_failures(value.key_package_failures),
            local_cleanup: value.local_cleanup.into(),
        }
    }
}

impl From<NativeWipe> for WipeOutcome {
    fn from(value: NativeWipe) -> Self {
        Self {
            groups_left: value.groups_left,
            group_leave_failures: value
                .group_leave_failures
                .into_iter()
                .map(|failure| GroupLeaveFailure {
                    group_id_hex: failure.group_id_hex,
                    reason: failure.reason,
                })
                .collect(),
            key_packages_deleted: value.key_packages_deleted,
            key_package_failures: relay_failures(value.key_package_failures),
            local_cleanup: value.local_cleanup.into(),
            groups_left_to_siblings: value.groups_left_to_siblings,
            siblings_not_reached: value.siblings_not_reached,
        }
    }
}
