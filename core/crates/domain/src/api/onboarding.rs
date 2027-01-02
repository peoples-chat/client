// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/onboarding.rs
//! Importing a key, and the account setup check. See docs/account-setup.md.

use std::sync::Arc;

use zeroize::Zeroizing;

use crate::{
    Core,
    accounts::{AccountItem, AccountNext},
    api::{
        accounts::{list_accounts, login_recovering_incomplete_setup, remove_account},
        people::cached_identities,
    },
    error::CommandError,
    onboarding::{
        self, Onboarding, clipboard, protected_key, recovery,
        setup::{AccountSetup, Connected, SetupRunning, SetupSource, failure_of},
    },
    subscriptions::Opening,
};
pub use crate::{
    accounts::UserProfile,
    api::Sink,
    ipc::U64Text,
    onboarding::{
        AccountOnboarding, BegunOnboarding, CancelledOnboarding, OnboardingSnapshot,
        OnboardingStep, RecoveredOnboarding, SignInOutcome, SignInQuestion,
        key_input::{KeyInput, KeyInputFrom},
        protected_key::ProtectedKeyOutcome,
        recovery::{RecoveryProfile, RecoveryProfiles},
        relays::{RelayDraftCheck, RelayDraftEntry, ShownRelay},
        setup::{SetupCancelled, SetupCommand, SetupSent, SetupView},
    },
    subscriptions::{OpenError, OpenedSubscription},
};

#[path = "sign_up.rs"]
mod sign_up;
pub use sign_up::{open_sign_up, restore_sign_up, send_sign_up, sign_up_photo};

pub use crate::identity::sign_up::{
    EnteredAccount, SignUpAnswer, SignUpCommand, SignUpFailure, SignUpPhase, SignUpView,
    journal::{ProfilePhoto, SignUpInvite},
};

crate::api! { $ onboarding as onboarding_api;
    /// Follows the sign-up. It belongs to no account, so it outlives a switch.
    async fn open_sign_up(core, channel: Sink<SignUpView>) -> Result<OpenedSubscription<SignUpView>, OpenError>;

    /// Reads what an earlier run of the app left, with the accounts there are: once. Fails only when the runtime cannot
    /// answer yet; ask again then. The view's `held` account is not to be used until the sign-up is finished.
    async fn restore_sign_up(core) -> Result<SignUpView, OpenError>;

    /// Sends the sign-up one command. A submission answers once it finished, failed or was cancelled, with the account to
    /// open the app with; `Entered` says how that went.
    async fn send_sign_up(core, command: SignUpCommand) -> SignUpAnswer;

    /// The photo the sign-up's view stands for with its `photo`.
    fn sign_up_photo(core) -> Option<ProfilePhoto>;

    /// What the text of the key form is: a private key, its password-protected copy, a link to a remote signer, or none
    /// of them. `from` says whether it stands in the field or was read from a code or a file. The text is not logged or
    /// kept.
    fn classify_key_input(core, text: String, from: KeyInputFrom) -> KeyInput;

    /// A relay's address as the user typed it, as it is proposed, with its host; none when it is not one public relay's.
    fn entered_relay(core, text: String) -> Option<ShownRelay>;

    /// What the list of relays the user edited for `step` proposes, or the first thing that is wrong with it.
    fn check_relay_draft(core, step: OnboardingStep, draft: Vec<RelayDraftEntry>) -> RelayDraftCheck;

    /// A paste into the key field begins: the clipboard's generation is taken now (`SensitiveClipboard.capture`), before
    /// the paste's text is used. The clipboard's text is not read.
    fn key_paste_began(core);

    /// The key field's text after the paste that began. When it is a private key, the core keeps it with the paste's
    /// generation, and `begin_onboarding` takes it off the clipboard once it was used.
    fn key_paste_made(core, text: String);

    /// The key form is left without a sign-in: a pasted key goes from the clipboard too, when the clipboard has not
    /// changed since the paste (`SensitiveClipboard.clear(matching:)`). True when it was cleared.
    fn key_form_left(core) -> bool;

    /// Opens the password-protected copy of a key (NIP-49, `ncryptsec1…`) that was pasted, opened as a file or scanned. Neither
    /// the copy, the password nor the key is logged or kept.
    async fn open_protected_key(core, text: String, password: String) -> ProtectedKeyOutcome;

    /// The accounts that cannot be used yet: their setup is not finished, or cannot be read.
    async fn list_onboarding(core) -> Result<Vec<AccountOnboarding>, OpenError>;

    /// Signs in with a private key (`nsec1…`), and makes its account the active one. Nothing is published yet. When the
    /// key is the one a paste put in the key field, it is taken off the clipboard afterwards, however the sign-in ended
    /// and only while the clipboard has not changed since.
    async fn begin_onboarding(core, nsec: String) -> Result<BegunOnboarding, OpenError>;

    /// The same, for the key form: what MDK refuses until the user decided is asked first (`asks`), and `answer` is the
    /// user's yes to it. Another device unlinked this one: yes removes the account here and signs in again. The setup
    /// here cannot be read: yes resets it and signs in.
    async fn sign_in(core, nsec: String, answer: Option<SignInQuestion>) -> Result<SignInOutcome, OpenError>;

    /// The profiles on this device that cannot be opened: their setup cannot be read (`broken`), or they only need their
    /// key again (`ready`), also one reset here that could not be listed since. With what their owners published, as far
    /// as it is known here.
    async fn recovery_profiles(core) -> Result<RecoveryProfiles, OpenError>;

    /// Resets the setup of a broken profile: it is signed out here, and needs its key again. Nothing published changes.
    async fn recover_profile(core, account_id_hex: String) -> Result<(), OpenError>;

    /// Removes a broken profile and its data from this device. A signed-in one is reset first, which signs it out here
    /// only: removed at once, it would leave its chats and take its key packages back. Refused with
    /// `OnboardingActionUnavailable` when its setup can be read again; refused for the active account and one without
    /// its key here.
    async fn remove_broken_profile(core, account_id_hex: String) -> Result<(), OpenError>;

    /// The saved setup, or none when the account needs none.
    async fn onboarding_snapshot(core, account_ref: String) -> Result<Option<OnboardingSnapshot>, OpenError>;

    /// Whether the saved setup cannot be read and has to be reset.
    async fn onboarding_recovery_required(core, account_ref: String) -> Result<bool, OpenError>;

    /// Follows the active account's setup. `OnboardingActionUnavailable` when it has none.
    async fn open_onboarding(core, scope_id: U64Text, channel: Sink<OnboardingSnapshot>)
        -> Result<OpenedSubscription<OnboardingSnapshot>, OpenError>;

    /// Follows the active account's setup, and goes on with it: the checks run as far as they go without the person.
    /// Again after the updates were lost. A sign-in being cancelled is cancelled again with `cancel_account_setup`. `links_devices`: whether
    /// devices can be linked after the setup; then the notice about this device is acknowledged by itself.
    async fn open_account_setup(core, scope_id: U64Text, links_devices: bool, channel: Sink<SetupView>)
        -> Result<OpenedSubscription<SetupView>, OpenError>;

    /// Sends the setup that is followed a command, one at a time, and runs the checks again after it. Not done when
    /// something runs, nothing follows the setup, or the sign-in was cancelled.
    async fn send_account_setup(core, account_id_hex: String, command: SetupCommand) -> Result<SetupSent, OpenError>;

    /// Leaves the sign-in at any step. The account stays here, signed out. Not when something runs.
    async fn cancel_account_setup(core, account_id_hex: String) -> Result<SetupCancelled, OpenError>;

    /// Reads the setup again, also while nothing follows it. None when the account has no setup.
    async fn refresh_account_setup(core, account_id_hex: String) -> Result<Option<SetupView>, OpenError>;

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
    let _pasted = ClearedAfter {
        core,
        generation: core.pasted_keys().used_for(&nsec),
    };
    Box::pin(onboarding::begin(
        core.runtime(),
        core.session(),
        core.accounts(),
        Zeroizing::new(nsec),
    ))
    .await
}

pub async fn sign_in(
    core: &Core,
    nsec: String,
    answer: Option<SignInQuestion>,
) -> Result<SignInOutcome, OpenError> {
    // The setup it began is shown, and its account held back until its chats are opened.
    let shown = |begun: BegunOnboarding| {
        if let Some(snapshot) = &begun.snapshot {
            let (label, id) = (&begun.account.label, &begun.account.account_id_hex);
            core.root()
                .setup_begun(label.clone(), id.clone(), snapshot.clone());
        }
        SignInOutcome::Begun {
            begun: Box::new(begun),
        }
    };
    let refused = match begin_onboarding(core, nsec.clone()).await {
        Ok(begun) => return Ok(shown(begun)),
        Err(refused) => refused,
    };
    match after_refusal(&refused, answer) {
        AfterRefusal::Ask(question) => Ok(SignInOutcome::Asks { question }),
        AfterRefusal::RemoveAndBegin(account_ref) => {
            remove_unlinked(core, &account_ref).await?;
            Ok(shown(begin_onboarding(core, nsec).await?))
        }
        AfterRefusal::Recover => {
            let signed_in = login_recovering_incomplete_setup(core, nsec, true).await?;
            Ok(SignInOutcome::Recovered { signed_in })
        }
        AfterRefusal::Refused => Err(refused),
    }
}

/// What a sign-in MDK refused does next.
#[derive(Debug, PartialEq, Eq)]
enum AfterRefusal {
    Ask(SignInQuestion),
    /// The unlinked account goes, and the sign-in begins again.
    RemoveAndBegin(String),
    Recover,
    Refused,
}

/// A refusal the user can decide is asked, unless `answer` is the yes to it.
fn after_refusal(refused: &OpenError, answer: Option<SignInQuestion>) -> AfterRefusal {
    let (question, yes) = match refused {
        OpenError::Command(CommandError::AccountUnlinked { account_ref }) => (
            SignInQuestion::RemoveUnlinked,
            AfterRefusal::RemoveAndBegin(account_ref.clone()),
        ),
        OpenError::Command(CommandError::AccountSetupRecoveryRequired) => {
            (SignInQuestion::Recover, AfterRefusal::Recover)
        }
        _ => return AfterRefusal::Refused,
    };
    if answer == Some(question) {
        yes
    } else {
        AfterRefusal::Ask(question)
    }
}

/// Removes the account another device unlinked, unless it was signed in again meanwhile: that one stays.
async fn remove_unlinked(core: &Core, account_ref: &str) -> Result<(), OpenError> {
    let listed = list_accounts(core).await?;
    let account = listed
        .accounts
        .into_iter()
        .find(|it| it.label == account_ref || it.account_id_hex == account_ref)
        .filter(|it| it.unlinked)
        .ok_or_else(|| CommandError::Runtime {
            details: "the account is not unlinked".to_owned(),
        })?;
    let removed = remove_account(core, account.account_id_hex).await?;
    if removed.removed {
        Ok(())
    } else {
        Err(CommandError::Runtime {
            details: "the account is still here".to_owned(),
        }
        .into())
    }
}

pub async fn recovery_profiles(core: &Core) -> Result<RecoveryProfiles, OpenError> {
    let (accounts, listed) = tokio::try_join!(list_accounts(core), list_onboarding(core))?;
    let (broken, ready) = core.recoveries().sorted(&accounts.accounts, &listed);
    let ids: Vec<String> = broken
        .iter()
        .chain(&ready)
        .take(marmot_app::MAX_CACHED_IDENTITY_PAGE_SIZE)
        .map(|it| it.account_id_hex.clone())
        .collect();
    // Names are not worth a failure.
    let identities = if ids.is_empty() {
        Vec::new()
    } else {
        cached_identities(core, ids).await.unwrap_or_default()
    };
    let shown = |accounts: Vec<AccountItem>| {
        accounts
            .into_iter()
            .map(|account| {
                let profile = identities
                    .iter()
                    .find(|it| it.requested_id == account.account_id_hex)
                    .and_then(|it| it.profile.as_ref());
                recovery::shown(account, profile)
            })
            .collect()
    };
    Ok(RecoveryProfiles {
        broken: shown(broken),
        ready: shown(ready),
    })
}

/// The account of this device with that id.
async fn listed(core: &Core, account_id_hex: &str) -> Result<AccountItem, OpenError> {
    list_accounts(core)
        .await?
        .accounts
        .into_iter()
        .find(|it| it.account_id_hex.eq_ignore_ascii_case(account_id_hex))
        .ok_or_else(|| {
            CommandError::UnknownAccount {
                account_ref: account_id_hex.to_owned(),
            }
            .into()
        })
}

pub async fn recover_profile(core: &Core, account_id_hex: String) -> Result<(), OpenError> {
    let account = listed(core, &account_id_hex).await?;
    // One reset to be removed needs no reset again.
    if !core.recoveries().to_remove(&account.account_id_hex) {
        recover_onboarding(core, account.account_id_hex.clone(), true).await?;
    }
    core.recoveries().recovered(&account);
    Ok(())
}

pub async fn remove_broken_profile(core: &Core, account_id_hex: String) -> Result<(), OpenError> {
    let account = listed(core, &account_id_hex).await?;
    let id = account.account_id_hex.clone();
    let active = core
        .session()
        .active_scope()
        .is_some_and(|scope| scope.account().account_id_hex.eq_ignore_ascii_case(&id));
    if !account.local_signing || active {
        return Err(CommandError::Runtime {
            details: "the account is in use".to_owned(),
        }
        .into());
    }
    if !core.recoveries().to_remove(&id) {
        if !onboarding_recovery_required(core, id.clone()).await? {
            return Err(CommandError::OnboardingActionUnavailable.into());
        }
        if !account.signed_out {
            recover_onboarding(core, id.clone(), true).await?;
            core.recoveries().mark_to_remove(&id);
        }
    }
    let removed = remove_account(core, id.clone()).await?;
    if !removed.removed {
        return Err(CommandError::Runtime {
            details: "the account is still here".to_owned(),
        }
        .into());
    }
    core.recoveries().removed(&id);
    Ok(())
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

pub async fn open_account_setup(
    core: &Core,
    scope_id: U64Text,
    links_devices: bool,
    channel: Sink<SetupView>,
) -> Result<OpenedSubscription<SetupView>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let onboarding = Onboarding::of(core.runtime(), &scope.account().account_ref).await?;
    let native = onboarding.subscribe().await?;
    let snapshot = OnboardingSnapshot::from(native.snapshot.clone());
    let setup = core.account_setups().of(&snapshot);
    let (session, next) = setup.connected(snapshot, links_devices);
    let (snapshot, changes) = setup.follow();
    let opened = core.registry().open(
        ticket,
        Opening {
            source: SetupSource {
                native,
                setup: Arc::clone(&setup),
                changes,
                session,
            },
            snapshot,
            commands: (),
            convert: std::convert::identity,
            sink: channel,
        },
    )?;
    if next == Connected::Advance {
        tokio::spawn(run(core.clone(), setup, session, SetupCommand::Advance));
    }
    Ok(opened)
}

pub async fn send_account_setup(
    core: &Core,
    account_id_hex: String,
    command: SetupCommand,
) -> Result<SetupSent, OpenError> {
    let setup = followed(core, &account_id_hex)?;
    let Some(session) = setup.take(command.running()) else {
        return Ok(SetupSent {
            done: false,
            view: setup.view(),
        });
    };
    // It goes on when the screen is gone meanwhile: MDK goes on with it too.
    let _ = tokio::spawn(run(core.clone(), Arc::clone(&setup), session, command)).await;
    Ok(SetupSent {
        done: setup.done(session),
        view: setup.view(),
    })
}

pub async fn cancel_account_setup(
    core: &Core,
    account_id_hex: String,
) -> Result<SetupCancelled, OpenError> {
    let setup = followed(core, &account_id_hex)?;
    let Some(session) = setup.cancelling() else {
        return Ok(SetupCancelled {
            next: None,
            view: setup.view(),
        });
    };
    let next = tokio::spawn(cancel(core.clone(), Arc::clone(&setup), session))
        .await
        .ok()
        .flatten();
    Ok(SetupCancelled {
        next,
        view: setup.view(),
    })
}

pub async fn refresh_account_setup(
    core: &Core,
    account_id_hex: String,
) -> Result<Option<SetupView>, OpenError> {
    let snapshot = onboarding_snapshot(core, account_id_hex).await?;
    Ok(snapshot.map(|snapshot| {
        let setup = core.account_setups().of(&snapshot);
        setup.apply(snapshot);
        setup.view()
    }))
}

/// The setup a screen opened.
fn followed(core: &Core, account_id_hex: &str) -> Result<Arc<AccountSetup>, OpenError> {
    core.account_setups()
        .find(account_id_hex)
        .ok_or(OpenError::Command(
            CommandError::OnboardingActionUnavailable,
        ))
}

fn log_failure(running: &str, error: &OpenError) {
    let code = match error {
        OpenError::Command(error) => error.code(),
        _ => "other",
    };
    log::warn!("Setup {running} failed code={code}");
}

/// Runs `command` and then the checks, one at a time, in `session`.
async fn run(core: Core, setup: Arc<AccountSetup>, session: u64, command: SetupCommand) {
    let _one = setup.one_at_a_time().await;
    let mut running = command.running();
    let result = async {
        let answer = perform(&core, &setup, command).await?;
        if setup.answered(session, answer)
            && running != SetupRunning::Advance
            && setup.advancing(session)
        {
            running = SetupRunning::Advance;
            let advanced = perform(&core, &setup, SetupCommand::Advance).await?;
            setup.answered(session, advanced);
        }
        Ok::<_, OpenError>(())
    }
    .await;
    match result {
        Ok(()) => setup.finished(session, None),
        Err(error) => {
            log_failure(running.name(), &error);
            setup.finished(session, Some(failure_of(&error)));
        }
    }
}

/// Cancels the sign-in that `session` began to cancel: where the app goes now, when it was cancelled.
async fn cancel(core: Core, setup: Arc<AccountSetup>, session: u64) -> Option<AccountNext> {
    match cancel_onboarding(&core, setup.account_id_hex().to_owned()).await {
        Ok(CancelledOnboarding { next }) => {
            setup.cancel_ended(session, true);
            Some(next)
        }
        Err(error) => {
            log_failure("cancel", &error);
            setup.cancel_ended(session, false);
            None
        }
    }
}

async fn perform(
    core: &Core,
    setup: &AccountSetup,
    command: SetupCommand,
) -> Result<OnboardingSnapshot, OpenError> {
    let account = setup.account_id_hex().to_owned();
    match command {
        SetupCommand::Advance => advance_onboarding(core, account, setup.links_devices()).await,
        SetupCommand::Retry { step } => retry_onboarding_step(core, account, step).await,
        SetupCommand::Skip { step } => continue_onboarding_without(core, account, step).await,
        SetupCommand::UseDefaults { step } => {
            use_onboarding_recommended_relays(core, account, step).await
        }
        SetupCommand::Acknowledge {
            revision,
            recovery_epoch,
        } => acknowledge_onboarding_single_device(core, account, revision, recovery_epoch).await,
        SetupCommand::Approve {
            revision,
            recovery_epoch,
            accepts_inconclusive_check,
        } => {
            approve_onboarding_repair(
                core,
                account,
                revision,
                recovery_epoch,
                accepts_inconclusive_check,
            )
            .await
        }
        SetupCommand::CancelRepair => cancel_onboarding_repair(core, account).await,
        SetupCommand::SearchDefaults => search_onboarding_default_relays(core, account).await,
        SetupCommand::Search { relays } => {
            set_onboarding_discovery_relays(core, account, relays).await
        }
        SetupCommand::SuggestRepair { step } => {
            propose_onboarding_relay_repair(core, account, step).await
        }
        SetupCommand::ProposeRelays {
            step,
            reads,
            writes,
        } => propose_onboarding_relays(core, account, step, reads, writes).await,
        SetupCommand::SaveProfile { profile } => {
            save_onboarding_profile(core, account, profile).await
        }
    }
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

pub fn classify_key_input(_core: &Core, text: String, from: KeyInputFrom) -> KeyInput {
    onboarding::key_input::classify(&Zeroizing::new(text), from)
}

pub fn entered_relay(_core: &Core, text: String) -> Option<ShownRelay> {
    onboarding::relays::entered(&text)
}

pub fn check_relay_draft(
    _core: &Core,
    step: OnboardingStep,
    draft: Vec<RelayDraftEntry>,
) -> RelayDraftCheck {
    onboarding::relays::check_draft(&draft, step)
}

pub fn key_paste_began(core: &Core) {
    core.pasted_keys()
        .began(core.pasteboard().map(AsRef::as_ref));
}

pub fn key_paste_made(core: &Core, text: String) {
    core.pasted_keys().made(&Zeroizing::new(text));
}

pub fn key_form_left(core: &Core) -> bool {
    clear_pasted(core, core.pasted_keys().left())
}

/// Empties the clipboard when it still holds what was pasted at `generation`.
fn clear_pasted(core: &Core, generation: Option<clipboard::Generation>) -> bool {
    match (core.pasteboard(), generation) {
        (Some(pasteboard), Some(generation)) => {
            clipboard::clear_matching(pasteboard.as_ref(), generation)
        }
        _ => false,
    }
}

/// Takes the pasted key off the clipboard when the sign-in that used it ends, however it ends.
struct ClearedAfter<'a> {
    core: &'a Core,
    generation: Option<clipboard::Generation>,
}

impl Drop for ClearedAfter<'_> {
    fn drop(&mut self) {
        clear_pasted(self.core, self.generation.take());
    }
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
