// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from White Noise: whitenoise-ios/whitenoise-iosTests/AccountSetupPresentationTests.swift and
// AccountSetupProfilePresentationTests.swift
//! What the checklist and the steps without a relay list offer (`plans.rs`).

use super::*;
use crate::{
    ipc::U64Text,
    onboarding::{
        OnboardingCheckOutcome, OnboardingCheckPurpose, OnboardingDeviceDiscovery,
        OnboardingDevicePackage, OnboardingFindingContext, OnboardingRelayCapability,
        relays::default_relays,
    },
};

use OnboardingAction as Action;
use OnboardingStatus as Status;
use OnboardingStep as Step;

fn finding(issue: OnboardingIssue, endpoint: Option<&str>) -> OnboardingFinding {
    OnboardingFinding {
        issue,
        endpoint: endpoint.map(str::to_owned),
        context: OnboardingFindingContext::RecordDiscovery,
        purpose: OnboardingCheckPurpose::RecordLookup,
        outcome: OnboardingCheckOutcome::Failure,
        declared_capability: OnboardingRelayCapability::None,
        actions: Vec::new(),
        observed_revision: None,
    }
}

fn state(
    step: Step,
    status: Status,
    actions: &[Action],
    findings: Vec<OnboardingFinding>,
) -> OnboardingStepState {
    OnboardingStepState {
        step,
        status,
        check: CheckState::of(step, status, actions),
        failed: failed(step, status),
        lines: finding_lines(&findings),
        relay_plan: None,
        findings,
        actions: actions.to_vec(),
        checked_at: None,
    }
}

const STEPS: [Step; 6] = [
    Step::Profile,
    Step::Follows,
    Step::Relays,
    Step::InboxRelays,
    Step::SingleDevice,
    Step::KeyPackage,
];

/// Every step before `at` passed, `at` has `status`, and those after it wait.
fn snapshot(at: Step, status: Status, actions: &[Action]) -> OnboardingSnapshot {
    let current = STEPS.iter().position(|it| *it == at).expect("a step");
    let steps = STEPS
        .iter()
        .enumerate()
        .map(|(index, step)| match index.cmp(&current) {
            std::cmp::Ordering::Less => state(*step, Status::Passed, &[], Vec::new()),
            std::cmp::Ordering::Equal => state(*step, status, actions, Vec::new()),
            std::cmp::Ordering::Greater => state(*step, Status::Pending, &[], Vec::new()),
        })
        .collect();
    OnboardingSnapshot {
        account_id_hex: "ab".repeat(32),
        recovery_epoch: None,
        revision: U64Text(3),
        ready: false,
        steps,
        proposal: None,
        single_device_notice: None,
        cancellation_pending: false,
        default_relays: default_relays(),
        profile_plan: profile_plan(None, None),
    }
}

fn proposal(step: Step, profile: Option<UserProfile>) -> OnboardingRepairProposal {
    OnboardingRepairProposal {
        step,
        revision: U64Text(3),
        previous_event_id: None,
        read_relays: Vec::new(),
        write_relays: Vec::new(),
        profile,
        follows: None,
        relay_repair: None,
        inconclusive: false,
        relays: Vec::new(),
        valid: false,
        draft: Vec::new(),
    }
}

#[test]
fn a_check_is_shown_by_what_it_waits_for() {
    let check = |step, status, actions: &[Action]| CheckState::of(step, status, actions);
    assert_eq!(
        check(Step::Relays, Status::Checking, &[]),
        CheckState::Checking
    );
    assert_eq!(
        check(Step::Follows, Status::Skipped, &[]),
        CheckState::Skipped
    );
    assert_eq!(
        check(
            Step::SingleDevice,
            Status::NeedsInput,
            &[Action::ContinueAnyway]
        ),
        CheckState::Acknowledgment
    );
    // Skipping is only spoken of when it is offered.
    assert_eq!(
        check(
            Step::Profile,
            Status::NeedsInput,
            &[Action::ContinueWithout]
        ),
        CheckState::OptionalReview
    );
    assert_eq!(
        check(Step::Profile, Status::RetryableFailure, &[Action::Retry]),
        CheckState::RequiredFix
    );
    assert_eq!(
        check(Step::Relays, Status::NeedsInput, &[Action::ContinueWithout]),
        CheckState::RequiredFix
    );
    assert!(CheckState::Acknowledgment.needs_attention());
    assert!(!CheckState::Checking.needs_attention());
}

#[test]
fn findings_are_told_once_without_a_relay_that_answered_and_with_a_plain_address() {
    let long = format!("wss://{}.example", "a".repeat(300));
    let lines = finding_lines(&[
        finding(
            OnboardingIssue::Unreachable,
            Some("wss://relay.example\u{202e}"),
        ),
        finding(OnboardingIssue::Unreachable, Some("wss://relay.example")),
        finding(
            OnboardingIssue::InspectionCompleted,
            Some("wss://fine.example"),
        ),
        finding(OnboardingIssue::Missing, None),
        finding(OnboardingIssue::TimedOut, Some(&long)),
    ]);
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0].address.as_deref(), Some("wss://relay.example"));
    assert_eq!(lines[1].issue, OnboardingIssue::Missing);
    assert_eq!(lines[1].address, None);
    let cut = lines[2].address.as_deref().expect("an address");
    assert_eq!(cut.chars().count(), 201);
    assert!(cut.ends_with('…'));
}

#[test]
fn a_step_without_a_form_failed_when_it_cannot_go_on_by_itself() {
    assert!(failed(Step::SingleDevice, Status::RetryableFailure));
    assert!(failed(Step::KeyPackage, Status::WaitingForSigner));
    assert!(!failed(Step::Follows, Status::WaitingForSigner));
    assert!(!failed(Step::SingleDevice, Status::NeedsInput));
}

#[test]
fn the_first_unfinished_step_is_reviewed_once_it_waits_for_the_person() {
    let asks = snapshot(Step::Profile, Status::NeedsInput, &[Action::EditProfile]);
    assert_eq!(step_to_review(&asks, false, true), Some(Step::Profile));
    assert_eq!(step_to_review(&asks, true, true), None, "something runs");
    assert_eq!(
        step_to_review(&asks, false, false),
        None,
        "nothing is heard"
    );
    let mut cancelling = asks.clone();
    cancelling.cancellation_pending = true;
    assert_eq!(step_to_review(&cancelling, false, true), None);

    // A later step is not reviewed before the one that is checked.
    let mut later = snapshot(Step::Follows, Status::Checking, &[]);
    later.steps[4] = state(
        Step::SingleDevice,
        Status::NeedsInput,
        &[Action::ContinueAnyway],
        Vec::new(),
    );
    assert_eq!(step_to_review(&later, false, true), None);
}

#[test]
fn the_checks_stopped_before_a_step_that_waits_or_is_being_checked() {
    assert!(checks_stopped(&snapshot(
        Step::Relays,
        Status::Checking,
        &[]
    )));
    assert!(checks_stopped(&snapshot(
        Step::Relays,
        Status::Pending,
        &[]
    )));
    assert!(!checks_stopped(&snapshot(
        Step::Relays,
        Status::NeedsInput,
        &[]
    )));
    let mut ready = snapshot(Step::Relays, Status::Pending, &[]);
    ready.ready = true;
    assert!(!checks_stopped(&ready));
}

#[test]
fn the_profile_is_added_reviewed_or_finished_as_mdk_offers() {
    let step =
        |status, actions: &[Action], findings| state(Step::Profile, status, actions, findings);
    let add = step(
        Status::NeedsInput,
        &[Action::EditProfile, Action::ContinueWithout],
        Vec::new(),
    );
    let plan = profile_plan(Some(&add), None);
    assert_eq!(plan.primary, Some(ProfileAction::Save));
    assert!(plan.can_skip && !plan.can_discard && !plan.interrupted);
    assert_eq!(
        (plan.title, plan.lines),
        (ProfileTitle::Add, vec![ProfileLine::Add])
    );

    let ada = UserProfile {
        display_name: Some("Ada".to_owned()),
        ..Default::default()
    };
    let review = step(
        Status::NeedsInput,
        &[Action::ApproveRepair, Action::CancelRepair],
        Vec::new(),
    );
    let proposed = proposal(Step::Profile, Some(ada.clone()));
    let plan = profile_plan(Some(&review), Some(&proposed));
    assert_eq!(plan.profile, Some(ada.clone()));
    assert!(plan.can_discard);
    assert_eq!(
        (plan.title, plan.lines),
        (ProfileTitle::Review, vec![ProfileLine::Review])
    );
    // Another step's proposal is not the profile's.
    assert_eq!(
        profile_plan(Some(&review), Some(&proposal(Step::Relays, Some(ada)))).profile,
        None
    );

    // Its publication was begun: it is finished with a retry.
    let begun = step(
        Status::NeedsInput,
        &[Action::Retry, Action::ContinueWithout],
        Vec::new(),
    );
    let plan = profile_plan(Some(&begun), Some(&proposed));
    assert!(plan.interrupted && !plan.can_skip);
    assert_eq!(plan.primary, Some(ProfileAction::Retry));
    assert_eq!(
        (plan.title, plan.lines),
        (ProfileTitle::Interrupted, vec![ProfileLine::Interrupted])
    );

    let lost = step(
        Status::RetryableFailure,
        &[Action::Retry, Action::ContinueWithout],
        vec![
            finding(OnboardingIssue::Missing, None),
            finding(OnboardingIssue::Unreachable, None),
        ],
    );
    let plan = profile_plan(Some(&lost), None);
    assert_eq!(plan.title, ProfileTitle::NotLoaded);
    assert_eq!(
        plan.lines,
        vec![ProfileLine::Unreachable, ProfileLine::RetryOrSkip]
    );
    let nothing = step(
        Status::RetryableFailure,
        &[Action::CancelOnboarding],
        Vec::new(),
    );
    assert_eq!(
        profile_plan(Some(&nothing), None).lines,
        vec![ProfileLine::CannotContinue]
    );
}

#[test]
fn another_installation_is_dated_by_its_newest_package_but_never_in_the_future() {
    let package = |published_at| OnboardingDevicePackage {
        slot_id: "s".to_owned(),
        key_package_ref_hex: None,
        event_id_hex: "e".to_owned(),
        published_at,
        expires_at: None,
        usable: true,
        client: None,
    };
    let notice = OnboardingSingleDeviceNotice {
        discovery: OnboardingDeviceDiscovery::OtherInstallationPossible,
        other_packages: vec![package(0), package(500), package(700), package(2_000)],
        discovery_complete: true,
        acknowledged_at: None,
        other_published_at: None,
    };
    assert_eq!(other_published_at(&notice, 1_000), Some(700));
    assert_eq!(other_published_at(&notice, 100), None);
}
