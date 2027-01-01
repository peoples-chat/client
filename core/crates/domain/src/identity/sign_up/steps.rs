// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// (CreateIdentityServicing)
//! What a sign-up needs done, one step each: the app does them with MDK (`api/sign_up.rs`), a test with a script. No
//! rule is in them.

use async_trait::async_trait;

use super::journal::{ProfilePhoto, SignUpAccount};
use crate::{
    accounts::{AccountSetupReadiness, UserProfile},
    subscriptions::OpenError,
};

#[async_trait]
pub trait SignUpSteps: Send + Sync {
    async fn list_accounts(&self) -> Result<Vec<SignUpAccount>, OpenError>;
    async fn load_profile(&self, account_id_hex: &str) -> Result<Option<UserProfile>, OpenError>;
    /// Removes the account and its data from this device, without the network: it was made offline, maybe, and has
    /// nothing to leave.
    async fn remove_account(&self, account: &SignUpAccount) -> Result<(), OpenError>;
    /// The account, and what its setup publishes: not what was asked for when an earlier setup was resumed.
    async fn create_identity(
        &self,
        profile: Option<UserProfile>,
    ) -> Result<(SignUpAccount, UserProfile), OpenError>;
    /// Starts MDK again when the setup is still `localReady` or `publishing`, which resumes it.
    async fn resume_setup(&self, account_ref: &str) -> Result<(), OpenError>;
    async fn readiness(&self, account_ref: &str) -> Result<AccountSetupReadiness, OpenError>;
    /// The address of the uploaded photo.
    async fn upload_photo(
        &self,
        account_ref: &str,
        photo: &ProfilePhoto,
    ) -> Result<String, OpenError>;
    async fn publish_profile(
        &self,
        account_ref: &str,
        profile: UserProfile,
    ) -> Result<(), OpenError>;
    /// Its note to self, pinned (#395). Once: one there already is kept.
    async fn make_note_to_self(&self, account: &SignUpAccount) -> Result<(), OpenError>;
}
