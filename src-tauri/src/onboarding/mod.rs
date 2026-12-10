// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/onboarding.rs;
// whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift and Core/WorkspaceState+Account.swift
// (login); whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift (AccountSetupPolicy,
// AccountSetupPublication, AccountSetupOptions), Core/MarmotClient+PresentationAndRecovery.swift and Core/AppState.swift
// (importIdentity, refreshAccounts, recoverOnboardingSetup)
//! Signing in with a key: the account setup check MDK keeps on disk, its approvals and its recovery. See
//! docs/account-setup.md.

pub mod clipboard;
pub mod protected_key;
mod types;

pub use types::*;

use marmot_app::{
    AppError, OnboardingAction as Action, OnboardingOptions, OnboardingSnapshot as Snapshot,
    OnboardingStatus as Status, OnboardingStep as Step, OnboardingSubscription,
};
use zeroize::Zeroizing;

use crate::{
    accounts::{self, AccountItem, Accounts},
    error::CommandError,
    ids::endpoints,
    runtime::{AppRuntime, OpenRuntime, RuntimeLease, deployment},
    scope::SessionState,
    subscriptions::{OpenError, Received, Revision, SubscriptionSource},
};

/// More automatic actions in a row than any setup needs.
const AUTOMATIC_LIMIT: usize = 16;

/// MDK's answer for what the setup does not offer, or not any more.
const UNAVAILABLE: CommandError = CommandError::OnboardingActionUnavailable;

impl SubscriptionSource for OnboardingSubscription {
    type Item = Snapshot;
    /// It is a window: MDK keeps the latest snapshot only.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<Snapshot> {
        Self::recv(self)
            .await
            .map_or(Received::Ended(None), Received::Item)
    }

    /// A revision means something within its recovery epoch only.
    fn revision(item: &Snapshot) -> Option<Revision> {
        Some(Revision {
            generation: item.recovery_epoch.clone().unwrap_or_default(),
            sequence: item.revision,
        })
    }
}

/// One account's setup, while the runtime is leased.
pub(crate) struct Onboarding {
    lease: RuntimeLease<OpenRuntime>,
    account: AccountItem,
}

impl Onboarding {
    pub(crate) async fn of(runtime: &AppRuntime, account_ref: &str) -> Result<Self, OpenError> {
        let lease = runtime.lease_for_user().await?;
        let account = accounts::resolve(&lease, account_ref).await?;
        Ok(Self { lease, account })
    }

    fn label(&self) -> &str {
        &self.account.label
    }

    fn setup(&self) -> marmot_app::AccountSetup<'_> {
        self.lease.runtime.account_setup()
    }

    pub(crate) async fn snapshot(&self) -> Result<Option<Snapshot>, CommandError> {
        let (open, label) = (OpenRuntime::clone(&self.lease), self.account.label.clone());
        accounts::blocking(move || Ok(open.runtime.account_setup().onboarding_snapshot(&label)?))
            .await
    }

    pub(crate) async fn recovery_required(&self) -> Result<bool, CommandError> {
        let (open, label) = (OpenRuntime::clone(&self.lease), self.account.label.clone());
        accounts::blocking(move || {
            let setup = open.runtime.account_setup();
            Ok(setup.onboarding_recovery_required(&label)?)
        })
        .await
    }

    pub(crate) async fn subscribe(&self) -> Result<OnboardingSubscription, CommandError> {
        let (open, label) = (OpenRuntime::clone(&self.lease), self.account.label.clone());
        accounts::blocking(move || Ok(open.runtime.account_setup().subscribe_onboarding(&label)?))
            .await
    }

    pub(crate) async fn run(&self) -> Result<Snapshot, CommandError> {
        Ok(self.setup().run_onboarding(self.label()).await?)
    }

    pub(crate) async fn retry(&self, step: Step) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup.retry_onboarding_step(self.label(), step).await?)
    }

    pub(crate) async fn continue_without(&self, step: Step) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup
            .continue_onboarding_without(self.label(), step)
            .await?)
    }

    /// Runs the checks as far as they go without the user: what is pending, and the steps nobody is asked about.
    pub(crate) async fn advance(
        &self,
        acknowledges_single_device: bool,
    ) -> Result<Snapshot, CommandError> {
        let saved = self.snapshot().await?.ok_or(UNAVAILABLE)?;
        if saved.cancellation_pending {
            return Ok(saved);
        }
        // Also what a restart interrupted: a check under way, an approved publication, the last clean-up.
        let mut snapshot = self.run().await?;
        for _ in 0..AUTOMATIC_LIMIT {
            let Some(action) = automatic_action(&snapshot, acknowledges_single_device) else {
                break;
            };
            let next = match action {
                AutomaticAction::Run => self.run().await?,
                AutomaticAction::SkipFollows => self.continue_without(Step::Follows).await?,
                AutomaticAction::CancelFollowsRepair => self.cancel_repair().await?,
                AutomaticAction::AcknowledgeSingleDevice => {
                    let epoch = snapshot.recovery_epoch.as_deref();
                    self.acknowledge_single_device(snapshot.revision, epoch)
                        .await?
                }
            };
            // An answer that changed nothing would be asked for again for ever.
            let unchanged = next.revision == snapshot.revision;
            snapshot = next;
            if unchanged {
                break;
            }
        }
        Ok(snapshot)
    }

    pub(crate) async fn set_discovery_relays(
        &self,
        relays: Vec<String>,
    ) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup
            .set_onboarding_discovery_relays(self.label(), relays)
            .await?)
    }

    /// Looks for the account's settings on the app's own relays. Publishes nothing.
    pub(crate) async fn search_default_relays(&self) -> Result<Snapshot, CommandError> {
        self.set_discovery_relays(options(&self.lease).discovery_relays)
            .await
    }

    /// None proposes the recommended relays, beside those that are there.
    pub(crate) async fn propose_relays(
        &self,
        step: Step,
        selection: Option<(Vec<String>, Vec<String>)>,
    ) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup
            .propose_onboarding_relays(self.label(), step, selection)
            .await?)
    }

    pub(crate) async fn propose_relay_repair(&self, step: Step) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup
            .propose_onboarding_relay_repair(self.label(), step)
            .await?)
    }

    pub(crate) async fn propose_profile(
        &self,
        profile: accounts::UserProfile,
    ) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup
            .propose_onboarding_profile(self.label(), profile.into())
            .await?)
    }

    pub(crate) async fn propose_follows(
        &self,
        follows: Vec<String>,
    ) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup
            .propose_onboarding_follows(self.label(), follows)
            .await?)
    }

    pub(crate) async fn cancel_repair(&self) -> Result<Snapshot, CommandError> {
        let setup = self.setup();
        Ok(setup.cancel_onboarding_repair(self.label()).await?)
    }

    /// Proposes the recommended relays and approves that, in one press.
    pub(crate) async fn use_recommended_relays(
        &self,
        step: Step,
    ) -> Result<Snapshot, CommandError> {
        let proposed = self.propose_relays(step, None).await?;
        self.publish(step, proposed).await
    }

    /// Proposes the profile and approves that, so that one Save publishes it.
    pub(crate) async fn save_profile(
        &self,
        profile: accounts::UserProfile,
    ) -> Result<Snapshot, CommandError> {
        let proposed = self.propose_profile(profile).await?;
        self.publish(Step::Profile, proposed).await
    }

    /// Approves what was just proposed. A proposal built on an inconclusive check is left for the user to confirm.
    async fn publish(&self, step: Step, proposed: Snapshot) -> Result<Snapshot, CommandError> {
        if !offers_approval(&proposed, step) {
            return Err(UNAVAILABLE);
        }
        if is_inconclusive(&proposed) {
            return Ok(proposed);
        }
        self.approve_in_epoch(proposed.revision, proposed.recovery_epoch.as_deref())
            .await
    }

    /// Approves the proposal the user saw: both numbers are from that one snapshot.
    pub(crate) async fn approve_repair(
        &self,
        revision: u64,
        recovery_epoch: Option<&str>,
        accepts_inconclusive_check: bool,
    ) -> Result<Snapshot, CommandError> {
        if !accepts_inconclusive_check {
            // MDK compares the revision again, so this is the proposal that would be approved.
            let saved = self.snapshot().await?.ok_or(UNAVAILABLE)?;
            if is_inconclusive(&saved) {
                return Err(UNAVAILABLE);
            }
        }
        self.approve_in_epoch(revision, recovery_epoch).await
    }

    async fn approve_in_epoch(
        &self,
        revision: u64,
        recovery_epoch: Option<&str>,
    ) -> Result<Snapshot, CommandError> {
        let (setup, label) = (self.setup(), self.label());
        Ok(match recovery_epoch {
            Some(epoch) => {
                setup
                    .approve_onboarding_repair_in_epoch(label, revision, epoch)
                    .await?
            }
            None => setup.approve_onboarding_repair(label, revision).await?,
        })
    }

    /// Continue anyway, for the notice the user saw.
    pub(crate) async fn acknowledge_single_device(
        &self,
        revision: u64,
        recovery_epoch: Option<&str>,
    ) -> Result<Snapshot, CommandError> {
        let (setup, label) = (self.setup(), self.label());
        Ok(match recovery_epoch {
            Some(epoch) => {
                setup
                    .acknowledge_onboarding_single_device_in_epoch(label, revision, epoch)
                    .await?
            }
            None => {
                setup
                    .acknowledge_onboarding_single_device(label, revision)
                    .await?
            }
        })
    }

    /// A finished setup puts the account online, so it is listed differently from now on.
    pub(crate) async fn answer(
        &self,
        accounts: &Accounts,
        answered: Result<Snapshot, CommandError>,
    ) -> Result<OnboardingSnapshot, OpenError> {
        let snapshot = answered?;
        if snapshot.ready {
            accounts.announce(&self.lease).await;
            accounts.added(self.label());
        }
        Ok(snapshot.into())
    }
}

/// Signs in with a private key. MDK saves the identity and publishes nothing yet; the account becomes the active one, so
/// that its setup can be followed. An account whose setup was begun before goes on where it was.
pub(crate) async fn begin(
    runtime: &AppRuntime,
    session: &SessionState,
    accounts: &Accounts,
    nsec: Zeroizing<String>,
) -> Result<BegunOnboarding, OpenError> {
    let nsec = accounts::private_key(nsec)?;
    let _change = accounts.change().await;
    let request = session.request();
    let lease = runtime.lease_for_user().await?;
    let setup = lease.runtime.account_setup();
    let (account_id_hex, snapshot) =
        match setup.begin_onboarding(nsec.clone(), options(&lease)).await {
            Ok(snapshot) => (snapshot.account_id_hex.clone(), Some(snapshot)),
            // An account from before the interactive setup, or one that is signed in. MDK refuses this for an unfinished or
            // unreadable setup.
            Err(AppError::OnboardingActionUnavailable) => {
                let request = accounts::setup_request(&lease, Some(nsec));
                let created = lease.runtime.create_or_import_account(request).await?;
                (created.account.account_id_hex, None)
            }
            Err(error) => return Err(error.into()),
        };
    let entered = accounts
        .enter(&lease, session, request, &account_id_hex)
        .await?;
    // One without the interactive setup is done now; one with it, when the setup is (`answer`).
    if snapshot.is_none() {
        accounts.added(&entered.account.label);
    }
    Ok(BegunOnboarding {
        account: entered.account,
        scope: entered.scope,
        snapshot: snapshot.map(Into::into),
    })
}

/// Cancels a sign-in at any step. The identity stays here, signed out; what was published stays published.
pub(crate) async fn cancel(
    runtime: &AppRuntime,
    session: &SessionState,
    accounts: &Accounts,
    account_ref: &str,
) -> Result<CancelledOnboarding, OpenError> {
    let _change = accounts.change().await;
    let onboarding = Onboarding::of(runtime, account_ref).await?;
    if onboarding.snapshot().await?.is_none() {
        // It was cancelled already, or never begun.
        let next = accounts.reconsider(&onboarding.lease, session).await?;
        return Ok(CancelledOnboarding { next });
    }
    let setup = onboarding.setup();
    let cancelling = async { Ok(setup.cancel_onboarding(onboarding.label()).await?) };
    let ((), next) = accounts
        .exit(&onboarding.lease, session, &onboarding.account, cancelling)
        .await?;
    Ok(CancelledOnboarding { next })
}

/// Resets a setup that cannot be read. The account is signed out and keeps its data; only the latest recovery's evidence
/// is kept, which the user has to accept.
pub(crate) async fn recover(
    runtime: &AppRuntime,
    session: &SessionState,
    accounts: &Accounts,
    account_ref: &str,
    acknowledge_latest_only_evidence: bool,
) -> Result<RecoveredOnboarding, OpenError> {
    let _change = accounts.change().await;
    let onboarding = Onboarding::of(runtime, account_ref).await?;
    if !acknowledge_latest_only_evidence || !onboarding.recovery_required().await? {
        return Err(UNAVAILABLE.into());
    }
    let setup = onboarding.setup();
    let recovering = async {
        Ok(setup
            .recover_onboarding(onboarding.label(), acknowledge_latest_only_evidence)
            .await?)
    };
    let (recovery_epoch, next) = accounts
        .exit(&onboarding.lease, session, &onboarding.account, recovering)
        .await?;
    Ok(RecoveredOnboarding {
        recovery_epoch,
        next,
    })
}

/// The accounts that cannot be used yet, in the order of the account list.
pub(crate) async fn list(runtime: &AppRuntime) -> Result<Vec<AccountOnboarding>, OpenError> {
    let lease = runtime.lease_for_user().await?;
    let open = OpenRuntime::clone(&lease);
    let listed = accounts::blocking(move || {
        let setup = open.runtime.account_setup();
        let mut listed = Vec::new();
        for account in open.runtime.accounts().managed_accounts()? {
            let state = match state_of(&setup, &account.label) {
                Ok(Some(state)) => state,
                Ok(None) => continue,
                Err(error) if is_transient(&error) => return Err(error),
                // One account's setup does not keep the others from the user.
                Err(_) => AccountOnboardingState::Unreadable,
            };
            listed.push(AccountOnboarding {
                account_id_hex: account.account_id_hex,
                state,
            });
        }
        Ok(listed)
    })
    .await?;
    Ok(listed)
}

fn state_of(
    setup: &marmot_app::AccountSetup<'_>,
    label: &str,
) -> Result<Option<AccountOnboardingState>, CommandError> {
    if setup.onboarding_recovery_required(label)? {
        return Ok(Some(AccountOnboardingState::RecoveryRequired));
    }
    let snapshot = setup.onboarding_snapshot(label)?;
    Ok(snapshot
        .filter(|snapshot| !is_durably_ready(snapshot))
        .map(|snapshot| AccountOnboardingState::Unfinished {
            snapshot: Box::new(snapshot.into()),
        }))
}

/// Says nothing about the account: the whole list is read again later.
fn is_transient(error: &CommandError) -> bool {
    matches!(
        error,
        CommandError::RuntimeBusy
            | CommandError::RuntimeStopping
            | CommandError::StorageBusy { .. }
            | CommandError::KeystoreUnavailable { .. }
    )
}

/// The relays of an import. MDK adds its public indexers to the discovery relays, so an identity that was never published
/// to ours is found too.
fn options(open: &OpenRuntime) -> OnboardingOptions {
    let urls = |relays: &[String]| -> Vec<String> {
        endpoints(relays)
            .into_iter()
            .map(|endpoint| endpoint.0)
            .collect()
    };
    OnboardingOptions {
        default_relays: urls(&deployment::account_relays(&open.relays)),
        discovery_relays: urls(&open.relays),
        inbox_relays: urls(&open.relays),
        // New in MDK after v0.19.0. White Noise leaves both off (AccountSetupModel.swift `importOptions`): the person
        // still decides on a missing inbox list and still sees the one-device notice.
        create_missing_inbox_list: false,
        pass_device_notice_when_none_found: false,
    }
}

fn is_durably_ready(snapshot: &Snapshot) -> bool {
    snapshot.ready && !snapshot.cancellation_pending
}

fn is_inconclusive(snapshot: &Snapshot) -> bool {
    snapshot
        .proposal
        .as_ref()
        .is_some_and(|proposal| proposal.inconclusive)
}

fn offers(snapshot: &Snapshot, step: Step, action: Action) -> bool {
    snapshot
        .steps
        .iter()
        .any(|state| state.step == step && state.actions.contains(&action))
}

/// Whether the snapshot has a proposal for exactly that step, made by it, that can be approved.
fn offers_approval(snapshot: &Snapshot, step: Step) -> bool {
    let is_of_this_snapshot = snapshot
        .proposal
        .as_ref()
        .is_some_and(|proposal| proposal.step == step && proposal.revision == snapshot.revision);
    is_of_this_snapshot && offers(snapshot, step, Action::ApproveRepair)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutomaticAction {
    Run,
    SkipFollows,
    CancelFollowsRepair,
    AcknowledgeSingleDevice,
}

/// What is done without a screen. Nobody is asked to review the people they follow while signing in. With
/// `acknowledges_single_device` the user links devices after the setup, so the notice about chats is not shown; MDK still
/// needs its acknowledgement.
fn automatic_action(
    snapshot: &Snapshot,
    acknowledges_single_device: bool,
) -> Option<AutomaticAction> {
    if snapshot.ready || snapshot.cancellation_pending {
        return None;
    }
    if let Some(proposal) = &snapshot.proposal {
        let follows =
            proposal.step == Step::Follows && offers(snapshot, Step::Follows, Action::CancelRepair);
        return follows.then_some(AutomaticAction::CancelFollowsRepair);
    }
    let state = snapshot
        .steps
        .iter()
        .find(|state| !matches!(state.status, Status::Passed | Status::Skipped))?;
    match state.step {
        _ if state.status == Status::Pending => Some(AutomaticAction::Run),
        Step::Follows if state.actions.contains(&Action::ContinueWithout) => {
            Some(AutomaticAction::SkipFollows)
        }
        Step::SingleDevice
            if acknowledges_single_device && state.actions.contains(&Action::ContinueAnyway) =>
        {
            Some(AutomaticAction::AcknowledgeSingleDevice)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests;
