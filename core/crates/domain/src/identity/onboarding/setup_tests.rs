// SPDX-License-Identifier: AGPL-3.0-only
// The account setup as its screens drive it (`setup.rs`).

use serde_json::json;
use tokio::sync::mpsc;

use super::*;
use crate::onboarding::{OnboardingStepState, plans, relays::default_relays};

const STEPS: [OnboardingStep; 6] = [
    OnboardingStep::Profile,
    OnboardingStep::Follows,
    OnboardingStep::Relays,
    OnboardingStep::InboxRelays,
    OnboardingStep::SingleDevice,
    OnboardingStep::KeyPackage,
];

/// Every step before `at` passed, `at` has `status`, and those after it wait. None: all passed.
fn snapshot(revision: u64, at: Option<(OnboardingStep, OnboardingStatus)>) -> OnboardingSnapshot {
    let current = at.map_or(STEPS.len(), |(step, _)| {
        STEPS.iter().position(|it| *it == step).expect("a step")
    });
    let steps = STEPS
        .iter()
        .enumerate()
        .map(|(index, step)| {
            let status = match index.cmp(&current) {
                std::cmp::Ordering::Less => OnboardingStatus::Passed,
                std::cmp::Ordering::Equal => at.expect("a step").1,
                std::cmp::Ordering::Greater => OnboardingStatus::Pending,
            };
            OnboardingStepState {
                step: *step,
                status,
                findings: Vec::new(),
                actions: Vec::new(),
                checked_at: None,
                check: plans::CheckState::of(*step, status, &[]),
                failed: plans::failed(*step, status),
                lines: Vec::new(),
                relay_plan: None,
            }
        })
        .collect();
    OnboardingSnapshot {
        account_id_hex: "ab".repeat(32),
        recovery_epoch: None,
        revision: U64Text(revision),
        ready: at.is_none(),
        steps,
        proposal: None,
        single_device_notice: None,
        cancellation_pending: false,
        default_relays: default_relays(),
        profile_plan: plans::profile_plan(None, None),
    }
}

fn checking(revision: u64) -> OnboardingSnapshot {
    snapshot(
        revision,
        Some((OnboardingStep::Relays, OnboardingStatus::Checking)),
    )
}

fn to_review(revision: u64) -> OnboardingSnapshot {
    snapshot(
        revision,
        Some((OnboardingStep::Relays, OnboardingStatus::NeedsInput)),
    )
}

fn ready(revision: u64) -> OnboardingSnapshot {
    snapshot(revision, None)
}

/// A setup a screen follows, whose checks ran until `reached`.
fn followed(reached: OnboardingSnapshot) -> (AccountSetup, u64) {
    let setup = AccountSetup::new(checking(1));
    let (session, next) = setup.connected(checking(1), false);
    assert_eq!(next, Connected::Advance);
    assert!(setup.answered(session, reached));
    setup.finished(session, None);
    (setup, session)
}

#[test]
fn a_screen_that_connects_runs_the_checks_at_once_and_nothing_waits_for_the_person_meanwhile() {
    let setup = AccountSetup::new(checking(1));
    let before = setup.view();
    assert!(!before.connected && before.running.is_none() && !before.waits_for_person);

    let (session, next) = setup.connected(to_review(2), true);
    assert_eq!(next, Connected::Advance);
    let view = setup.view();
    assert!(view.connected && setup.links_devices());
    assert_eq!(view.running, Some(SetupRunning::Advance));
    assert_eq!(view.snapshot.revision, U64Text(2));
    assert!(!view.waits_for_person && !view.can_finish);
    assert!(view.version.0 > before.version.0);

    setup.finished(session, None);
    let view = setup.view();
    assert_eq!(view.running, None);
    assert!(view.waits_for_person, "a step to review");
}

#[test]
fn a_ready_setup_connects_without_checks_and_can_be_finished() {
    let setup = AccountSetup::new(ready(3));
    let (_, next) = setup.connected(ready(3), false);
    assert_eq!(next, Connected::Nothing);
    let view = setup.view();
    assert!(view.can_finish && !view.waits_for_person);

    let mut pending = ready(4);
    pending.cancellation_pending = true;
    setup.apply(pending);
    assert!(!setup.view().can_finish, "not ready for good");
}

#[test]
fn a_sign_in_being_cancelled_waits_for_the_screen_to_cancel_it_again() {
    let mut pending = checking(2);
    pending.cancellation_pending = true;
    let setup = AccountSetup::new(checking(1));
    let (_, next) = setup.connected(pending, false);
    assert_eq!(next, Connected::Nothing);
    let view = setup.view();
    assert!(view.running.is_none() && !view.waits_for_person && !view.can_finish);

    let session = setup.cancelling().expect("cancelling");
    assert_eq!(setup.view().running, Some(SetupRunning::Cancel));
    setup.cancel_ended(session, true);
    let view = setup.view();
    assert!(view.cancelled && !view.connected && view.running.is_none());
    assert!(view.waits_for_person);
}

#[test]
fn one_command_at_a_time_while_a_screen_follows_and_the_sign_in_is_not_cancelled() {
    let setup = AccountSetup::new(to_review(1));
    assert_eq!(setup.take(SetupRunning::Retry), None, "nothing follows it");

    let (setup, session) = followed(to_review(2));
    assert_eq!(setup.take(SetupRunning::Retry), Some(session));
    assert_eq!(setup.take(SetupRunning::Skip), None, "one runs");
    assert_eq!(setup.cancelling(), None, "cancelling waits for it");
    setup.finished(session, None);

    let cancelling = setup.cancelling().expect("cancelling");
    setup.cancel_ended(cancelling, true);
    assert_eq!(setup.take(SetupRunning::Advance), None, "cancelled");
    assert_eq!(setup.cancelling(), None, "cancelled already");
}

#[test]
fn a_step_screen_stays_on_the_snapshot_its_command_started_from_until_the_command_is_done() {
    let (setup, session) = followed(to_review(2));
    assert_eq!(setup.take(SetupRunning::Retry), Some(session));
    // What MDK passes through meanwhile.
    setup.apply(checking(3));
    let view = setup.view();
    assert_eq!(
        view.snapshot.revision,
        U64Text(3),
        "the checklist follows it"
    );
    assert_eq!(view.settled.revision, U64Text(2));

    // The command's answer; then the checks run again, and a screen shows what the command led to.
    assert!(setup.answered(session, checking(4)));
    assert!(setup.advancing(session));
    let view = setup.view();
    assert_eq!(view.running, Some(SetupRunning::Advance));
    assert_eq!(view.settled.revision, U64Text(4));

    setup.answered(session, to_review(5));
    setup.finished(session, None);
    let view = setup.view();
    assert_eq!(view.settled, view.snapshot);
    assert!(setup.done(session));
}

#[test]
fn the_checks_do_not_run_again_once_the_setup_is_ready_or_being_cancelled() {
    let (setup, session) = followed(to_review(2));
    setup.take(SetupRunning::Approve);
    setup.answered(session, ready(3));
    assert!(!setup.advancing(session));

    let mut pending = checking(4);
    pending.cancellation_pending = true;
    setup.answered(session, pending);
    assert!(!setup.advancing(session));
}

#[test]
fn an_older_snapshot_or_one_of_another_recovery_changes_nothing_but_a_new_connection_takes_a_reset()
{
    let (setup, session) = followed(to_review(5));
    setup.apply(checking(4));
    assert_eq!(setup.view().snapshot.revision, U64Text(5));

    let mut recovered = checking(1);
    recovered.recovery_epoch = Some("epoch".to_owned());
    setup.apply(recovered.clone());
    assert!(!setup.answered(session + 1, recovered.clone()));
    assert_eq!(setup.view().snapshot.recovery_epoch, None);

    let mut other = to_review(9);
    other.account_id_hex = "cd".repeat(32);
    setup.apply(other);
    assert_eq!(setup.view().snapshot.revision, U64Text(5));

    setup.connected(recovered, false);
    assert_eq!(
        setup.view().snapshot.recovery_epoch.as_deref(),
        Some("epoch")
    );
}

#[test]
fn what_a_command_of_an_earlier_connection_led_to_changes_nothing() {
    let (setup, old) = followed(to_review(2));
    assert_eq!(setup.take(SetupRunning::Retry), Some(old));
    setup.suspended(old);
    let view = setup.view();
    assert!(!view.connected && view.running.is_none());
    assert_eq!(setup.take(SetupRunning::Retry), None);

    let (session, next) = setup.connected(to_review(2), false);
    assert_eq!(next, Connected::Advance);
    assert!(!setup.answered(old, checking(3)));
    setup.finished(old, Some(SetupFailure::Operation));
    let view = setup.view();
    assert_eq!(
        view.running,
        Some(SetupRunning::Advance),
        "the new checks run"
    );
    assert_eq!(view.failure, None);
    assert!(!setup.done(old));

    // The screen of the earlier connection goes after the new one opened.
    setup.suspended(old);
    assert!(setup.view().connected);
    setup.finished(session, None);
    assert!(setup.done(session));
}

#[test]
fn a_failure_waits_for_the_person_until_the_next_command_or_connection() {
    let (setup, session) = followed(ready(2));
    setup.take(SetupRunning::Advance);
    setup.finished(session, Some(SetupFailure::TooLarge));
    let view = setup.view();
    assert_eq!(view.failure, Some(SetupFailure::TooLarge));
    assert!(view.waits_for_person && !view.can_finish);
    assert!(!setup.done(session));

    setup.take(SetupRunning::Advance);
    assert_eq!(setup.view().failure, None);
    setup.finished(session, Some(SetupFailure::Operation));
    setup.connected(ready(2), false);
    assert_eq!(setup.view().failure, None);
}

#[test]
fn a_cancellation_that_failed_closes_the_sign_in_and_a_new_connection_begins_again() {
    let (setup, _) = followed(to_review(2));
    let session = setup.cancelling().expect("cancelling");
    assert_eq!(setup.view().running, Some(SetupRunning::Cancel));
    setup.cancel_ended(session, false);
    let view = setup.view();
    assert_eq!(view.failure, Some(SetupFailure::CloseSignIn));
    assert!(!view.connected && view.running.is_none());

    let session = setup.cancelling().expect("again");
    setup.cancel_ended(session, true);
    assert!(setup.view().cancelled);

    // Signed in again later.
    setup.connected(to_review(3), false);
    let view = setup.view();
    assert!(!view.cancelled && view.connected);
}

#[test]
fn the_checks_that_stopped_wait_for_the_person() {
    let (setup, _) = followed(snapshot(
        2,
        Some((
            OnboardingStep::KeyPackage,
            OnboardingStatus::RetryableFailure,
        )),
    ));
    assert!(setup.view().waits_for_person);
    let (setup, _) = followed(checking(2));
    assert!(setup.view().waits_for_person, "nothing runs them any more");
}

#[test]
fn the_step_to_review_and_the_checks_to_run_again_are_told_while_nothing_runs() {
    let (setup, session) = followed(to_review(2));
    let view = setup.view();
    assert_eq!(view.review, Some(OnboardingStep::Relays));
    assert!(!view.needs_check_again);
    setup.take(SetupRunning::Advance);
    assert_eq!(setup.view().review, None, "something runs");
    setup.finished(session, None);

    let (setup, session) = followed(checking(2));
    let view = setup.view();
    assert!(view.needs_check_again && view.review.is_none());
    setup.take(SetupRunning::Advance);
    assert!(!setup.view().needs_check_again, "the checks run");
    setup.finished(session, Some(SetupFailure::Operation));
    assert!(!setup.view().needs_check_again, "they failed");
    setup.take(SetupRunning::Advance);
    setup.finished(session, None);
    assert!(setup.view().needs_check_again);
    setup.suspended(session);
    assert!(!setup.view().needs_check_again, "nothing is heard");
}

#[test]
fn what_failed_is_told_apart_by_its_code() {
    let failure = |error: CommandError| failure_of(&OpenError::Command(error));
    assert_eq!(
        failure(CommandError::OnboardingActionUnavailable),
        SetupFailure::SettingsChanged
    );
    assert_eq!(
        failure(CommandError::UnknownAccount {
            account_ref: "x".to_owned()
        }),
        SetupFailure::Operation
    );
    assert_eq!(
        failure_of(&OpenError::SCOPE_CLOSED),
        SetupFailure::Operation
    );
}

#[test]
fn commands_are_read_as_the_page_writes_them_and_views_are_written_in_camel_case() {
    let command: SetupCommand = serde_json::from_value(json!({
        "type": "approve", "revision": "7", "recoveryEpoch": null, "acceptsInconclusiveCheck": true
    }))
    .expect("approve");
    assert!(matches!(
        command,
        SetupCommand::Approve {
            revision: U64Text(7),
            accepts_inconclusive_check: true,
            ..
        }
    ));
    let command: SetupCommand = serde_json::from_value(json!({
        "type": "proposeRelays", "step": "inboxRelays", "reads": ["wss://a.example"], "writes": []
    }))
    .expect("proposeRelays");
    assert_eq!(command.running(), SetupRunning::ProposeRelays);
    let command: SetupCommand =
        serde_json::from_value(json!({ "type": "useDefaults", "step": "relays" }))
            .expect("useDefaults");
    assert_eq!(command.running().name(), "useDefaults");

    let (setup, _) = followed(ready(2));
    let view = serde_json::to_value(setup.view()).expect("a view");
    assert_eq!(view["running"], json!(null));
    assert_eq!(view["canFinish"], json!(true));
    assert_eq!(view["waitsForPerson"], json!(false));
    let setup = AccountSetup::new(to_review(1));
    setup.connected(to_review(1), false);
    let view = serde_json::to_value(setup.view()).expect("a view");
    assert_eq!(view["running"], json!("advance"));
}

#[test]
fn an_account_has_one_setup_whatever_its_id_is_written_in() {
    let setups = AccountSetups::default();
    let first = setups.of(&to_review(1));
    let mut upper = to_review(2);
    upper.account_id_hex = upper.account_id_hex.to_ascii_uppercase();
    assert!(Arc::ptr_eq(&first, &setups.of(&upper)));
    assert!(setups.find(&"AB".repeat(32)).is_some());
    assert!(setups.find(&"cd".repeat(32)).is_none());
}

/// MDK's updates, as a test sends them.
struct Native(mpsc::UnboundedReceiver<OnboardingSnapshot>);

impl SubscriptionSource for Native {
    type Item = OnboardingSnapshot;
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<OnboardingSnapshot> {
        self.0
            .recv()
            .await
            .map_or(Received::Ended(None), Received::Item)
    }
}

async fn next(source: &mut SetupSource<Native>) -> SetupView {
    match source.recv().await {
        Received::Item(view) => view,
        Received::Failed(_) => panic!("failed"),
        Received::Ended(_) => panic!("ended"),
    }
}

#[tokio::test]
async fn the_source_takes_mdks_updates_in_and_gives_each_change_out_and_leaves_when_dropped() {
    let setup = Arc::new(AccountSetup::new(to_review(1)));
    let (session, _) = setup.connected(to_review(1), false);
    let (opened, changes) = setup.follow();
    assert_eq!(opened.running, Some(SetupRunning::Advance));
    let (updates, native) = mpsc::unbounded_channel();
    let mut source = SetupSource {
        native: Native(native),
        setup: Arc::clone(&setup),
        changes,
        session,
    };

    updates.send(checking(2)).expect("sent");
    let view = next(&mut source).await;
    assert_eq!(view.snapshot.revision, U64Text(2));
    assert!(view.version.0 > opened.version.0);

    setup.finished(session, None);
    assert_eq!(next(&mut source).await.running, None);

    drop(updates);
    assert!(matches!(source.recv().await, Received::Ended(None)));
    drop(source);
    let view = setup.view();
    assert!(!view.connected, "the screen left");
}
