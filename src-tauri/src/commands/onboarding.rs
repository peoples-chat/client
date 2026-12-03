// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/onboarding.rs
//! Importing a key, and the account setup check. See docs/account-setup.md.

use tauri::State;
use zeroize::Zeroizing;

use crate::{
    accounts::{Accounts, UserProfile},
    ipc::U64Text,
    onboarding::{
        self, AccountOnboarding, BegunOnboarding, CancelledOnboarding, Onboarding,
        OnboardingSnapshot, OnboardingStep, RecoveredOnboarding,
        protected_key::{self, ProtectedKeyOutcome},
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// The accounts that cannot be used yet: their setup is not finished, or cannot be read.
#[tauri::command]
#[specta::specta]
pub async fn list_onboarding(
    runtime: State<'_, AppRuntime>,
) -> Result<Vec<AccountOnboarding>, OpenError> {
    onboarding::list(&runtime).await
}

/// Signs in with a private key (`nsec1…`), and makes its account the active one. Nothing is published yet.
#[tauri::command]
#[specta::specta]
pub async fn begin_onboarding(
    nsec: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<BegunOnboarding, OpenError> {
    Box::pin(onboarding::begin(
        &runtime,
        &session,
        &accounts,
        Zeroizing::new(nsec),
    ))
    .await
}

/// The saved setup, or none when the account needs none.
#[tauri::command]
#[specta::specta]
pub async fn onboarding_snapshot(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<Option<OnboardingSnapshot>, OpenError> {
    let snapshot = Onboarding::of(&runtime, &account_ref)
        .await?
        .snapshot()
        .await?;
    Ok(snapshot.map(Into::into))
}

/// Whether the saved setup cannot be read and has to be reset.
#[tauri::command]
#[specta::specta]
pub async fn onboarding_recovery_required(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
) -> Result<bool, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    Ok(onboarding.recovery_required().await?)
}

/// Follows the active account's setup. `OnboardingActionUnavailable` when it has none.
#[tauri::command]
#[specta::specta]
pub async fn open_onboarding(
    scope_id: U64Text,
    channel: SubscriptionChannel<OnboardingSnapshot>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<OnboardingSnapshot>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let onboarding = Onboarding::of(&runtime, &scope.account().account_ref).await?;
    let source = onboarding.subscribe().await?;
    registry.open(
        ticket,
        Opening {
            snapshot: source.snapshot.clone(),
            source,
            commands: (),
            convert: OnboardingSnapshot::from,
            sink: channel,
        },
    )
}

/// Runs the checks as far as they go without the user. Call it when the setup is shown, and after each other command.
#[tauri::command]
#[specta::specta]
pub async fn advance_onboarding(
    account_ref: String,
    acknowledge_single_device: bool,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.advance(acknowledge_single_device).await;
    onboarding.answer(&accounts, answered).await
}

/// Runs the pending checks until one needs the user.
#[tauri::command]
#[specta::specta]
pub async fn run_onboarding(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.run().await;
    onboarding.answer(&accounts, answered).await
}

/// Checks a step and those after it again, or finishes an approved publication.
#[tauri::command]
#[specta::specta]
pub async fn retry_onboarding_step(
    account_ref: String,
    step: OnboardingStep,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.retry(step.into()).await;
    onboarding.answer(&accounts, answered).await
}

/// Skips the profile or the follows.
#[tauri::command]
#[specta::specta]
pub async fn continue_onboarding_without(
    account_ref: String,
    step: OnboardingStep,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.continue_without(step.into()).await;
    onboarding.answer(&accounts, answered).await
}

/// Looks for the account's settings on these relays, and nowhere else. Publishes nothing.
#[tauri::command]
#[specta::specta]
pub async fn set_onboarding_discovery_relays(
    account_ref: String,
    discovery_relays: Vec<String>,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.set_discovery_relays(discovery_relays).await;
    onboarding.answer(&accounts, answered).await
}

/// The same with the app's own relays.
#[tauri::command]
#[specta::specta]
pub async fn search_onboarding_default_relays(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.search_default_relays().await;
    onboarding.answer(&accounts, answered).await
}

/// Proposes the recommended relays beside those that are there.
#[tauri::command]
#[specta::specta]
pub async fn propose_onboarding_recommended_relays(
    account_ref: String,
    step: OnboardingStep,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.propose_relays(step.into(), None).await;
    onboarding.answer(&accounts, answered).await
}

/// Proposes an edited list. Inbox relays are the read relays, without write relays.
#[tauri::command]
#[specta::specta]
pub async fn propose_onboarding_relays(
    account_ref: String,
    step: OnboardingStep,
    read_relays: Vec<String>,
    write_relays: Vec<String>,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let selection = Some((read_relays, write_relays));
    let answered = onboarding.propose_relays(step.into(), selection).await;
    onboarding.answer(&accounts, answered).await
}

/// Proposes the smallest change that repairs the list.
#[tauri::command]
#[specta::specta]
pub async fn propose_onboarding_relay_repair(
    account_ref: String,
    step: OnboardingStep,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.propose_relay_repair(step.into()).await;
    onboarding.answer(&accounts, answered).await
}

#[tauri::command]
#[specta::specta]
pub async fn propose_onboarding_profile(
    account_ref: String,
    profile: UserProfile,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.propose_profile(profile).await;
    onboarding.answer(&accounts, answered).await
}

/// `follows` are hex account ids.
#[tauri::command]
#[specta::specta]
pub async fn propose_onboarding_follows(
    account_ref: String,
    follows: Vec<String>,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.propose_follows(follows).await;
    onboarding.answer(&accounts, answered).await
}

/// Proposes the recommended relays and publishes them. A proposal built on an inconclusive check is left for the user to
/// approve.
#[tauri::command]
#[specta::specta]
pub async fn use_onboarding_recommended_relays(
    account_ref: String,
    step: OnboardingStep,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.use_recommended_relays(step.into()).await;
    onboarding.answer(&accounts, answered).await
}

/// Proposes the profile and publishes it. One whose publication was interrupted is finished with a retry of the step.
#[tauri::command]
#[specta::specta]
pub async fn save_onboarding_profile(
    account_ref: String,
    profile: UserProfile,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.save_profile(profile).await;
    onboarding.answer(&accounts, answered).await
}

/// Publishes the proposal. `revision` and `recovery_epoch` are those of the snapshot the user saw it in.
#[tauri::command]
#[specta::specta]
pub async fn approve_onboarding_repair(
    account_ref: String,
    revision: U64Text,
    recovery_epoch: Option<String>,
    accept_inconclusive_check: bool,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding
        .approve_repair(
            revision.0,
            recovery_epoch.as_deref(),
            accept_inconclusive_check,
        )
        .await;
    onboarding.answer(&accounts, answered).await
}

/// Withdraws a proposal that was not approved.
#[tauri::command]
#[specta::specta]
pub async fn cancel_onboarding_repair(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding.cancel_repair().await;
    onboarding.answer(&accounts, answered).await
}

/// Continue anyway, for the notice about this device. `revision` and `recovery_epoch` are those of the snapshot the user
/// saw it in.
#[tauri::command]
#[specta::specta]
pub async fn acknowledge_onboarding_single_device(
    account_ref: String,
    revision: U64Text,
    recovery_epoch: Option<String>,
    runtime: State<'_, AppRuntime>,
    accounts: State<'_, Accounts>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(&runtime, &account_ref).await?;
    let answered = onboarding
        .acknowledge_single_device(revision.0, recovery_epoch.as_deref())
        .await;
    onboarding.answer(&accounts, answered).await
}

/// Cancels the sign-in. The account stays here, signed out.
#[tauri::command]
#[specta::specta]
pub async fn cancel_onboarding(
    account_ref: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<CancelledOnboarding, OpenError> {
    onboarding::cancel(&runtime, &session, &accounts, &account_ref).await
}

/// Resets a setup that cannot be read, after the user accepted that only the latest recovery is kept. The account is
/// signed out, and needs its private key again.
#[tauri::command]
#[specta::specta]
pub async fn recover_onboarding(
    account_ref: String,
    acknowledge_latest_only_evidence: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    accounts: State<'_, Accounts>,
) -> Result<RecoveredOnboarding, OpenError> {
    onboarding::recover(
        &runtime,
        &session,
        &accounts,
        &account_ref,
        acknowledge_latest_only_evidence,
    )
    .await
}

/// The clipboard's generation at a paste of a private key (`SensitiveClipboard.capture`); none where the system does not
/// count the clipboard's changes. The clipboard's text is not read.
#[tauri::command]
#[specta::specta]
pub fn pasted_key_generation() -> Option<u32> {
    onboarding::clipboard::system_generation()
}

/// Takes a pasted private key off the clipboard once it was used, when the clipboard has not changed since the paste
/// (`SensitiveClipboard.clear(matching:)`). True when it was cleared.
#[tauri::command]
#[specta::specta]
pub fn clear_pasted_key(generation: u32) -> bool {
    onboarding::clipboard::clear_system(generation)
}

/// Opens the password-protected copy of a key (NIP-49, `ncryptsec1…`) that was pasted, opened as a file or scanned. Neither
/// the copy, the password nor the key is logged or kept.
#[tauri::command]
#[specta::specta]
pub async fn open_protected_key(text: String, password: String) -> ProtectedKeyOutcome {
    let text = Zeroizing::new(text);
    let password = Zeroizing::new(password);
    tauri::async_runtime::spawn_blocking(move || protected_key::open(&text, &password))
        .await
        .unwrap_or(ProtectedKeyOutcome::NotAKey)
}

area_commands!($ onboarding [
    pasted_key_generation,
    open_protected_key,
    clear_pasted_key,
    list_onboarding,
    begin_onboarding,
    onboarding_snapshot,
    onboarding_recovery_required,
    open_onboarding,
    advance_onboarding,
    run_onboarding,
    retry_onboarding_step,
    continue_onboarding_without,
    set_onboarding_discovery_relays,
    search_onboarding_default_relays,
    propose_onboarding_recommended_relays,
    propose_onboarding_relays,
    propose_onboarding_relay_repair,
    propose_onboarding_profile,
    propose_onboarding_follows,
    use_onboarding_recommended_relays,
    save_onboarding_profile,
    approve_onboarding_repair,
    cancel_onboarding_repair,
    acknowledge_onboarding_single_device,
    cancel_onboarding,
    recover_onboarding,
]);

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../onboarding/command_tests.rs"]
mod command_tests;
