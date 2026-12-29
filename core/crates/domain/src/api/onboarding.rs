// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/onboarding.rs
//! Importing a key, and the account setup check. See docs/account-setup.md.

use zeroize::Zeroizing;

use crate::{
    Core,
    onboarding::{self, Onboarding, clipboard, protected_key},
    subscriptions::Opening,
};
pub use crate::{
    accounts::UserProfile,
    api::Sink,
    ipc::U64Text,
    onboarding::{
        AccountOnboarding, BegunOnboarding, CancelledOnboarding, OnboardingSnapshot,
        OnboardingStep, RecoveredOnboarding, protected_key::ProtectedKeyOutcome,
    },
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ onboarding as onboarding_api;
    /// The clipboard's generation at a paste of a private key (`SensitiveClipboard.capture`); none where the system does not
    /// count the clipboard's changes. The clipboard's text is not read.
    fn pasted_key_generation(core) -> Option<u32>;

    /// Opens the password-protected copy of a key (NIP-49, `ncryptsec1…`) that was pasted, opened as a file or scanned. Neither
    /// the copy, the password nor the key is logged or kept.
    async fn open_protected_key(core, text: String, password: String) -> ProtectedKeyOutcome;

    /// Takes a pasted private key off the clipboard once it was used, when the clipboard has not changed since the paste
    /// (`SensitiveClipboard.clear(matching:)`). True when it was cleared.
    fn clear_pasted_key(core, generation: u32) -> bool;

    /// The accounts that cannot be used yet: their setup is not finished, or cannot be read.
    async fn list_onboarding(core) -> Result<Vec<AccountOnboarding>, OpenError>;

    /// Signs in with a private key (`nsec1…`), and makes its account the active one. Nothing is published yet.
    async fn begin_onboarding(core, nsec: String) -> Result<BegunOnboarding, OpenError>;

    /// The saved setup, or none when the account needs none.
    async fn onboarding_snapshot(core, account_ref: String) -> Result<Option<OnboardingSnapshot>, OpenError>;

    /// Whether the saved setup cannot be read and has to be reset.
    async fn onboarding_recovery_required(core, account_ref: String) -> Result<bool, OpenError>;

    /// Follows the active account's setup. `OnboardingActionUnavailable` when it has none.
    async fn open_onboarding(core, scope_id: U64Text, channel: Sink<OnboardingSnapshot>)
        -> Result<OpenedSubscription<OnboardingSnapshot>, OpenError>;

    /// Runs the checks as far as they go without the user. Call it when the setup is shown, and after each other command.
    async fn advance_onboarding(core, account_ref: String, acknowledge_single_device: bool)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Runs the pending checks until one needs the user.
    async fn run_onboarding(core, account_ref: String) -> Result<OnboardingSnapshot, OpenError>;

    /// Checks a step and those after it again, or finishes an approved publication.
    async fn retry_onboarding_step(core, account_ref: String, step: OnboardingStep)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Skips the profile or the follows.
    async fn continue_onboarding_without(core, account_ref: String, step: OnboardingStep)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Looks for the account's settings on these relays, and nowhere else. Publishes nothing.
    async fn set_onboarding_discovery_relays(core, account_ref: String, discovery_relays: Vec<String>)
        -> Result<OnboardingSnapshot, OpenError>;

    /// The same with the app's own relays.
    async fn search_onboarding_default_relays(core, account_ref: String) -> Result<OnboardingSnapshot, OpenError>;

    /// Proposes the recommended relays beside those that are there.
    async fn propose_onboarding_recommended_relays(core, account_ref: String, step: OnboardingStep)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Proposes an edited list. Inbox relays are the read relays, without write relays.
    async fn propose_onboarding_relays(core, account_ref: String, step: OnboardingStep, read_relays: Vec<String>,
        write_relays: Vec<String>) -> Result<OnboardingSnapshot, OpenError>;

    /// Proposes the smallest change that repairs the list.
    async fn propose_onboarding_relay_repair(core, account_ref: String, step: OnboardingStep)
        -> Result<OnboardingSnapshot, OpenError>;

    async fn propose_onboarding_profile(core, account_ref: String, profile: UserProfile)
        -> Result<OnboardingSnapshot, OpenError>;

    /// `follows` are hex account ids.
    async fn propose_onboarding_follows(core, account_ref: String, follows: Vec<String>)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Proposes the recommended relays and publishes them. A proposal built on an inconclusive check is left for the user to
    /// approve.
    async fn use_onboarding_recommended_relays(core, account_ref: String, step: OnboardingStep)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Proposes the profile and publishes it. One whose publication was interrupted is finished with a retry of the step.
    async fn save_onboarding_profile(core, account_ref: String, profile: UserProfile)
        -> Result<OnboardingSnapshot, OpenError>;

    /// Publishes the proposal. `revision` and `recovery_epoch` are those of the snapshot the user saw it in.
    async fn approve_onboarding_repair(core, account_ref: String, revision: U64Text, recovery_epoch: Option<String>,
        accept_inconclusive_check: bool) -> Result<OnboardingSnapshot, OpenError>;

    /// Withdraws a proposal that was not approved.
    async fn cancel_onboarding_repair(core, account_ref: String) -> Result<OnboardingSnapshot, OpenError>;

    /// Continue anyway, for the notice about this device. `revision` and `recovery_epoch` are those of the snapshot the user
    /// saw it in.
    async fn acknowledge_onboarding_single_device(core, account_ref: String, revision: U64Text,
        recovery_epoch: Option<String>) -> Result<OnboardingSnapshot, OpenError>;

    /// Cancels the sign-in. The account stays here, signed out.
    async fn cancel_onboarding(core, account_ref: String) -> Result<CancelledOnboarding, OpenError>;

    /// Resets a setup that cannot be read, after the user accepted that only the latest recovery is kept. The account is
    /// signed out, and needs its private key again.
    async fn recover_onboarding(core, account_ref: String, acknowledge_latest_only_evidence: bool)
        -> Result<RecoveredOnboarding, OpenError>;
}

pub async fn list_onboarding(core: &Core) -> Result<Vec<AccountOnboarding>, OpenError> {
    onboarding::list(core.runtime()).await
}

pub async fn begin_onboarding(core: &Core, nsec: String) -> Result<BegunOnboarding, OpenError> {
    Box::pin(onboarding::begin(
        core.runtime(),
        core.session(),
        core.accounts(),
        Zeroizing::new(nsec),
    ))
    .await
}

pub async fn onboarding_snapshot(
    core: &Core,
    account_ref: String,
) -> Result<Option<OnboardingSnapshot>, OpenError> {
    let snapshot = Onboarding::of(core.runtime(), &account_ref)
        .await?
        .snapshot()
        .await?;
    Ok(snapshot.map(Into::into))
}

pub async fn onboarding_recovery_required(
    core: &Core,
    account_ref: String,
) -> Result<bool, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    Ok(onboarding.recovery_required().await?)
}

pub async fn open_onboarding(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<OnboardingSnapshot>,
) -> Result<OpenedSubscription<OnboardingSnapshot>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let onboarding = Onboarding::of(core.runtime(), &scope.account().account_ref).await?;
    let source = onboarding.subscribe().await?;
    core.registry().open(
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

pub async fn advance_onboarding(
    core: &Core,
    account_ref: String,
    acknowledge_single_device: bool,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.advance(acknowledge_single_device).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn run_onboarding(
    core: &Core,
    account_ref: String,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.run().await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn retry_onboarding_step(
    core: &Core,
    account_ref: String,
    step: OnboardingStep,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.retry(step.into()).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn continue_onboarding_without(
    core: &Core,
    account_ref: String,
    step: OnboardingStep,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.continue_without(step.into()).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn set_onboarding_discovery_relays(
    core: &Core,
    account_ref: String,
    discovery_relays: Vec<String>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.set_discovery_relays(discovery_relays).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn search_onboarding_default_relays(
    core: &Core,
    account_ref: String,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.search_default_relays().await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn propose_onboarding_recommended_relays(
    core: &Core,
    account_ref: String,
    step: OnboardingStep,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.propose_relays(step.into(), None).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn propose_onboarding_relays(
    core: &Core,
    account_ref: String,
    step: OnboardingStep,
    read_relays: Vec<String>,
    write_relays: Vec<String>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let selection = Some((read_relays, write_relays));
    let answered = onboarding.propose_relays(step.into(), selection).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn propose_onboarding_relay_repair(
    core: &Core,
    account_ref: String,
    step: OnboardingStep,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.propose_relay_repair(step.into()).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn propose_onboarding_profile(
    core: &Core,
    account_ref: String,
    profile: UserProfile,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.propose_profile(profile).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn propose_onboarding_follows(
    core: &Core,
    account_ref: String,
    follows: Vec<String>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.propose_follows(follows).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn use_onboarding_recommended_relays(
    core: &Core,
    account_ref: String,
    step: OnboardingStep,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.use_recommended_relays(step.into()).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn save_onboarding_profile(
    core: &Core,
    account_ref: String,
    profile: UserProfile,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.save_profile(profile).await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn approve_onboarding_repair(
    core: &Core,
    account_ref: String,
    revision: U64Text,
    recovery_epoch: Option<String>,
    accept_inconclusive_check: bool,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding
        .approve_repair(
            revision.0,
            recovery_epoch.as_deref(),
            accept_inconclusive_check,
        )
        .await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn cancel_onboarding_repair(
    core: &Core,
    account_ref: String,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding.cancel_repair().await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn acknowledge_onboarding_single_device(
    core: &Core,
    account_ref: String,
    revision: U64Text,
    recovery_epoch: Option<String>,
) -> Result<OnboardingSnapshot, OpenError> {
    let onboarding = Onboarding::of(core.runtime(), &account_ref).await?;
    let answered = onboarding
        .acknowledge_single_device(revision.0, recovery_epoch.as_deref())
        .await;
    onboarding.answer(core.accounts(), answered).await
}

pub async fn cancel_onboarding(
    core: &Core,
    account_ref: String,
) -> Result<CancelledOnboarding, OpenError> {
    onboarding::cancel(
        core.runtime(),
        core.session(),
        core.accounts(),
        &account_ref,
    )
    .await
}

pub async fn recover_onboarding(
    core: &Core,
    account_ref: String,
    acknowledge_latest_only_evidence: bool,
) -> Result<RecoveredOnboarding, OpenError> {
    onboarding::recover(
        core.runtime(),
        core.session(),
        core.accounts(),
        &account_ref,
        acknowledge_latest_only_evidence,
    )
    .await
}

pub fn pasted_key_generation(core: &Core) -> Option<u32> {
    core.pasteboard()
        .map(|pasteboard| clipboard::capture(pasteboard.as_ref()))
}

pub fn clear_pasted_key(core: &Core, generation: u32) -> bool {
    core.pasteboard()
        .is_some_and(|pasteboard| clipboard::clear_matching(pasteboard.as_ref(), generation))
}

pub async fn open_protected_key(
    _core: &Core,
    text: String,
    password: String,
) -> ProtectedKeyOutcome {
    let text = Zeroizing::new(text);
    let password = Zeroizing::new(password);
    tokio::task::spawn_blocking(move || protected_key::open(&text, &password))
        .await
        .unwrap_or(ProtectedKeyOutcome::NotAKey)
}

#[cfg(test)]
#[path = "onboarding_tests.rs"]
mod command_tests;
