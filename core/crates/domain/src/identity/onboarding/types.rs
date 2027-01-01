// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/onboarding.rs
//! What the onboarding area puts on the wire.

use marmot_app as native;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    plans::{self, CheckState, FindingLine, ProfilePlan},
    relay_plan::{self, RelayStepPlan},
    relays::{self, DefaultRelays, DraftRelay, ProposedRelay, RelayRepairRow},
};
use crate::{
    accounts::{AccountItem, AccountNext, SignedInAccount, UserProfile},
    ipc::{U64Text, redact},
    scope::AccountScopeInfo,
};

/// An enum without data that has MDK's variants, and its conversion. A variant MDK adds is a compile error.
macro_rules! mirror {
    ($(#[$meta:meta])* $name:ident { $($(#[$variant_meta:meta])* $variant:ident,)+ }) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
        #[serde(rename_all = "camelCase")]
        pub enum $name {
            $($(#[$variant_meta])* $variant,)+
        }

        impl From<native::$name> for $name {
            fn from(value: native::$name) -> Self {
                match value {
                    $(native::$name::$variant => Self::$variant,)+
                }
            }
        }

        impl From<$name> for native::$name {
            fn from(value: $name) -> Self {
                match value {
                    $($name::$variant => Self::$variant,)+
                }
            }
        }
    };
}

mirror! {
    /// In the order they are checked.
    OnboardingStep {
        Profile,
        Follows,
        Relays,
        InboxRelays,
        SingleDevice,
        KeyPackage,
    }
}

mirror! {
    OnboardingStatus {
        Pending,
        Checking,
        Passed,
        NeedsInput,
        RetryableFailure,
        WaitingForSigner,
        Skipped,
    }
}

mirror! {
    OnboardingIssue {
        Missing,
        Malformed,
        FutureDated,
        InvalidRelay,
        RetiredRelay,
        UnsafeRelay,
        Unreachable,
        TimedOut,
        AuthenticationRequired,
        PaymentRequired,
        AccessRestricted,
        NoUsableRoute,
        PublicationFailed,
        SignerUnavailable,
        SignerRejected,
        RecordChanged,
        Interrupted,
        TooManyRelays,
        MultiDeviceUnsupported,
        OtherInstallationPossible,
        DiscoveryIncomplete,
        /// The relay answered. No fault, and no promise that it takes what is published.
        InspectionCompleted,
        /// A relay refused the check for too many requests (new in MDK after v0.19.0).
        RateLimited,
    }
}

mirror! {
    OnboardingAction {
        Retry,
        ContinueWithout,
        UseRecommendedRelays,
        EditRelays,
        EditProfile,
        EditFollows,
        ApproveRepair,
        CancelRepair,
        ReconnectSigner,
        EditDiscoveryRelays,
        ContinueAnyway,
        CancelOnboarding,
        /// Advice only: readiness never depends on it.
        RemoveUnusableRelays,
    }
}

mirror! {
    OnboardingFindingContext {
        Unknown,
        RecordDiscovery,
        PublishedDeclaration,
        DeclaredRoute,
        RepairApproval,
        RepairPublication,
    }
}

mirror! {
    OnboardingCheckPurpose {
        Unknown,
        RecordLookup,
        DeclarationValidation,
        DirectoryQuery,
        SourceFreshness,
        EventPublication,
    }
}

mirror! {
    OnboardingCheckOutcome {
        Unknown,
        Success,
        Failure,
    }
}

mirror! {
    OnboardingRelayTagRole {
        Other,
        Unmarked,
        Read,
        Write,
        Inbox,
    }
}

mirror! {
    OnboardingRelayTagDisposition {
        Retained,
        Removed,
        Added,
    }
}

mirror! {
    OnboardingRelayCapability {
        None,
        Read,
        Write,
        ReadAndWrite,
        Inbox,
    }
}

mirror! {
    OnboardingRelayRepairMode {
        /// Cannot be approved.
        ManualReview,
        RemovalOnly,
        Additive,
        RemovalAndAdditive,
    }
}

mirror! {
    /// Why a relay repair removes an entry. `none` on those it keeps and adds.
    OnboardingRelayRemovalReason {
        None,
        Retired,
        AuthenticationRequired,
        PaymentRequired,
    }
}

mirror! {
    OnboardingDeviceDiscovery {
        NoneFound,
        OtherInstallationPossible,
        Unknown,
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingFinding {
    pub issue: OnboardingIssue,
    pub endpoint: Option<String>,
    pub context: OnboardingFindingContext,
    pub purpose: OnboardingCheckPurpose,
    pub outcome: OnboardingCheckOutcome,
    /// The role the published list gives the relay. Never evidence that it takes what is published.
    pub declared_capability: OnboardingRelayCapability,
    pub actions: Vec<OnboardingAction>,
    /// The first snapshot that had it, in this recovery epoch.
    pub observed_revision: Option<U64Text>,
}
redact!(OnboardingFinding);

impl From<native::OnboardingFinding> for OnboardingFinding {
    fn from(value: native::OnboardingFinding) -> Self {
        Self {
            issue: value.issue.into(),
            endpoint: value.endpoint,
            context: value.context.into(),
            purpose: value.purpose.into(),
            outcome: value.outcome.into(),
            declared_capability: value.declared_capability.into(),
            actions: converted(value.actions),
            observed_revision: value.observed_revision.map(U64Text),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingStepState {
    pub step: OnboardingStep,
    pub status: OnboardingStatus,
    pub findings: Vec<OnboardingFinding>,
    /// What MDK accepts for this step now. Offer nothing else.
    pub actions: Vec<OnboardingAction>,
    /// Unix seconds.
    #[specta(type = Option<u32>)]
    pub checked_at: Option<u64>,
    /// How the checklist shows it.
    pub check: CheckState,
    /// A step without a form of its own failed: its `lines` say why.
    pub failed: bool,
    /// Its findings as they are told, each once.
    pub lines: Vec<FindingLine>,
    /// For a relay step: what its screen offers and says.
    pub relay_plan: Option<RelayStepPlan>,
}
redact!(OnboardingStepState);

impl From<native::OnboardingStepState> for OnboardingStepState {
    fn from(value: native::OnboardingStepState) -> Self {
        let (step, status) = (value.step.into(), value.status.into());
        let findings: Vec<OnboardingFinding> = converted(value.findings);
        let actions: Vec<OnboardingAction> = converted(value.actions);
        Self {
            check: CheckState::of(step, status, &actions),
            failed: plans::failed(step, status),
            lines: plans::finding_lines(&findings),
            relay_plan: None,
            step,
            status,
            findings,
            actions,
            checked_at: value.checked_at,
        }
    }
}

/// A tag of a relay list, as it was published.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingRelayTag {
    pub fields: Vec<String>,
    pub endpoint: Option<String>,
    pub role: OnboardingRelayTagRole,
}
redact!(OnboardingRelayTag);

impl From<native::OnboardingRelayTag> for OnboardingRelayTag {
    fn from(value: native::OnboardingRelayTag) -> Self {
        Self {
            fields: value.fields,
            endpoint: value.endpoint,
            role: value.role.into(),
        }
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingRelayTagChange {
    pub disposition: OnboardingRelayTagDisposition,
    pub before_index: Option<u32>,
    pub after_index: Option<u32>,
    pub fields: Vec<String>,
    pub endpoint: Option<String>,
    pub role: OnboardingRelayTagRole,
    pub restores: OnboardingRelayCapability,
    pub removal_reason: OnboardingRelayRemovalReason,
}
redact!(OnboardingRelayTagChange);

impl From<native::OnboardingRelayTagChange> for OnboardingRelayTagChange {
    fn from(value: native::OnboardingRelayTagChange) -> Self {
        Self {
            disposition: value.disposition.into(),
            before_index: value.before_index.map(index),
            after_index: value.after_index.map(index),
            fields: value.fields,
            endpoint: value.endpoint,
            role: value.role.into(),
            restores: value.restores.into(),
            removal_reason: value.removal_reason.into(),
        }
    }
}

/// The published relay list and what would replace it.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingRelayRepair {
    pub mode: OnboardingRelayRepairMode,
    pub original_event_id: Option<String>,
    pub original_content: String,
    pub proposed_content: String,
    pub before_tags: Vec<OnboardingRelayTag>,
    pub after_tags: Vec<OnboardingRelayTag>,
    pub changes: Vec<OnboardingRelayTagChange>,
    /// What it changes, entry by entry, as the user reads it.
    pub rows: Vec<RelayRepairRow>,
    /// It publishes only the changes it tells of, and each is a relay's. A manual review never is.
    pub approvable: bool,
    /// What is edited instead: for a manual review the list as it is, else as it would be.
    pub draft: Vec<DraftRelay>,
    /// Replacing the list with the step's defaults changes something.
    pub differs_from_defaults: bool,
}
redact!(OnboardingRelayRepair);

impl OnboardingRelayRepair {
    /// With what the user reads of it. It differs from the defaults until its proposal's step says otherwise.
    pub fn new(
        mode: OnboardingRelayRepairMode,
        original_event_id: Option<String>,
        original_content: String,
        proposed_content: String,
        before_tags: Vec<OnboardingRelayTag>,
        after_tags: Vec<OnboardingRelayTag>,
        changes: Vec<OnboardingRelayTagChange>,
    ) -> Self {
        let mut repair = Self {
            mode,
            original_event_id,
            original_content,
            proposed_content,
            before_tags,
            after_tags,
            rows: relays::repair_rows(&changes),
            changes,
            approvable: false,
            draft: Vec::new(),
            differs_from_defaults: true,
        };
        repair.approvable = relays::is_approvable(&repair);
        repair.draft = relays::repair_draft(&repair);
        repair
    }
}

impl From<native::OnboardingRelayRepair> for OnboardingRelayRepair {
    fn from(value: native::OnboardingRelayRepair) -> Self {
        Self::new(
            value.mode.into(),
            value.original_event_id,
            value.original_content,
            value.proposed_content,
            converted(value.before_tags),
            converted(value.after_tags),
            converted(value.changes),
        )
    }
}

/// What an approval publishes.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingRepairProposal {
    pub step: OnboardingStep,
    pub revision: U64Text,
    pub previous_event_id: Option<String>,
    pub read_relays: Vec<String>,
    pub write_relays: Vec<String>,
    pub profile: Option<UserProfile>,
    pub follows: Option<Vec<String>>,
    pub relay_repair: Option<OnboardingRelayRepair>,
    /// The check it was built on was inconclusive, so a relay that did not answer may hold newer settings. Approve it only
    /// when the user accepted that risk.
    pub inconclusive: bool,
    /// For a relay step: the relays it proposes, each once, with what each is for.
    pub relays: Vec<ProposedRelay>,
    /// For a relay step: all of it can be shown for what it is, and it is complete. Nothing else is approved.
    pub valid: bool,
    /// For a relay step: the list that is edited instead of it.
    pub draft: Vec<DraftRelay>,
}
redact!(OnboardingRepairProposal);

impl From<native::OnboardingRepairProposal> for OnboardingRepairProposal {
    fn from(value: native::OnboardingRepairProposal) -> Self {
        let step = value.step.into();
        let mut relay_repair: Option<OnboardingRelayRepair> = value.relay_repair.map(Into::into);
        if let Some(repair) = &mut relay_repair {
            repair.differs_from_defaults = relays::differs_from_step_defaults(repair, step);
        }
        let relay_step = matches!(step, OnboardingStep::Relays | OnboardingStep::InboxRelays);
        let (shown, valid, draft) = if relay_step {
            let (read, write) = (&value.read_relays, &value.write_relays);
            let draft = match &relay_repair {
                Some(repair) => repair.draft.clone(),
                None => relays::draft_of_proposal(read, write),
            };
            let valid = relays::is_valid_relay_proposal(step, read, write, relay_repair.as_ref());
            (relays::proposed_relays(read, write), valid, draft)
        } else {
            (Vec::new(), false, Vec::new())
        };
        Self {
            step,
            revision: U64Text(value.revision),
            previous_event_id: value.previous_event_id,
            read_relays: value.read_relays,
            write_relays: value.write_relays,
            profile: value.profile.map(Into::into),
            follows: value.follows,
            relay_repair,
            inconclusive: value.inconclusive,
            relays: shown,
            valid,
            draft,
        }
    }
}

/// A KeyPackage of the account that this installation did not publish.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingDevicePackage {
    pub slot_id: String,
    pub key_package_ref_hex: Option<String>,
    pub event_id_hex: String,
    /// Unix seconds. When it was published, not when the device was last active.
    #[specta(type = u32)]
    pub published_at: u64,
    /// Unix seconds.
    #[specta(type = Option<u32>)]
    pub expires_at: Option<u64>,
    pub usable: bool,
    /// The app name its publisher claims. Show it as plain text and trust it for nothing.
    pub client: Option<String>,
}
redact!(OnboardingDevicePackage);

impl From<native::OnboardingDevicePackage> for OnboardingDevicePackage {
    fn from(value: native::OnboardingDevicePackage) -> Self {
        Self {
            slot_id: value.slot_id,
            key_package_ref_hex: value.key_package_ref_hex,
            event_id_hex: value.event_id_hex,
            published_at: value.published_at,
            expires_at: value.expires_at,
            usable: value.usable,
            client: value.client,
        }
    }
}

/// Signing in alone brings no chats. What was found of other installations.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingSingleDeviceNotice {
    pub discovery: OnboardingDeviceDiscovery,
    pub other_packages: Vec<OnboardingDevicePackage>,
    pub discovery_complete: bool,
    /// Unix seconds.
    #[specta(type = Option<u32>)]
    pub acknowledged_at: Option<u64>,
    /// When the newest of `other_packages` was published, in unix seconds; none in the future.
    #[specta(type = Option<u32>)]
    pub other_published_at: Option<u64>,
}
redact!(OnboardingSingleDeviceNotice);

impl From<native::OnboardingSingleDeviceNotice> for OnboardingSingleDeviceNotice {
    fn from(value: native::OnboardingSingleDeviceNotice) -> Self {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_secs());
        let mut notice = Self {
            discovery: value.discovery.into(),
            other_packages: converted(value.other_packages),
            discovery_complete: value.discovery_complete,
            acknowledged_at: value.acknowledged_at,
            other_published_at: None,
        };
        notice.other_published_at = plans::other_published_at(&notice, now);
        notice
    }
}

/// The saved setup of an account. MDK keeps it over restarts.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingSnapshot {
    pub account_id_hex: String,
    /// Set after a recovery. Revisions are ordered within one epoch only.
    pub recovery_epoch: Option<String>,
    pub revision: U64Text,
    pub ready: bool,
    pub steps: Vec<OnboardingStepState>,
    pub proposal: Option<OnboardingRepairProposal>,
    pub single_device_notice: Option<OnboardingSingleDeviceNotice>,
    /// The sign-in is being cancelled. All there is to do is to cancel it again.
    pub cancellation_pending: bool,
    /// What "Use Default Relays" adds, and where existing settings are searched.
    pub default_relays: DefaultRelays,
    /// What the profile's screen offers.
    pub profile_plan: ProfilePlan,
}
redact!(OnboardingSnapshot);

impl From<native::OnboardingSnapshot> for OnboardingSnapshot {
    fn from(value: native::OnboardingSnapshot) -> Self {
        Self {
            account_id_hex: value.account_id_hex,
            recovery_epoch: value.recovery_epoch,
            revision: U64Text(value.revision),
            ready: value.ready,
            steps: converted(value.steps),
            proposal: value.proposal.map(Into::into),
            single_device_notice: value.single_device_notice.map(Into::into),
            cancellation_pending: value.cancellation_pending,
            default_relays: relays::default_relays(),
            profile_plan: plans::profile_plan(None, None),
        }
        .planned()
    }
}

impl OnboardingSnapshot {
    /// With what its screens offer.
    fn planned(mut self) -> Self {
        let profile = self
            .steps
            .iter()
            .find(|step| step.step == OnboardingStep::Profile);
        self.profile_plan = plans::profile_plan(profile, self.proposal.as_ref());
        for index in 0..self.steps.len() {
            if matches!(
                self.steps[index].step,
                OnboardingStep::Relays | OnboardingStep::InboxRelays
            ) {
                let plan = relay_plan::relay_plan(
                    &self.steps[index],
                    self.proposal.as_ref(),
                    &self.default_relays,
                );
                self.steps[index].relay_plan = Some(plan);
            }
        }
        self
    }
}

/// An account whose private key was entered.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BegunOnboarding {
    pub account: AccountItem,
    /// None when the user switched to another account meanwhile, or the page was replaced.
    pub scope: Option<AccountScopeInfo>,
    /// None when the account needs no interactive setup: one begun the old way was finished that way.
    pub snapshot: Option<OnboardingSnapshot>,
}
redact!(BegunOnboarding);

/// An account that cannot be used yet.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountOnboarding {
    pub account_id_hex: String,
    pub state: AccountOnboardingState,
}
redact!(AccountOnboarding);

#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AccountOnboardingState {
    Unfinished {
        snapshot: Box<OnboardingSnapshot>,
    },
    /// Its saved setup cannot be read. `recoverOnboarding` is the way on.
    RecoveryRequired,
    /// Its saved setup could not be read this time.
    Unreadable,
}
redact!(AccountOnboardingState);

/// What a sign-in with a key needs the user to decide before it goes on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignInQuestion {
    /// Another of the account's devices unlinked this one. Yes removes the account here and signs in again.
    RemoveUnlinked,
    /// The account's setup on this device cannot be read. Yes resets it, accepting that a key package may stay on the
    /// relays.
    Recover,
}

/// How a sign-in with a key went.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SignInOutcome {
    /// Signed in. With a snapshot the setup begins; without one the account needs none.
    Begun { begun: Box<BegunOnboarding> },
    /// Signed in, after the setup that could not be read was reset.
    Recovered { signed_in: SignedInAccount },
    /// The user decides first. Nothing was changed: sign in again with the answer.
    Asks { question: SignInQuestion },
}
redact!(SignInOutcome);

/// A sign-in that was cancelled.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CancelledOnboarding {
    pub next: AccountNext,
}
redact!(CancelledOnboarding);

/// A setup that was reset. The account is signed out, and needs its private key again.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RecoveredOnboarding {
    /// What the next setup's snapshots carry.
    pub recovery_epoch: String,
    pub next: AccountNext,
}
redact!(RecoveredOnboarding);

fn converted<From, To: std::convert::From<From>>(values: Vec<From>) -> Vec<To> {
    values.into_iter().map(Into::into).collect()
}

/// A place in a relay list.
fn index(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}
