// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from whitenoise-mac/whitenoise-macTests/OnboardingCoordinatorTests.swift,
// whitenoise-ios/whitenoise-iosTests/AccountSetupTests.swift, and the tests of MDK v0.19.0's
// crates/marmot-uniffi/src/commands/onboarding.rs and conversions/onboarding.rs
//! The account setup over a real runtime. Its one relay is in this process or a closed port of this machine, so nothing
//! public is contacted.

use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use marmot_account::{AccountHome, AccountSetupKind, AccountSetupPhase};
use nostr::prelude::{Keys, ToBech32};
use nostr_sdk::local_relay::MockRelay;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::*;
use crate::{
    accounts::{AccountNext, Notice, tests::TURN},
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    subscriptions::{
        OpenedSubscription, Opening, ScopeId, SubscriptionMessage, SubscriptionRegistry,
        testing::{Messages, front, next},
    },
};

const NOBODY: &str = "ws://127.0.0.1:9";

struct Fixture {
    _turn: tokio::sync::MutexGuard<'static, ()>,
    app_data: TempDir,
    secrets: MemorySecretStore,
    runtime: AppRuntime,
    registry: SubscriptionRegistry,
    session: SessionState,
    accounts: Accounts,
    notices: Arc<Mutex<Vec<String>>>,
    keys: Keys,
}

impl Fixture {
    async fn new(relay: &str) -> Self {
        let turn = TURN.lock().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let runtime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(vec![relay.to_owned()], secrets.clone()),
        ));
        runtime.start().await.expect("start");
        let registry = SubscriptionRegistry::new(runtime.subscribe());
        let notices: Arc<Mutex<Vec<String>>> = Arc::default();
        let notified = notices.clone();
        Self {
            _turn: turn,
            app_data,
            secrets,
            session: SessionState::new(registry.clone()),
            registry,
            runtime,
            accounts: Accounts::new(Arc::new(move |notice| {
                notified.lock().expect("notices").push(match notice {
                    Notice::Accounts(list) => {
                        let running = list.accounts.iter().filter(|a| a.running).count();
                        format!("{} accounts, {running} running", list.accounts.len())
                    }
                    Notice::Scope(Some(_)) => "active".to_owned(),
                    Notice::Scope(None) => "none active".to_owned(),
                    Notice::Removed(_) => "removed".to_owned(),
                });
            })),
            notices,
            keys: Keys::generate(),
        }
    }

    fn id(&self) -> String {
        self.keys.public_key().to_hex()
    }

    /// The labels of the accounts told as new here since the last call.
    fn hear_added(&self) -> impl Fn() -> Vec<String> + use<> {
        let added: Arc<Mutex<Vec<String>>> = Arc::default();
        let told = added.clone();
        self.accounts.on_added(Arc::new(move |label| {
            told.lock().expect("added").push(label);
        }));
        move || std::mem::take(&mut *added.lock().expect("added"))
    }

    fn nsec(&self) -> Zeroizing<String> {
        Zeroizing::new(self.keys.secret_key().to_bech32().expect("nsec"))
    }

    async fn begin(&self) -> Result<BegunOnboarding, OpenError> {
        begin(&self.runtime, &self.session, &self.accounts, self.nsec()).await
    }

    async fn begun(&self) -> OnboardingSnapshot {
        let begun = self.begin().await.expect("begin");
        begun.snapshot.expect("a setup")
    }

    async fn onboarding(&self) -> Onboarding {
        Onboarding::of(&self.runtime, &self.id())
            .await
            .expect("the account")
    }

    async fn cancel(&self) -> Result<CancelledOnboarding, OpenError> {
        cancel(&self.runtime, &self.session, &self.accounts, &self.id()).await
    }

    async fn recover(&self, acknowledged: bool) -> Result<RecoveredOnboarding, OpenError> {
        recover(
            &self.runtime,
            &self.session,
            &self.accounts,
            &self.id(),
            acknowledged,
        )
        .await
    }

    /// `Ok` is no setup.
    async fn state(&self) -> Option<AccountOnboardingState> {
        let mut listed = list(&self.runtime).await.expect("list");
        assert!(listed.len() <= 1);
        listed.pop().map(|account| {
            assert_eq!(account.account_id_hex, self.id());
            account.state
        })
    }

    async fn open(
        &self,
    ) -> (
        OpenedSubscription<OnboardingSnapshot>,
        Messages<OnboardingSnapshot>,
    ) {
        let scope = self.session.active_scope().expect("an active account");
        self.open_in(scope.id()).await
    }

    async fn open_in(
        &self,
        scope: ScopeId,
    ) -> (
        OpenedSubscription<OnboardingSnapshot>,
        Messages<OnboardingSnapshot>,
    ) {
        let ticket = self.registry.ticket(scope).expect("ticket");
        let source = self
            .onboarding()
            .await
            .subscribe()
            .await
            .expect("subscribe");
        let (sink, messages) = front();
        let opened = self
            .registry
            .open(
                ticket,
                Opening {
                    snapshot: source.snapshot.clone(),
                    source,
                    commands: (),
                    convert: OnboardingSnapshot::from,
                    sink,
                },
            )
            .expect("open");
        (opened, messages)
    }

    /// Changes what MDK saved, as MDK's own tests do.
    fn patch(&self, patch: impl FnOnce(&mut Value)) {
        let path: PathBuf = self
            .app_data
            .path()
            .join("Marmot/accounts")
            .join(self.id())
            .join("onboarding.json");
        let mut saved: Value =
            serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("JSON");
        patch(&mut saved);
        std::fs::write(&path, saved.to_string()).expect("write");
    }

    fn set_status(&self, step: OnboardingStep, status: &str) {
        self.patch(|saved| saved["snapshot"]["steps"][step as usize]["status"] = json!(status));
    }

    fn take_notices(&self) -> Vec<String> {
        std::mem::take(&mut *self.notices.lock().expect("notices"))
    }

    async fn close(self) {
        self.runtime.shut_down().await;
    }
}

fn status(snapshot: &Snapshot, step: Step) -> Status {
    let state = snapshot.steps.iter().find(|state| state.step == step);
    state.expect("the step").status
}

fn refused<T>(result: Result<T, CommandError>) -> bool {
    matches!(result, Err(CommandError::OnboardingActionUnavailable))
}

fn open_refused<T>(result: Result<T, OpenError>) -> bool {
    matches!(
        result,
        Err(OpenError::Command(
            CommandError::OnboardingActionUnavailable
        ))
    )
}

const STEPS: [&str; 6] = [
    "Profile",
    "Follows",
    "Relays",
    "InboxRelays",
    "SingleDevice",
    "KeyPackage",
];

/// A snapshot in which the steps before `step` passed, `step` has this status and these actions, and the rest wait.
fn snapshot(step: &str, status: &str, actions: &[&str], proposal: Value) -> Snapshot {
    let current = STEPS.iter().position(|name| *name == step).expect("a step");
    let steps: Vec<Value> = STEPS
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let (status, actions) = match index.cmp(&current) {
                std::cmp::Ordering::Less => ("Passed", &[][..]),
                std::cmp::Ordering::Equal => (status, actions),
                std::cmp::Ordering::Greater => ("Pending", &[][..]),
            };
            json!({
                "step": name, "status": status, "findings": [], "actions": actions, "checked_at": null
            })
        })
        .collect();
    serde_json::from_value(json!({
        "account_id_hex": "PRIVATE",
        "recovery_epoch": null,
        "revision": 7,
        "ready": false,
        "steps": steps,
        "proposal": proposal,
    }))
    .expect("a snapshot")
}

fn proposal(step: &str, revision: u64, inconclusive: bool) -> Value {
    json!({
        "step": step, "revision": revision, "previous_event_id": null, "read_relays": ["wss://private.example"],
        "write_relays": [], "profile": null, "follows": null, "inconclusive": inconclusive
    })
}

#[test]
fn what_needs_no_decision_is_done_without_a_screen() {
    use AutomaticAction::*;
    let action = |snapshot: &Snapshot| automatic_action(snapshot, false);
    let none = Value::Null;
    let pending = snapshot("Relays", "Pending", &[], none.clone());
    assert_eq!(action(&pending), Some(Run));
    let follows = snapshot(
        "Follows",
        "NeedsInput",
        &["Retry", "ContinueWithout"],
        none.clone(),
    );
    assert_eq!(action(&follows), Some(SkipFollows));
    let failed = snapshot(
        "Follows",
        "RetryableFailure",
        &["ContinueWithout"],
        none.clone(),
    );
    assert_eq!(action(&failed), Some(SkipFollows));
    let stuck = snapshot("Follows", "NeedsInput", &["Retry"], none.clone());
    assert_eq!(action(&stuck), None);
    for step in ["Profile", "Relays", "InboxRelays", "KeyPackage"] {
        let asks = snapshot(step, "NeedsInput", &["ContinueWithout"], none.clone());
        assert_eq!(action(&asks), None, "{step}");
    }
    let proposed = |step: &str, actions: &[&str]| {
        snapshot(step, "NeedsInput", actions, proposal(step, 7, false))
    };
    assert_eq!(
        action(&proposed("Follows", &["ApproveRepair", "CancelRepair"])),
        Some(CancelFollowsRepair)
    );
    assert_eq!(action(&proposed("Follows", &["Retry"])), None);
    assert_eq!(
        action(&proposed("Relays", &["ApproveRepair", "CancelRepair"])),
        None
    );
}

#[test]
fn the_device_notice_is_acknowledged_without_a_screen_only_when_asked_for() {
    let notice = snapshot(
        "SingleDevice",
        "NeedsInput",
        &["ContinueAnyway"],
        Value::Null,
    );
    assert_eq!(automatic_action(&notice, false), None);
    assert_eq!(
        automatic_action(&notice, true),
        Some(AutomaticAction::AcknowledgeSingleDevice)
    );
    let failed = snapshot("SingleDevice", "RetryableFailure", &["Retry"], Value::Null);
    assert_eq!(automatic_action(&failed, true), None);
}

#[test]
fn nothing_is_done_for_a_setup_that_is_ready_or_being_cancelled() {
    let mut pending = snapshot("Profile", "Pending", &[], Value::Null);
    pending.cancellation_pending = true;
    assert_eq!(automatic_action(&pending, true), None);
    assert!(!is_durably_ready(&pending));
    pending.cancellation_pending = false;
    pending.ready = true;
    assert_eq!(automatic_action(&pending, true), None);
    assert!(is_durably_ready(&pending));
}

#[test]
fn only_the_proposal_just_made_is_published() {
    let actions = ["ApproveRepair", "CancelRepair"];
    let made = |step, revision| {
        snapshot(
            step,
            "NeedsInput",
            &actions,
            proposal(step, revision, false),
        )
    };
    assert!(offers_approval(&made("Relays", 7), Step::Relays));
    assert!(!offers_approval(&made("Relays", 6), Step::Relays));
    assert!(!offers_approval(&made("InboxRelays", 7), Step::Relays));
    let manual = snapshot(
        "Relays",
        "NeedsInput",
        &["EditRelays"],
        proposal("Relays", 7, false),
    );
    assert!(!offers_approval(&manual, Step::Relays));
    let without = snapshot("Relays", "NeedsInput", &actions, Value::Null);
    assert!(!offers_approval(&without, Step::Relays));
}

#[test]
fn a_revision_is_ordered_within_its_recovery_epoch() {
    let mut item = snapshot("Profile", "Pending", &[], Value::Null);
    let revision = |item: &Snapshot| OnboardingSubscription::revision(item).expect("a revision");
    assert_eq!(
        (
            revision(&item).generation.as_str(),
            revision(&item).sequence
        ),
        ("", 7)
    );
    item.recovery_epoch = Some("epoch".to_owned());
    assert_eq!(revision(&item).generation, "epoch");
}

#[test]
fn snapshots_are_in_camel_case_and_not_in_debug_output() {
    let mut native = snapshot(
        "Relays",
        "NeedsInput",
        &["ApproveRepair", "RemoveUnusableRelays"],
        proposal("Relays", u64::MAX, true),
    );
    native.revision = u64::MAX;
    native.steps[2].findings = serde_json::from_value(json!([{
        "issue": "NoUsableRoute", "endpoint": "wss://private.example", "context": "DeclaredRoute",
        "purpose": "DirectoryQuery", "outcome": "Failure", "declared_capability": "ReadAndWrite",
        "actions": ["EditRelays"], "observed_revision": 6
    }]))
    .expect("findings");
    native.single_device_notice = serde_json::from_value(json!({
        "discovery": "OtherInstallationPossible", "discovery_complete": false, "acknowledged_at": 5,
        "other_packages": [{
            "slot_id": "s", "key_package_ref_hex": null, "event_id_hex": "e", "published_at": 3, "expires_at": 4,
            "usable": true, "client": "PRIVATE"
        }]
    }))
    .expect("a notice");
    native.proposal.as_mut().expect("proposal").relay_repair = serde_json::from_value(json!({
        "mode": "RemovalAndAdditive", "original_event_id": "o", "original_content": "", "proposed_content": "",
        "before_tags": [{ "fields": ["r", "wss://a"], "endpoint": "wss://a", "role": "Unmarked" }],
        "after_tags": [],
        "changes": [{
            "disposition": "Removed", "before_index": 0, "after_index": null, "fields": ["r", "wss://a"],
            "endpoint": "wss://a", "role": "Unmarked", "restores": "None", "removal_reason": "PaymentRequired"
        }]
    }))
    .expect("a repair");
    let ours = OnboardingSnapshot::from(native);
    let shown = format!(
        "{ours:?} {:?} {:?} {:?}",
        ours.steps[2].findings, ours.proposal, ours.single_device_notice
    );
    assert!(
        !shown.contains("PRIVATE") && !shown.contains("private"),
        "{shown}"
    );

    let wire = serde_json::to_value(&ours).expect("serialise");
    assert_eq!(wire["revision"], "18446744073709551615");
    assert_eq!(wire["steps"][3]["step"], "inboxRelays");
    assert_eq!(
        wire["steps"][2],
        json!({
            "step": "relays", "status": "needsInput", "checkedAt": null,
            "actions": ["approveRepair", "removeUnusableRelays"],
            "findings": [{
                "issue": "noUsableRoute", "endpoint": "wss://private.example", "context": "declaredRoute",
                "purpose": "directoryQuery", "outcome": "failure", "declaredCapability": "readAndWrite",
                "actions": ["editRelays"], "observedRevision": "6"
            }]
        })
    );
    assert_eq!(wire["proposal"]["inconclusive"], true);
    assert_eq!(
        wire["proposal"]["relayRepair"]["changes"][0],
        json!({
            "disposition": "removed", "beforeIndex": 0, "afterIndex": null, "fields": ["r", "wss://a"],
            "endpoint": "wss://a", "role": "unmarked", "restores": "none", "removalReason": "paymentRequired"
        })
    );
    assert_eq!(
        wire["singleDeviceNotice"],
        json!({
            "discovery": "otherInstallationPossible", "discoveryComplete": false, "acknowledgedAt": 5,
            "otherPackages": [{
                "slotId": "s", "keyPackageRefHex": null, "eventIdHex": "e", "publishedAt": 3, "expiresAt": 4,
                "usable": true, "client": "PRIVATE"
            }]
        })
    );
}

#[test]
fn every_variant_keeps_its_meaning_in_both_directions() {
    for step in STEPS {
        let native: Step = serde_json::from_value(json!(step)).expect("a step");
        let ours = OnboardingStep::from(native);
        assert_eq!(Step::from(ours), native);
        assert_eq!(format!("{ours:?}"), step);
    }
    for (index, step) in STEPS.iter().enumerate() {
        let native: Step = serde_json::from_value(json!(step)).expect("a step");
        assert_eq!(OnboardingStep::from(native) as usize, index);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_is_looked_for_on_the_apps_relays_and_offered_the_deployments() {
    let fixture = Fixture::new(NOBODY).await;
    let lease = fixture.runtime.lease().expect("lease");
    let mut open = OpenRuntime::clone(&lease);
    let custom = options(&open);
    let nobody = vec![NOBODY.to_owned()];
    assert_eq!(
        (
            &custom.default_relays,
            &custom.discovery_relays,
            &custom.inbox_relays
        ),
        (&nobody, &nobody, &nobody)
    );
    open.relays = deployment::runtime_relays();
    let ours = options(&open);
    assert_eq!(ours.default_relays, deployment::ACCOUNT_RELAYS);
    assert_eq!(ours.discovery_relays, deployment::INBOX_RELAYS);
    assert_eq!(ours.inbox_relays, deployment::INBOX_RELAYS);
    drop((open, lease));
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_key_is_signed_in_before_anything_is_checked() {
    let fixture = Fixture::new(NOBODY).await;
    let begun = fixture.begin().await.expect("begin");
    let snapshot = begun.snapshot.expect("a setup");
    assert_eq!(snapshot.account_id_hex, fixture.id());
    assert!(!snapshot.ready && !snapshot.cancellation_pending);
    assert!(
        snapshot
            .steps
            .iter()
            .all(|state| state.status == OnboardingStatus::Pending)
    );
    assert!(!begun.account.signed_out);
    assert_eq!(begun.scope.expect("active").account_id_hex, fixture.id());
    assert_eq!(fixture.take_notices().last().expect("told"), "active");
    let state = fixture.state().await;
    assert!(matches!(
        state,
        Some(AccountOnboardingState::Unfinished { .. })
    ));

    // The same key again goes on where it was.
    fixture.set_status(OnboardingStep::Profile, "NeedsInput");
    let again = fixture.begun().await;
    assert_eq!(again.revision, snapshot.revision);
    assert_eq!(again.steps[0].status, OnboardingStatus::NeedsInput);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn only_a_private_key_is_taken() {
    let fixture = Fixture::new(NOBODY).await;
    let npub = fixture.keys.public_key().to_bech32().expect("npub");
    let begun = begin(
        &fixture.runtime,
        &fixture.session,
        &fixture.accounts,
        Zeroizing::new(npub),
    )
    .await;
    assert!(matches!(
        begun,
        Err(OpenError::Command(CommandError::InvalidIdentity { .. }))
    ));
    assert!(fixture.take_notices().is_empty());
    assert_eq!(fixture.state().await, None);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_setup_is_followed_to_its_end_over_a_relay() {
    let relay = MockRelay::run().await.expect("start the relay");
    let fixture = Fixture::new(relay.url().await.as_str()).await;
    let added = fixture.hear_added();
    fixture.begun().await;
    let label = fixture.onboarding().await.label().to_owned();
    assert!(
        added().is_empty(),
        "the account is new once its setup is done"
    );
    let (opened, mut messages) = fixture.open().await;
    let onboarding = fixture.onboarding().await;
    let setup = onboarding.advance(true).await.expect("advance");
    // Nothing was published for this key, and a profile is for the user to add or skip.
    assert_eq!(status(&setup, Step::Profile), Status::NeedsInput);
    assert!(offers(&setup, Step::Profile, Action::EditProfile));

    let SubscriptionMessage::Update { data, sub_id } = next(&mut messages).await else {
        panic!("an update");
    };
    assert!(data.revision.0 > opened.snapshot.revision.0);
    fixture.registry.acknowledge(sub_id.into());

    let saved = onboarding
        .save_profile(accounts::UserProfile {
            display_name: Some("Ada".to_owned()),
            ..Default::default()
        })
        .await
        .expect("save the profile");
    assert_eq!(status(&saved, Step::Profile), Status::Passed);
    assert!(saved.proposal.is_none());

    let setup = onboarding.advance(true).await.expect("advance");
    assert_eq!(status(&setup, Step::Follows), Status::Skipped);
    assert_eq!(status(&setup, Step::Relays), Status::NeedsInput);
    for step in [Step::Relays, Step::InboxRelays] {
        let repaired = onboarding.use_recommended_relays(step).await;
        let repaired = repaired.expect("use the recommended relays");
        assert_eq!(status(&repaired, step), Status::Passed);
    }
    assert!(
        !onboarding
            .snapshot()
            .await
            .expect("read")
            .expect("a setup")
            .ready
    );
    fixture.take_notices();

    let done = onboarding.advance(true).await;
    let done = onboarding
        .answer(&fixture.accounts, done)
        .await
        .expect("advance");
    assert!(
        done.ready,
        "the notice was acknowledged and the key package published"
    );
    assert!(
        done.single_device_notice
            .expect("a notice")
            .acknowledged_at
            .is_some()
    );
    assert_eq!(fixture.take_notices(), ["1 accounts, 1 running"]);
    assert_eq!(added(), [label]);
    assert_eq!(fixture.state().await, None);

    // Only the latest is left to send, and it is the finished setup.
    let latest = tokio::time::timeout(Duration::from_secs(60), async {
        loop {
            match messages.recv().await.expect("a message") {
                SubscriptionMessage::Update { data, .. } if data.ready => break data,
                SubscriptionMessage::Update { sub_id, .. } => {
                    fixture.registry.acknowledge(sub_id.into());
                }
                _ => panic!("an update"),
            }
        }
    });
    assert_eq!(latest.await.expect("in time").revision, done.revision);
    drop(onboarding);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_proposal_is_approved_at_the_revision_it_was_seen_at() {
    let relay = MockRelay::run().await.expect("start the relay");
    let fixture = Fixture::new(relay.url().await.as_str()).await;
    fixture.begun().await;
    fixture.set_status(OnboardingStep::Relays, "NeedsInput");
    let onboarding = fixture.onboarding().await;
    let url = relay.url().await.to_string();
    let proposed = onboarding
        .propose_relays(Step::Relays, Some((vec![url.clone()], vec![url])))
        .await
        .expect("propose");
    let stale = onboarding.approve_repair(proposed.revision - 1, None, false);
    assert!(refused(stale.await));
    let other_epoch = onboarding.approve_repair(proposed.revision, Some("epoch"), false);
    assert!(refused(other_epoch.await));
    let withdrawn = onboarding.cancel_repair().await.expect("cancel");
    assert!(withdrawn.proposal.is_none());
    assert!(refused(onboarding.cancel_repair().await), "there is none");
    let gone = onboarding.approve_repair(proposed.revision, None, false);
    assert!(refused(gone.await));
    drop(onboarding);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_proposal_from_an_inconclusive_check_needs_the_users_word() {
    let fixture = Fixture::new(NOBODY).await;
    fixture.begun().await;
    fixture.set_status(OnboardingStep::Relays, "NeedsInput");
    fixture.patch(|saved| {
        saved["snapshot"]["steps"][2]["findings"] = json!([{
            "issue": "DiscoveryIncomplete", "endpoint": null, "context": "RecordDiscovery",
            "purpose": "RecordLookup", "outcome": "Unknown"
        }]);
    });
    let onboarding = fixture.onboarding().await;
    let kept = onboarding.use_recommended_relays(Step::Relays).await;
    let kept = kept.expect("propose");
    assert!(is_inconclusive(&kept) && offers_approval(&kept, Step::Relays));
    assert!(refused(
        onboarding.approve_repair(kept.revision, None, false).await
    ));
    let asked = onboarding.snapshot().await.expect("read").expect("a setup");
    assert_eq!(asked.revision, kept.revision, "nothing was tried");
    // The user's word lets it be tried. No relay answers here, so MDK does not publish.
    let tried = onboarding.approve_repair(kept.revision, None, true).await;
    let tried = tried.expect("approve");
    assert_eq!(status(&tried, Step::Relays), Status::RetryableFailure);
    drop(onboarding);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn what_the_setup_does_not_offer_is_refused() {
    let fixture = Fixture::new(NOBODY).await;
    fixture.begun().await;
    let onboarding = fixture.onboarding().await;
    assert!(refused(onboarding.retry(Step::Profile).await));
    assert!(refused(onboarding.continue_without(Step::Relays).await));
    assert!(refused(
        onboarding.use_recommended_relays(Step::Relays).await
    ));
    assert!(refused(
        onboarding.propose_relay_repair(Step::Profile).await
    ));
    assert!(refused(
        onboarding.propose_follows(vec!["nobody".to_owned()]).await
    ));
    assert!(refused(onboarding.save_profile(Default::default()).await));
    assert!(refused(onboarding.set_discovery_relays(Vec::new()).await));
    let acknowledged = onboarding.acknowledge_single_device(1, None).await;
    assert!(refused(acknowledged));
    drop(onboarding);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancelling_leaves_the_account_signed_out_and_a_key_begins_again() {
    let fixture = Fixture::new(NOBODY).await;
    let before = fixture.begun().await;
    let (_, mut messages) = fixture.open().await;
    let scope = fixture.session.active_scope().expect("active").id();
    fixture.take_notices();

    let cancelled = fixture.cancel().await.expect("cancel");
    assert_eq!(cancelled.next, AccountNext::Onboarding);
    assert_eq!(
        fixture.take_notices(),
        ["1 accounts, 0 running", "none active"]
    );
    assert!(fixture.session.scope(scope).is_err());
    assert_eq!(fixture.registry.count(), 0);
    assert!(messages.recv().await.is_none(), "silent");
    assert_eq!(fixture.state().await, None);
    assert_eq!(
        fixture.onboarding().await.snapshot().await.expect("read"),
        None
    );
    assert!(refused(
        fixture.onboarding().await.subscribe().await.map(|_| ())
    ));

    // A second cancel finds nothing.
    let again = fixture.cancel().await.expect("cancel again");
    assert_eq!(again.next, AccountNext::Onboarding);

    let after = fixture.begun().await;
    assert!(after.revision.0 > before.revision.0);
    assert!(fixture.session.active_scope().is_some());
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancellation_that_was_interrupted_is_shown_and_not_run() {
    let fixture = Fixture::new(NOBODY).await;
    fixture.begun().await;
    fixture.patch(|saved| saved["snapshot"]["cancellation_pending"] = json!(true));
    let onboarding = fixture.onboarding().await;
    let saved = onboarding.advance(true).await.expect("advance");
    assert!(saved.cancellation_pending);
    assert!(refused(onboarding.run().await));
    drop(onboarding);
    assert!(matches!(
        fixture.state().await,
        Some(AccountOnboardingState::Unfinished { snapshot }) if snapshot.cancellation_pending
    ));
    fixture.cancel().await.expect("cancel");
    assert_eq!(fixture.state().await, None);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_exit_comes_back_to_the_account() {
    let fixture = Fixture::new(NOBODY).await;
    fixture.begun().await;
    let before = fixture.session.active_scope().expect("active").id();
    let onboarding = fixture.onboarding().await;
    let failed = fixture
        .accounts
        .exit(
            &onboarding.lease,
            &fixture.session,
            &onboarding.account,
            async { Err::<(), _>(CommandError::AccountWorkerResponseTimedOut) },
        )
        .await;
    assert_eq!(
        failed.err(),
        Some(CommandError::AccountWorkerResponseTimedOut.into())
    );
    let after = fixture.session.active_scope().expect("active again");
    assert_ne!(after.id(), before);
    assert_eq!(after.account().account_id_hex, fixture.id());
    drop(onboarding);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_setup_that_cannot_be_read_is_reset_and_its_approvals_need_the_new_epoch() {
    let relay = MockRelay::run().await.expect("start the relay");
    let fixture = Fixture::new(relay.url().await.as_str()).await;
    fixture.begun().await;
    assert!(open_refused(fixture.recover(true).await), "it is healthy");
    fixture.patch(|saved| saved["version"] = json!(999));
    assert_eq!(
        fixture.state().await,
        Some(AccountOnboardingState::RecoveryRequired)
    );
    let onboarding = fixture.onboarding().await;
    assert!(onboarding.recovery_required().await.expect("read"));
    assert!(refused(onboarding.snapshot().await));
    drop(onboarding);
    let begun = fixture.begin().await;
    assert!(open_refused(begun), "not taken for an old account");

    let scope = fixture.session.active_scope().expect("active").id();
    assert!(open_refused(fixture.recover(false).await));
    assert!(
        fixture.session.scope(scope).is_ok(),
        "refused before anything was left"
    );
    let recovered = fixture.recover(true).await.expect("recover");
    assert_eq!(recovered.next, AccountNext::Onboarding);
    assert_eq!(fixture.state().await, None);

    let fresh = fixture.begun().await;
    let epoch = recovered.recovery_epoch;
    assert_eq!(fresh.recovery_epoch.as_ref(), Some(&epoch));
    fixture.set_status(OnboardingStep::Relays, "NeedsInput");
    let onboarding = fixture.onboarding().await;
    let proposed = onboarding.propose_relays(Step::Relays, None).await;
    let revision = proposed.expect("propose").revision;
    let without = onboarding.approve_repair(revision, None, false).await;
    assert!(refused(without));
    let stale = onboarding
        .approve_repair(revision, Some("stale"), false)
        .await;
    assert!(refused(stale));
    let approved = onboarding
        .approve_repair(revision, Some(&epoch), false)
        .await
        .expect("approve");
    assert_eq!(approved.recovery_epoch, Some(epoch.clone()));
    assert_ne!(status(&approved, Step::Relays), Status::NeedsInput);

    // The notice, in the new epoch too.
    let reached = fixture_at_the_notice(&fixture, &onboarding).await;
    let without = onboarding.acknowledge_single_device(reached, None).await;
    assert!(refused(without));
    let acknowledged = onboarding
        .acknowledge_single_device(reached, Some(&epoch))
        .await
        .expect("acknowledge");
    assert_eq!(status(&acknowledged, Step::SingleDevice), Status::Passed);
    drop(onboarding);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_profile_whose_setup_cannot_be_read_is_removed_without_a_word_to_the_network() {
    let fixture = Fixture::new(NOBODY).await;
    fixture.begun().await;
    fixture.patch(|saved| saved["version"] = json!(999));
    fixture.recover(true).await.expect("recover");
    let id = fixture.id();
    let removed = fixture
        .accounts
        .remove(&fixture.runtime, &fixture.session, &id)
        .await
        .expect("remove");
    assert!(removed.removed);
    assert_eq!(removed.outcome, None, "no chat was left, no key withdrawn");
    let gone = Onboarding::of(&fixture.runtime, &id).await;
    assert!(matches!(
        gone.map(|_| ()),
        Err(OpenError::Command(CommandError::UnknownAccount { .. }))
    ));
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_suggested_and_an_edited_list_tell_of_every_entry() {
    let relay = MockRelay::run().await.expect("start the relay");
    let fixture = Fixture::new(relay.url().await.as_str()).await;
    fixture.begun().await;
    fixture.set_status(OnboardingStep::Relays, "NeedsInput");
    let onboarding = fixture.onboarding().await;
    let suggested = onboarding.propose_relay_repair(Step::Relays).await;
    let suggested = OnboardingSnapshot::from(suggested.expect("suggest"));
    let repair = suggested.proposal.expect("a proposal").relay_repair;
    let repair = repair.expect("the changes");
    assert_eq!(repair.mode, OnboardingRelayRepairMode::Additive);
    assert_eq!(repair.after_tags.len(), repair.changes.len());
    onboarding.cancel_repair().await.expect("withdraw");

    let url = relay.url().await.to_string();
    let edited = onboarding
        .propose_relays(Step::Relays, Some((vec![url.clone()], vec![url])))
        .await;
    let edited = OnboardingSnapshot::from(edited.expect("edit"));
    let repair = edited.proposal.expect("a proposal").relay_repair;
    let [change] = &repair.expect("the changes").changes[..] else {
        panic!("one entry");
    };
    assert_eq!(change.disposition, OnboardingRelayTagDisposition::Added);
    assert_eq!(change.role, OnboardingRelayTagRole::Unmarked);
    drop(onboarding);
    fixture.close().await;
}

/// Goes on to the notice about this device. Gives the revision it is shown at.
async fn fixture_at_the_notice(fixture: &Fixture, onboarding: &Onboarding) -> u64 {
    let mut setup = onboarding.advance(false).await.expect("advance");
    for _ in 0..8 {
        let state = setup
            .steps
            .iter()
            .find(|state| !matches!(state.status, Status::Passed | Status::Skipped))
            .expect("not ready");
        setup = match state.step {
            Step::SingleDevice => return setup.revision,
            Step::Profile | Step::Follows => onboarding.continue_without(state.step).await,
            step => onboarding.use_recommended_relays(step).await,
        }
        .expect("go on");
    }
    panic!("the setup of {} does not get there", fixture.id());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_setup_begun_the_old_way_is_finished_the_old_way() {
    let relay = MockRelay::run().await.expect("start the relay");
    let fixture = Fixture::new(relay.url().await.as_str()).await;
    let home = AccountHome::open_with_secret_store(
        fixture.app_data.path().join("Marmot"),
        Arc::new(fixture.secrets.clone()),
    );
    let imported = home
        .import_nostr_account_for_onboarding(&fixture.nsec())
        .expect("import");
    home.begin_account_setup_with(
        imported.account(),
        false,
        AccountSetupKind::ImportedIdentity,
        AccountSetupPhase::LocalStateCreated,
    )
    .expect("begin the old setup");
    let added = fixture.hear_added();
    let begun = fixture.begin().await.expect("begin");
    assert_eq!(
        added(),
        std::slice::from_ref(&begun.account.label),
        "done at once"
    );
    assert_eq!(begun.snapshot, None);
    assert_eq!(begun.account.account_id_hex, fixture.id());
    assert!(!begun.account.signed_out);
    assert_eq!(fixture.state().await, None);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_that_needs_no_setup_stays_as_it_is() {
    let relay = MockRelay::run().await.expect("start the relay");
    let fixture = Fixture::new(relay.url().await.as_str()).await;
    let signed_in = fixture
        .accounts
        .login(&fixture.runtime, &fixture.session, fixture.nsec())
        .await
        .expect("sign in");
    assert!(!signed_in.account.signed_out);
    assert_eq!(fixture.state().await, None);
    let again = fixture.begin().await;
    assert!(matches!(
        again,
        Err(OpenError::Command(CommandError::DuplicateIdentity { .. }))
    ));

    // Nothing to cancel, so it stays signed in and active.
    let scope = fixture.session.active_scope().expect("active").id();
    let cancelled = fixture.cancel().await.expect("cancel");
    assert_eq!(cancelled.next, AccountNext::Stay);
    assert!(fixture.session.scope(scope).is_ok());
    assert!(refused(fixture.onboarding().await.advance(true).await));
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_setup_survives_a_restart_of_the_runtime() {
    let fixture = Fixture::new(NOBODY).await;
    let before = fixture.begun().await;
    let (_, mut messages) = fixture.open().await;
    fixture.runtime.suspend().await;
    assert!(matches!(
        next(&mut messages).await,
        SubscriptionMessage::Ended { .. }
    ));
    fixture.runtime.resume().await.expect("resume");
    let (again, _messages) = fixture.open().await;
    assert_eq!(again.snapshot.revision, before.revision);
    fixture.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unknown_account_has_no_setup() {
    let fixture = Fixture::new(NOBODY).await;
    let unknown = Onboarding::of(&fixture.runtime, "nobody").await;
    assert!(matches!(
        unknown.map(|_| ()),
        Err(OpenError::Command(CommandError::UnknownAccount { .. }))
    ));
    let cancelled = fixture.cancel().await;
    assert!(matches!(
        cancelled,
        Err(OpenError::Command(CommandError::UnknownAccount { .. }))
    ));
    fixture.close().await;
}

#[test]
fn only_errors_that_say_nothing_about_an_account_fail_the_list() {
    assert!(is_transient(&CommandError::RuntimeBusy));
    assert!(is_transient(&CommandError::StorageBusy {
        details: String::new()
    }));
    assert!(!is_transient(&UNAVAILABLE));
}
