// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-iosTests/AttachmentPolicyBridgeTests.swift, and after the rules
// AttachmentPolicyBridgeWiringTests.swift names
//! The order and the rules of grants, over a runtime that records what is asked of it.

use std::{collections::BTreeMap, time::Duration};

use tokio::sync::Notify;

use super::*;

const ALICE: &str = "aa";
const BOB: &str = "bb";

fn account(id: &str, label: &str) -> PolicyAccount {
    PolicyAccount {
        account_id_hex: id.to_owned(),
        label: label.to_owned(),
        signed_out: false,
    }
}

/// Not the defaults, so that keeping them is not mistaken for resetting them.
fn stored() -> AttachmentDownloadPolicy {
    AttachmentDownloadPolicy {
        automatic: false,
        retained_bytes: 3_000,
        disk_reserve: 700,
        transfer_limit: 90,
    }
}

fn edited() -> AttachmentDownloadPolicy {
    AttachmentDownloadPolicy {
        automatic: false,
        retained_bytes: 1_024,
        disk_reserve: 128,
        transfer_limit: 32,
    }
}

fn io() -> OpenError {
    CommandError::Io {
        details: String::new(),
    }
    .into()
}

#[derive(Default)]
struct Recorded {
    calls: Vec<String>,
    accounts: Vec<PolicyAccount>,
    policies: BTreeMap<String, AttachmentDownloadPolicy>,
    ready: BTreeMap<String, Result<Option<bool>, ()>>,
    /// Accounts MDK signs out between the list and the revocation.
    signed_out: Vec<String>,
    generation: u32,
    /// The generation of each account that can be granted.
    open: BTreeMap<String, String>,
    granted: Vec<(String, Permission)>,
    fail_accounts: bool,
    hold_policy: Option<Arc<Notify>>,
}

#[derive(Default)]
struct Fake(Mutex<Recorded>);

impl Fake {
    fn with(accounts: Vec<PolicyAccount>) -> Arc<Self> {
        let fake = Self::default();
        fake.0.lock().expect("lock").accounts = accounts;
        Arc::new(fake)
    }

    fn set(&self, change: impl FnOnce(&mut Recorded)) {
        change(&mut self.0.lock().expect("lock"));
    }

    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.0.lock().expect("lock").calls)
    }

    fn granted(&self) -> Vec<(String, Permission)> {
        std::mem::take(&mut self.0.lock().expect("lock").granted)
    }

    fn record(&self, call: &str, account: &str) {
        self.set(|state| state.calls.push(format!("{call} {account}")));
    }
}

impl PolicyRuntime for Fake {
    async fn accounts(&self) -> Result<Vec<PolicyAccount>, OpenError> {
        let state = self.0.lock().expect("lock");
        if state.fail_accounts {
            return Err(io());
        }
        Ok(state.accounts.clone())
    }

    async fn onboarding_ready(&self, account: &str) -> Result<Option<bool>, OpenError> {
        let ready = self.0.lock().expect("lock").ready.get(account).copied();
        ready.unwrap_or(Ok(None)).map_err(|()| io())
    }

    async fn begin_update(&self, account: &str) -> Result<String, OpenError> {
        self.record("begin", account);
        let mut state = self.0.lock().expect("lock");
        if state.signed_out.iter().any(|id| id == account) {
            return Err(CommandError::AttachmentAccountSignedOut.into());
        }
        state.generation += 1;
        let generation = state.generation.to_string();
        state.open.insert(account.to_owned(), generation.clone());
        Ok(generation)
    }

    async fn policy(&self, account: &str) -> Result<AttachmentDownloadPolicy, OpenError> {
        self.record("policy", account);
        let hold = self.0.lock().expect("lock").hold_policy.take();
        if let Some(hold) = hold {
            hold.notified().await;
        }
        let state = self.0.lock().expect("lock");
        Ok(state.policies.get(account).cloned().unwrap_or_else(stored))
    }

    async fn set_policy(
        &self,
        account: &str,
        policy: AttachmentDownloadPolicy,
    ) -> Result<(), OpenError> {
        self.record("set", account);
        self.set(|state| {
            state.policies.insert(account.to_owned(), policy);
        });
        Ok(())
    }

    async fn grant(
        &self,
        account: &str,
        generation: String,
        permission: Permission,
    ) -> Result<bool, OpenError> {
        self.record("grant", account);
        let mut state = self.0.lock().expect("lock");
        let current = state.open.get(account) == Some(&generation);
        if current {
            state.open.remove(account);
            state.granted.push((account.to_owned(), permission));
        }
        Ok(current)
    }
}

const IMAGES: Permission = Permission {
    images: true,
    videos: false,
    audio: false,
    files: false,
};

type Applied = Arc<Mutex<u32>>;

fn bridge() -> (Arc<Bridge<Fake>>, Applied) {
    let applied = Applied::default();
    let counted = applied.clone();
    let bridge = Bridge::new(
        |account| {
            if account == ALICE {
                IMAGES
            } else {
                Permission::default()
            }
        },
        move || *counted.lock().expect("lock") += 1,
    );
    (bridge, applied)
}

fn limits(account: &str) -> Option<Limits> {
    Some(Limits {
        account: account.to_owned(),
        policy: edited(),
    })
}

async fn until(passes: impl Fn() -> bool) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while !passes() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("in time");
}

#[test]
fn automatic_is_always_on_because_the_permission_decides() {
    let alice = account(ALICE, "alice");
    let (policy, applies) = policy_for(&stored(), &alice, None);
    let expected = AttachmentDownloadPolicy {
        automatic: true,
        ..stored()
    };
    assert_eq!((policy, applies), (expected, false));
}

#[test]
fn limits_are_the_accounts_they_name() {
    let alice = account(ALICE, "alice");
    let expected = AttachmentDownloadPolicy {
        automatic: true,
        ..edited()
    };
    for name in [ALICE, "alice"] {
        let (policy, applies) = policy_for(&stored(), &alice, limits(name).as_ref());
        assert_eq!((policy, applies), (expected.clone(), true));
    }
    // What is stored already counts as saved.
    let (policy, applies) = policy_for(&expected, &alice, limits(ALICE).as_ref());
    assert_eq!((policy, applies), (expected, true));
    let (policy, applies) = policy_for(&stored(), &alice, limits(BOB).as_ref());
    assert_eq!((policy.retained_bytes, applies), (3_000, false));
}

#[tokio::test]
async fn everything_is_revoked_before_anything_is_granted() {
    let fake = Fake::with(vec![
        account(ALICE, "alice"),
        PolicyAccount {
            signed_out: true,
            ..account("cc", "carol")
        },
        account(BOB, "bob"),
    ]);
    let (bridge, applied) = bridge();
    assert!(!bridge.is_reconciled());
    bridge.attach(fake.clone()).await.expect("done");
    assert_eq!(
        fake.calls(),
        [
            "begin aa",
            "begin bb",
            "policy aa",
            "set aa",
            "grant aa",
            "policy bb",
            "set bb",
            "grant bb"
        ]
    );
    assert_eq!(
        fake.granted(),
        [
            (ALICE.to_owned(), IMAGES),
            (BOB.to_owned(), Permission::default())
        ]
    );
    assert_eq!(*applied.lock().expect("lock"), 1);
    assert!(bridge.is_reconciled());

    // What is stored already is not written again.
    bridge.synchronize(None).await.expect("done");
    let calls = fake.calls();
    assert!(
        !calls.iter().any(|call| call.starts_with("set")),
        "{calls:?}"
    );
}

#[tokio::test]
async fn an_account_in_its_setup_keeps_its_policy_and_is_granted_nothing() {
    let fake = Fake::with(vec![account(ALICE, "alice"), account(BOB, "bob")]);
    fake.set(|state| {
        state.ready.insert(ALICE.to_owned(), Ok(Some(false)));
        state.ready.insert(BOB.to_owned(), Ok(Some(true)));
    });
    let (bridge, _) = bridge();
    bridge.attach(fake.clone()).await.expect("done");
    let calls = fake.calls();
    assert_eq!(
        calls,
        ["begin aa", "begin bb", "policy bb", "set bb", "grant bb"]
    );
    assert!(bridge.is_reconciled(), "there is nothing to do again");

    // One whose setup cannot be read is left for the next time.
    fake.set(|state| {
        state.ready.insert(ALICE.to_owned(), Err(()));
    });
    bridge.synchronize(None).await.expect("done");
    assert!(!bridge.is_reconciled());
    fake.set(|state| state.ready.clear());
    bridge.synchronize(None).await.expect("done");
    assert!(bridge.is_reconciled());
}

#[tokio::test]
async fn an_account_that_was_signed_out_meanwhile_is_left_out() {
    let fake = Fake::with(vec![account(ALICE, "alice"), account(BOB, "bob")]);
    fake.set(|state| state.signed_out.push(ALICE.to_owned()));
    let (bridge, _) = bridge();
    bridge.attach(fake.clone()).await.expect("done");
    assert_eq!(
        fake.calls(),
        ["begin aa", "begin bb", "policy bb", "set bb", "grant bb"]
    );
}

#[tokio::test]
async fn a_newer_change_revokes_at_once_and_the_older_one_grants_nothing() {
    let fake = Fake::with(vec![account(ALICE, "alice")]);
    let hold = Arc::new(Notify::new());
    fake.set(|state| state.hold_policy = Some(hold.clone()));
    let (bridge, applied) = bridge();
    let first = tokio::spawn(bridge.attach(fake.clone()));
    until(|| fake.0.lock().expect("lock").calls.len() == 2).await;

    let second = tokio::spawn(bridge.synchronize(None));
    // The second revocation does not wait for what the first change writes.
    until(|| fake.0.lock().expect("lock").calls.len() == 3).await;
    assert_eq!(fake.calls(), ["begin aa", "policy aa", "begin aa"]);
    hold.notify_one();
    first.await.expect("join").expect("it just stops");
    second.await.expect("join").expect("done");
    assert_eq!(fake.calls(), ["policy aa", "set aa", "grant aa"]);
    assert_eq!(fake.granted().len(), 1);
    assert_eq!(*applied.lock().expect("lock"), 1);
}

#[tokio::test]
async fn limits_that_may_not_be_saved_are_not_said_to_be() {
    let fake = Fake::with(vec![account(ALICE, "alice")]);
    let (bridge, _) = bridge();
    let refused = bridge.synchronize(limits(ALICE)).await;
    assert_eq!(refused, Err(Stopped::Failed(unavailable())), "no runtime");
    bridge.attach(fake.clone()).await.expect("done");
    bridge.synchronize(limits(ALICE)).await.expect("saved");
    let saved = fake.0.lock().expect("lock").policies[ALICE].clone();
    assert_eq!((saved.retained_bytes, saved.automatic), (1_024, true));
    assert_eq!(
        bridge.synchronize(limits(BOB)).await,
        Err(Stopped::Unavailable)
    );

    // Another change came while the limits were being saved.
    let hold = Arc::new(Notify::new());
    fake.calls();
    fake.set(|state| state.hold_policy = Some(hold.clone()));
    let saving = tokio::spawn(bridge.synchronize(limits(ALICE)));
    until(|| fake.0.lock().expect("lock").calls.len() == 2).await;
    let next = bridge.synchronize(None);
    hold.notify_one();
    assert_eq!(saving.await.expect("join"), Err(Stopped::Superseded));
    next.await.expect("done");
    let error = OpenError::from(Stopped::Superseded);
    assert_eq!(
        serde_json::to_value(error).expect("serialise")["code"],
        "Runtime"
    );
}

#[tokio::test]
async fn a_runtime_that_closes_is_asked_for_nothing_more() {
    let fake = Fake::with(vec![account(ALICE, "alice")]);
    let hold = Arc::new(Notify::new());
    fake.set(|state| state.hold_policy = Some(hold.clone()));
    let (bridge, applied) = bridge();
    let attached = tokio::spawn(bridge.attach(fake.clone()));
    until(|| fake.0.lock().expect("lock").calls.len() == 2).await;
    bridge.detach();
    assert!(!bridge.is_attached());
    hold.notify_one();
    attached.await.expect("join").expect("it just stops");
    assert_eq!(fake.calls(), ["begin aa", "policy aa"]);
    assert_eq!(*applied.lock().expect("lock"), 0);
    let refused = bridge.synchronize(None).await;
    assert_eq!(refused, Err(Stopped::Failed(unavailable())));
    assert!(fake.calls().is_empty());

    let next = Fake::with(vec![account(ALICE, "alice")]);
    bridge.attach(next.clone()).await.expect("done");
    assert_eq!(next.granted().len(), 1);
}

#[tokio::test]
async fn a_change_that_failed_is_not_reconciled_and_holds_up_no_other() {
    let fake = Fake::with(vec![account(ALICE, "alice")]);
    fake.set(|state| state.fail_accounts = true);
    let (bridge, _) = bridge();
    assert_eq!(
        bridge.attach(fake.clone()).await,
        Err(Stopped::Failed(io()))
    );
    assert!(!bridge.is_reconciled());
    fake.set(|state| state.fail_accounts = false);
    bridge.synchronize(None).await.expect("done");
    assert!(bridge.is_reconciled());
}
