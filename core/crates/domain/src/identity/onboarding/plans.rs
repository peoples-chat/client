// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupPresentation.swift,
// AccountSetupWayForward.swift, AccountSetupCheckPresentation.swift, AccountSetupDeviceNoticePresentation.swift,
// AccountSetupProfilePresentation.swift and whitenoise-mac/whitenoise-mac/Features/Onboarding/AccountSetupGuide.swift,
// AccountSetupStepPlans.swift
//! What the checklist and the steps without a relay list offer for a snapshot (O-3). The page words it.

use pc_rules::relays::plain_line;
use serde::Serialize;
use specta::Type;

use super::types::{
    OnboardingAction, OnboardingFinding, OnboardingIssue, OnboardingRepairProposal,
    OnboardingSingleDeviceNotice, OnboardingSnapshot, OnboardingStatus, OnboardingStep,
    OnboardingStepState,
};
use crate::{accounts::UserProfile, ipc::redact};

/// How long an address in a finding is shown.
const FINDING_ADDRESS_LENGTH: usize = 200;

/// How the checklist shows a step.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum CheckState {
    Pending,
    Checking,
    Passed,
    Skipped,
    /// It can be skipped.
    OptionalReview,
    RequiredFix,
    /// The notice about this device, to go on past.
    Acknowledgment,
}

impl CheckState {
    pub fn of(
        step: OnboardingStep,
        status: OnboardingStatus,
        actions: &[OnboardingAction],
    ) -> Self {
        match status {
            OnboardingStatus::Pending => Self::Pending,
            OnboardingStatus::Checking => Self::Checking,
            OnboardingStatus::Passed => Self::Passed,
            OnboardingStatus::Skipped => Self::Skipped,
            _ if step == OnboardingStep::SingleDevice
                && actions.contains(&OnboardingAction::ContinueAnyway) =>
            {
                Self::Acknowledgment
            }
            // Skipping is only spoken of when it is offered.
            _ if matches!(step, OnboardingStep::Profile | OnboardingStep::Follows)
                && actions.contains(&OnboardingAction::ContinueWithout) =>
            {
                Self::OptionalReview
            }
            _ => Self::RequiredFix,
        }
    }

    /// The person has something to do about it.
    pub fn needs_attention(self) -> bool {
        matches!(
            self,
            Self::OptionalReview | Self::RequiredFix | Self::Acknowledgment
        )
    }
}

/// What a finding says: its issue, and the relay it is about as plain text.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FindingLine {
    pub issue: OnboardingIssue,
    pub address: Option<String>,
}
redact!(FindingLine);

/// Each once, without a relay that answered: that is no problem, and no proof that it takes what is published.
pub fn finding_lines(findings: &[OnboardingFinding]) -> Vec<FindingLine> {
    let mut lines: Vec<FindingLine> = Vec::new();
    for finding in findings {
        if finding.issue == OnboardingIssue::InspectionCompleted {
            continue;
        }
        let line = FindingLine {
            issue: finding.issue,
            address: finding
                .endpoint
                .as_deref()
                .and_then(|endpoint| plain_line(endpoint, FINDING_ADDRESS_LENGTH)),
        };
        if !lines.contains(&line) {
            lines.push(line);
        }
    }
    lines
}

/// A step without a form of its own failed: its findings say why.
pub fn failed(step: OnboardingStep, status: OnboardingStatus) -> bool {
    status == OnboardingStatus::RetryableFailure
        || (step == OnboardingStep::KeyPackage && status == OnboardingStatus::WaitingForSigner)
}

fn is_complete(step: &OnboardingStepState) -> bool {
    matches!(
        step.status,
        OnboardingStatus::Passed | OnboardingStatus::Skipped
    )
}

/// The first unfinished step, once it waits for the person. Later ones are not reviewed out of order.
pub fn step_to_review(
    snapshot: &OnboardingSnapshot,
    busy: bool,
    connected: bool,
) -> Option<OnboardingStep> {
    if !connected || busy || snapshot.ready || snapshot.cancellation_pending {
        return None;
    }
    let step = snapshot.steps.iter().find(|step| !is_complete(step))?;
    step.check.needs_attention().then_some(step.step)
}

/// The checks stopped before a step that still waits or is being checked.
pub fn checks_stopped(snapshot: &OnboardingSnapshot) -> bool {
    if snapshot.ready || snapshot.cancellation_pending {
        return false;
    }
    snapshot
        .steps
        .iter()
        .find(|step| !is_complete(step))
        .is_some_and(|step| {
            matches!(
                step.status,
                OnboardingStatus::Pending | OnboardingStatus::Checking
            )
        })
}

/// MDK takes neither an approval nor a withdrawal: its publication was begun, and is finished with a retry.
pub fn is_begun(proposal: Option<&OnboardingRepairProposal>, actions: &[OnboardingAction]) -> bool {
    proposal.is_some()
        && !actions.contains(&OnboardingAction::ApproveRepair)
        && !actions.contains(&OnboardingAction::CancelRepair)
}

pub fn proposal_of(
    proposal: Option<&OnboardingRepairProposal>,
    step: OnboardingStep,
) -> Option<&OnboardingRepairProposal> {
    proposal.filter(|proposal| proposal.step == step)
}

/// What the profile's screen presses first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProfileAction {
    Save,
    Retry,
}

/// What the profile's screen is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProfileTitle {
    Interrupted,
    Review,
    Add,
    NotLoaded,
}

/// What the profile's screen explains, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProfileLine {
    CannotContinue,
    Interrupted,
    Review,
    Add,
    /// Why the published profile was not read.
    TimedOut,
    Unreachable,
    Malformed,
    Failed,
    RetryOrSkip,
    Retry,
}

/// What the profile's screen offers.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePlan {
    /// What a proposal would publish, to fill the form with.
    pub profile: Option<UserProfile>,
    pub interrupted: bool,
    pub primary: Option<ProfileAction>,
    pub can_skip: bool,
    pub can_discard: bool,
    pub title: ProfileTitle,
    pub lines: Vec<ProfileLine>,
}
redact!(ProfilePlan);

pub fn profile_plan(
    step: Option<&OnboardingStepState>,
    proposal: Option<&OnboardingRepairProposal>,
) -> ProfilePlan {
    let actions = step.map_or(&[][..], |step| &step.actions[..]);
    let offers = |action| actions.contains(&action);
    let proposal = proposal_of(proposal, OnboardingStep::Profile);
    let profile = proposal.and_then(|proposal| proposal.profile.clone());
    let interrupted = is_begun(proposal, actions);
    let can_edit = !interrupted
        && (offers(OnboardingAction::EditProfile) || offers(OnboardingAction::ApproveRepair));
    let can_skip = !interrupted && offers(OnboardingAction::ContinueWithout);
    let primary = if can_edit {
        Some(ProfileAction::Save)
    } else {
        offers(OnboardingAction::Retry).then_some(ProfileAction::Retry)
    };
    let title = if interrupted {
        ProfileTitle::Interrupted
    } else if profile.is_some() {
        ProfileTitle::Review
    } else if can_edit {
        ProfileTitle::Add
    } else {
        ProfileTitle::NotLoaded
    };
    let lines = if primary.is_none() && !can_skip {
        vec![ProfileLine::CannotContinue]
    } else if interrupted {
        vec![ProfileLine::Interrupted]
    } else if profile.is_some() {
        vec![ProfileLine::Review]
    } else if can_edit {
        vec![ProfileLine::Add]
    } else {
        let lookup = step
            .into_iter()
            .flat_map(|step| &step.findings)
            .find_map(|finding| match finding.issue {
                OnboardingIssue::TimedOut => Some(ProfileLine::TimedOut),
                OnboardingIssue::Unreachable => Some(ProfileLine::Unreachable),
                OnboardingIssue::Malformed => Some(ProfileLine::Malformed),
                _ => None,
            });
        vec![
            lookup.unwrap_or(ProfileLine::Failed),
            if can_skip {
                ProfileLine::RetryOrSkip
            } else {
                ProfileLine::Retry
            },
        ]
    };
    ProfilePlan {
        profile,
        interrupted,
        primary,
        can_skip,
        can_discard: offers(OnboardingAction::CancelRepair),
        title,
        lines,
    }
}

/// When the newest key package another installation published was published, in unix seconds. Relays name these
/// dates: a missing one is 0, and one in the future is not shown.
pub fn other_published_at(notice: &OnboardingSingleDeviceNotice, now: u64) -> Option<u64> {
    notice
        .other_packages
        .iter()
        .map(|package| package.published_at)
        .filter(|at| *at > 0 && *at <= now)
        .max()
}

#[cfg(test)]
#[path = "plans_tests.rs"]
mod tests;
