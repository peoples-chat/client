// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from whitenoise-mac/whitenoise-macTests/AccountTests.swift and AccountRosterTests.swift
//! Accounts over a real runtime. Its one relay is in this process or a closed port of this machine, so nothing public is
//! contacted.

use std::{path::Path, sync::Mutex};

use marmot_account::AccountHome;
use nostr_sdk::local_relay::MockRelay;
use tempfile::TempDir;

use super::*;
use crate::{
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    subscriptions::SubscriptionRegistry,
};

const NOBODY: &str = "ws://127.0.0.1:9";

/// One runtime at a time in a process, for plain `cargo test`: runtimes in one process hold each other up, and then MDK's own
/// time limits can run out on a busy machine. With `cargo nextest` every test is its own process and nobody waits.
/// Measurements: docs/development.md.
pub(crate) static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

struct Fixture {
    _turn: tokio::sync::MutexGuard<'static, ()>,
    app_data: TempDir,
    secrets: MemorySecretStore,
    runtime: AppRuntime,
    session: SessionState,
    accounts: Accounts,
    notices: Arc<Mutex<Vec<String>>>,
}

impl Fixture {
    async fn new(relays: &[&str]) -> Self {
        let turn = TURN.lock().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let runtime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(
                relays.iter().map(|relay| (*relay).to_owned()).collect(),
                secrets.clone(),
            ),
        ));
        runtime.start().await.expect("start");
        let notices: Arc<Mutex<Vec<String>>> = Arc::default();
        let notified = notices.clone();
        Self {
            _turn: turn,
            app_data,
            secrets,
            session: SessionState::new(SubscriptionRegistry::new(runtime.subscribe())),
            runtime,
            accounts: Accounts::new(Arc::new(move |notice| {
                notified.lock().expect("notices").push(match notice {
                    Notice::Accounts(list) => {
                        let signed_in = list.accounts.iter().filter(|a| !a.signed_out).count();
                        format!("{} accounts, {signed_in} signed in", list.accounts.len())
                    }
                    Notice::Scope(Some(scope)) => format!("active {}", scope.account_id_hex),
                    Notice::Scope(None) => "none active".to_owned(),
                });
            })),
            notices,
        }
    }

    fn home(&self) -> AccountHome {
        AccountHome::open_with_secret_store(
            self.app_data.path().join("Marmot"),
            Arc::new(self.secrets.clone()),
        )
    }

    /// An account MDK knows and has not set up, so that nothing is published for it.
    fn add(&self, label: &str) -> String {
        let account = self.home().create_account(label).expect("create");
        account.account_id_hex
    }

    fn record(&self, label: &str) -> std::path::PathBuf {
        Path::new(self.app_data.path())
            .join("Marmot/accounts")
            .join(label)
            .join("account.json")
    }

    /// As another device's unlink leaves it.
    fn unlink(&self, label: &str) {
        let path = self.record(label);
        let text = std::fs::read_to_string(&path).expect("read the record");
        let mut record: serde_json::Value = serde_json::from_str(&text).expect("JSON");
        record["signed_out"] = true.into();
        record["unlinked"] = true.into();
        std::fs::write(&path, record.to_string()).expect("write the record");
    }

    async fn activate(&self, id: &str) -> Arc<AccountScope> {
        let account = ScopeAccount {
            account_ref: id.to_owned(),
            account_id_hex: id.to_owned(),
        };
        let request = self.session.request();
        self.session
            .activate(request, account)
            .await
            .expect("activate")
    }

    fn active(&self) -> Option<String> {
        let scope = self.session.active_scope()?;
        Some(scope.account().account_id_hex.clone())
    }

    async fn list(&self) -> AccountList {
        self.accounts
            .list(&self.runtime, &self.session)
            .await
            .expect("list")
    }

    async fn sign_out(&self, account: &str) -> Result<SignedOutAccount, OpenError> {
        let Self {
            runtime, session, ..
        } = self;
        self.accounts.sign_out(runtime, session, account).await
    }

    async fn remove(&self, account: &str) -> Result<RemovedAccount, OpenError> {
        let Self {
            runtime, session, ..
        } = self;
        self.accounts.remove(runtime, session, account).await
    }

    async fn restore(&self, preferred: Option<&str>) -> AccountNext {
        let Self {
            runtime, session, ..
        } = self;
        self.accounts
            .restore(runtime, session, preferred)
            .await
            .expect("restore")
            .next
    }

    fn take_notices(&self) -> Vec<String> {
        std::mem::take(&mut *self.notices.lock().expect("notices"))
    }
}

fn switched_to(next: &AccountNext) -> Option<&str> {
    match next {
        AccountNext::Switched { scope } => Some(&scope.account_id_hex),
        _ => None,
    }
}

fn account(id: &str, signed_out: bool) -> AccountItem {
    AccountItem {
        label: format!("label of {id}"),
        account_id_hex: id.to_owned(),
        npub: None,
        display_name: None,
        picture_url: None,
        local_signing: true,
        external_signing: false,
        signed_out,
        running: !signed_out,
        unlinked: false,
    }
}

#[test]
fn where_the_app_goes_depends_on_who_is_still_signed_in() {
    let (a, b, c) = (account("a", false), account("b", false), account("c", true));
    let two = [a.clone(), b.clone(), c.clone()];
    assert_eq!(destination(Some("a"), &two), Destination::Stay);
    assert_eq!(destination(None, &two), Destination::Choose);
    assert_eq!(destination(Some("c"), &two), Destination::Choose);
    let one = [c.clone(), b.clone()];
    assert_eq!(destination(Some("c"), &one), Destination::Only(&b));
    assert_eq!(destination(Some("b"), &one), Destination::Stay);
    assert_eq!(destination(Some("c"), &[c]), Destination::Onboarding);
    assert_eq!(destination(None, &[]), Destination::Onboarding);
}

#[test]
fn the_app_starts_with_the_account_it_was_left_with() {
    let accounts = [account("a", true), account("b", false), account("c", false)];
    let restored = |preferred| {
        account_to_restore(preferred, &accounts).map(|account| account.account_id_hex.as_str())
    };
    assert_eq!(restored(Some("c")), Some("c"));
    assert_eq!(restored(Some("a")), Some("b"), "signed out");
    assert_eq!(restored(Some("gone")), Some("b"));
    assert_eq!(restored(None), Some("b"));
    assert_eq!(account_to_restore(Some("a"), &accounts[..1]), None);
}

#[test]
fn only_a_private_key_signs_in_and_an_error_does_not_repeat_it() {
    let key = |text: &str| private_key(Zeroizing::new(text.to_owned()));
    assert_eq!(key("  nsec1abc \n").expect("key").as_str(), "nsec1abc");
    assert!(key("NSEC1ABC").is_ok());
    for bad in ["", "npub1abc", "nsec", "SECRETé", "ncryptsec1abc"] {
        let error = key(bad).expect_err("refused");
        assert_eq!(
            error,
            CommandError::InvalidIdentity {
                details: "not a private key".to_owned()
            }
        );
    }
}

#[test]
fn secrets_and_accounts_are_not_in_debug_output() {
    let shown = format!(
        "{:?} {:?} {:?}",
        SecretText("PRIVATE".to_owned()),
        account("PRIVATE", false),
        UserProfile {
            name: Some("PRIVATE".to_owned()),
            ..Default::default()
        }
    );
    assert!(!shown.contains("PRIVATE"), "{shown}");
}

#[test]
fn outcomes_are_in_camel_case() {
    let outcome = WipeOutcome {
        groups_left: 2,
        group_leave_failures: vec![GroupLeaveFailure {
            group_id_hex: "ab".to_owned(),
            reason: "r".to_owned(),
        }],
        key_packages_deleted: 1,
        key_package_failures: vec![RelayFailure {
            event_id_hex: "cd".to_owned(),
            reason: "r".to_owned(),
        }],
        local_cleanup: LocalCleanupReport {
            completed: true,
            reason: None,
        },
        groups_left_to_siblings: 3,
        siblings_not_reached: true,
    };
    assert_eq!(
        serde_json::to_value(RemovedAccount {
            removed: true,
            outcome: Some(outcome),
            next: AccountNext::Choose,
        })
        .expect("serialise"),
        serde_json::json!({
            "removed": true,
            "outcome": {
                "groupsLeft": 2,
                "groupLeaveFailures": [{ "groupIdHex": "ab", "reason": "r" }],
                "keyPackagesDeleted": 1,
                "keyPackageFailures": [{ "eventIdHex": "cd", "reason": "r" }],
                "localCleanup": { "completed": true, "reason": null },
                "groupsLeftToSiblings": 3,
                "siblingsNotReached": true
            },
            "next": { "type": "choose" }
        })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_list_has_every_account_and_each_one_is_newer_than_the_last() {
    let fixture = Fixture::new(&[]).await;
    let empty = fixture.list().await;
    assert!(empty.accounts.is_empty());
    let alice = fixture.add("alice");
    let list = fixture.list().await;
    assert!(list.revision.0 > empty.revision.0);
    let [item] = list.accounts.as_slice() else {
        panic!("one account");
    };
    assert_eq!(
        (item.label.as_str(), &item.account_id_hex),
        ("alice", &alice)
    );
    assert_eq!(item.display_name.as_deref(), Some("alice"));
    assert_eq!(item.npub, marmot_app::npub_for_account_id(&alice).ok());
    assert!(item.local_signing && !item.external_signing);
    assert!(!item.signed_out && !item.unlinked);

    fixture.runtime.shut_down().await;
    let refused = fixture
        .accounts
        .list(&fixture.runtime, &fixture.session)
        .await;
    assert!(matches!(refused, Err(OpenError::Runtime(_))));
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_keeps_the_account_and_signing_in_brings_it_back() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let scope = fixture.activate(&alice).await;
    let id = scope.id();

    let left = fixture.sign_out("alice").await.expect("sign out");
    assert!(left.outcome.is_some());
    assert_eq!(left.next, AccountNext::Onboarding);
    assert_eq!(fixture.active(), None);
    assert!(fixture.session.scope(id).is_err());
    assert_eq!(
        fixture.take_notices(),
        ["1 accounts, 0 signed in", "none active"]
    );
    assert!(fixture.list().await.accounts[0].signed_out);

    let again = fixture.sign_out("alice").await.expect("sign out again");
    assert!(again.outcome.is_none());
    fixture.take_notices();

    let back = fixture
        .accounts
        .sign_in(&fixture.runtime, &fixture.session, &alice)
        .await
        .expect("sign in");
    assert!(!back.account.signed_out);
    assert_eq!(back.scope.expect("active").account_id_hex, alice);
    assert_eq!(fixture.active().as_ref(), Some(&alice));
    assert_eq!(
        fixture.take_notices(),
        [
            "1 accounts, 1 signed in".to_owned(),
            format!("active {alice}")
        ]
    );
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_moves_into_the_only_account_left_or_asks_which() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    fixture.add("carol");
    fixture.activate(&alice).await;

    // Somebody else's sign-out leaves the active account alone.
    let other = fixture.sign_out("carol").await.expect("sign out");
    assert_eq!(other.next, AccountNext::Stay);
    assert_eq!(fixture.active(), Some(alice.clone()));

    let left = fixture.sign_out("alice").await.expect("sign out");
    assert_eq!(switched_to(&left.next), Some(bob.as_str()));
    assert_eq!(fixture.active(), Some(bob.clone()));

    for account in ["alice", "carol"] {
        fixture
            .accounts
            .sign_in(&fixture.runtime, &fixture.session, account)
            .await
            .expect("sign in");
    }
    fixture.activate(&bob).await;
    let left = fixture.sign_out("bob").await.expect("sign out");
    assert_eq!(left.next, AccountNext::Choose);
    assert_eq!(fixture.active(), None);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unknown_account_changes_nothing() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let scope = fixture.activate(&alice).await;
    assert_eq!(
        fixture.sign_out("nobody").await.err(),
        Some(
            CommandError::UnknownAccount {
                account_ref: "nobody".to_owned()
            }
            .into()
        )
    );
    assert!(fixture.session.scope(scope.id()).is_ok());
    assert!(fixture.take_notices().is_empty());
    fixture.runtime.shut_down().await;
}

#[tokio::test]
async fn an_account_that_stays_after_all_comes_back_unless_the_user_went_elsewhere() {
    let fixture = Fixture::new(&[]).await;
    let account = |id: &str| ScopeAccount {
        account_ref: id.to_owned(),
        account_id_hex: id.to_owned(),
    };
    let session = &fixture.session;
    let before = fixture.activate("alice").await.id();
    let left = session.leave("alice").await;
    fixture
        .accounts
        .come_back(session, left, account("alice"))
        .await;
    assert_eq!(fixture.take_notices(), ["active alice"]);
    assert_ne!(session.active_scope().expect("active").id(), before);

    let left = session.leave("alice").await;
    fixture.activate("bob").await;
    fixture
        .accounts
        .come_back(session, left, account("alice"))
        .await;
    assert_eq!(fixture.active().as_deref(), Some("bob"));
    // One that was not the active account is not made it.
    fixture
        .accounts
        .come_back(session, None, account("carol"))
        .await;
    assert_eq!(fixture.active().as_deref(), Some("bob"));
    assert!(fixture.take_notices().is_empty());
    fixture.runtime.shut_down().await;
}

fn list_of(accounts: &[AccountItem]) -> AccountList {
    AccountList {
        revision: crate::ipc::U64Text(1),
        accounts: accounts.to_vec(),
    }
}

/// Alice is activated again, by the user or by a new page, while MDK signs her out or removes her.
#[tokio::test]
async fn an_account_activated_again_during_its_sign_out_or_removal_is_left() {
    let fixture = Fixture::new(&[]).await;
    let session = &fixture.session;
    let (bob, carol) = (account("bob", false), account("carol", false));
    let signed_out = account("alice", true);
    let one_left = [
        list_of(&[signed_out.clone(), bob.clone()]),
        list_of(std::slice::from_ref(&bob)),
    ];
    let two_left = [
        list_of(&[signed_out.clone(), bob.clone(), carol.clone()]),
        list_of(&[bob.clone(), carol.clone()]),
    ];
    let none_left = [list_of(&[signed_out]), list_of(&[])];
    for page_replaced in [false, true] {
        let alice_again = || async {
            session.deactivate().await;
            fixture.activate("alice").await;
            if page_replaced {
                // It leaves no account active, as a page that goes does.
                session.deactivate().await;
            } else {
                let _left = session.leave("alice").await.expect("left");
            }
            fixture.take_notices();
            fixture.activate("alice").await.id()
        };
        for list in &one_left {
            let stale = alice_again().await;
            let next = fixture.accounts.finish(session, list).await;
            assert_eq!(switched_to(&next), Some("bob"));
            assert_eq!(fixture.active().as_deref(), Some("bob"));
            assert!(session.scope(stale).is_err());
            assert_eq!(fixture.take_notices()[1..], ["active bob"]);
        }
        for (lists, expected) in [
            (&two_left, AccountNext::Choose),
            (&none_left, AccountNext::Onboarding),
        ] {
            for list in lists {
                let stale = alice_again().await;
                let next = fixture.accounts.finish(session, list).await;
                assert_eq!(next, expected);
                assert_eq!(fixture.active(), None);
                assert!(session.scope(stale).is_err());
                assert_eq!(fixture.take_notices()[1..], ["none active"]);
            }
        }
    }
    fixture.runtime.shut_down().await;
}

/// The page went during the change, and the new one has not activated an account yet.
#[tokio::test]
async fn a_change_that_ends_with_no_account_active_never_stays() {
    let fixture = Fixture::new(&[]).await;
    let session = &fixture.session;
    let list = list_of(&[account("alice", true), account("bob", false)]);
    fixture.activate("alice").await;
    let _left = session.leave("alice").await;
    session.deactivate().await;
    // Its switch to Alice is under way: it is superseded, and does not make her active afterwards.
    let under_way = session.request();
    let next = fixture.accounts.finish(session, &list).await;
    assert_eq!(switched_to(&next), Some("bob"));
    let alice = account("alice", false).scope_account();
    assert!(session.activate(under_way, alice).await.is_err());
    assert_eq!(fixture.active().as_deref(), Some("bob"));
    fixture.runtime.shut_down().await;
}

// Mac: signingOutActiveAccountSelectedMidFlightKeepsRacedSelection
#[tokio::test]
async fn a_signed_in_account_chosen_during_a_sign_out_or_removal_stands() {
    let fixture = Fixture::new(&[]).await;
    let session = &fixture.session;
    let (bob, carol) = (account("bob", false), account("carol", false));
    for list in [
        list_of(&[account("alice", true), bob.clone(), carol.clone()]),
        list_of(&[bob, carol.clone()]),
        list_of(&[carol]),
    ] {
        fixture.activate("alice").await;
        let _left = session.leave("alice").await;
        let chosen = fixture.activate("carol").await.id();
        fixture.take_notices();
        let next = fixture.accounts.finish(session, &list).await;
        assert_eq!(next, AccountNext::Stay);
        assert!(session.scope(chosen).is_ok(), "the same scope");
        assert_eq!(fixture.take_notices().len(), 1, "the list only");
    }
    fixture.runtime.shut_down().await;
}

// Mac: removingBackgroundAccountSelectedMidFlightRecoversActiveAccount
#[tokio::test]
async fn an_account_activated_while_it_is_removed_in_the_background_is_left() {
    let fixture = Fixture::new(&[]).await;
    let session = &fixture.session;
    let (alice, carol) = (account("alice", false), account("carol", false));
    fixture.activate("alice").await;
    assert!(session.leave("bob").await.is_none(), "in the background");
    fixture.activate("bob").await;
    let list = list_of(std::slice::from_ref(&alice));
    let next = fixture.accounts.finish(session, &list).await;
    assert_eq!(switched_to(&next), Some("alice"));
    assert_eq!(fixture.active().as_deref(), Some("alice"));

    fixture.activate("bob").await;
    let list = list_of(&[alice, carol]);
    let next = fixture.accounts.finish(session, &list).await;
    assert_eq!(next, AccountNext::Choose);
    assert_eq!(fixture.active(), None);
    fixture.runtime.shut_down().await;
}

// Mac: signingInAccountSelectedMidFlightKeepsRacedSelection
#[tokio::test(flavor = "multi_thread")]
async fn a_switch_during_a_sign_in_stands() {
    let fixture = Fixture::new(&[]).await;
    let session = &fixture.session;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    let lease = fixture.runtime.lease().expect("lease");
    for (chosen, entered) in [(&bob, None), (&alice, Some(alice.clone()))] {
        session.deactivate().await;
        let request = session.request();
        let scope = fixture.activate(chosen).await.id();
        fixture.take_notices();
        let signed_in = fixture
            .accounts
            .enter(&lease, session, request, &alice)
            .await
            .expect("enter");
        assert_eq!(signed_in.account.account_id_hex, alice);
        assert_eq!(signed_in.scope.map(|scope| scope.account_id_hex), entered);
        assert!(session.scope(scope).is_ok(), "the same scope");
        assert_eq!(fixture.take_notices().len(), 1, "the list only");
    }
    drop(lease);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn listing_leaves_an_active_account_that_is_not_signed_in_unless_a_change_runs() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    fixture.sign_out("alice").await.expect("sign out");
    // A switch that was under way when she was signed out.
    for stale in [alice.as_str(), "removed"] {
        fixture.activate(stale).await;
        {
            let _change = fixture.accounts.roster.change().await;
            fixture.list().await;
            assert_eq!(fixture.active().as_deref(), Some(stale));
        }
        fixture.list().await;
        assert_eq!(fixture.active().as_ref(), Some(&bob));
    }
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_an_account_takes_its_key_and_its_record() {
    use marmot_account::AccountSecretStore as _;
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    fixture.activate(&alice).await;

    let gone = fixture.remove(&alice).await.expect("remove");
    assert!(gone.removed);
    assert!(gone.outcome.expect("wiped").local_cleanup.completed);
    assert_eq!(switched_to(&gone.next), Some(bob.as_str()));
    assert!(!fixture.record("alice").exists());
    assert!(
        !fixture
            .secrets
            .has_secret_for_account_id(&alice)
            .expect("look up")
    );

    let twice = fixture.remove(&alice).await.expect("remove again");
    assert!(twice.removed && twice.outcome.is_none());
    assert_eq!(twice.next, AccountNext::Stay);

    // One that was signed out has nothing left to tell the network.
    fixture.sign_out("bob").await.expect("sign out");
    let gone = fixture.remove("bob").await.expect("remove");
    assert!(gone.removed && gone.outcome.is_none());
    assert_eq!(gone.next, AccountNext::Onboarding);
    assert!(fixture.list().await.accounts.is_empty());
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn two_changes_at_once_take_their_turns() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    fixture.activate(&alice).await;
    let (first, second) = tokio::join!(fixture.sign_out("alice"), fixture.remove("alice"));
    assert!(first.expect("sign out").outcome.is_some());
    let removed = second.expect("remove");
    assert!(removed.removed && removed.outcome.is_none());
    assert!(fixture.list().await.accounts.is_empty());
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unlinked_account_is_left_cannot_sign_in_and_can_be_removed() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    fixture.activate(&alice).await;
    fixture.unlink("alice");

    assert!(fixture.list().await.accounts[0].unlinked);
    assert_eq!(fixture.active(), None);
    assert_eq!(
        fixture.take_notices(),
        ["1 accounts, 0 signed in", "none active"]
    );
    let refused = fixture
        .accounts
        .sign_in(&fixture.runtime, &fixture.session, "alice")
        .await;
    assert!(matches!(
        refused,
        Err(OpenError::Command(CommandError::AccountUnlinked { .. }))
    ));
    let gone = fixture.remove("alice").await.expect("remove");
    assert!(gone.removed && gone.outcome.is_some());
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unlink_that_is_heard_leaves_that_account_only() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    fixture.activate(&alice).await;
    let leave = async |id: &str| {
        fixture
            .accounts
            .leave_unlinked(&fixture.runtime, &fixture.session, id)
            .await
    };
    fixture.unlink("bob");
    leave(&bob).await;
    assert_eq!(fixture.active().as_ref(), Some(&alice));
    assert_eq!(fixture.take_notices(), ["2 accounts, 1 signed in"]);

    // Without an active account nothing is chosen for the user.
    fixture.session.deactivate().await;
    leave(&bob).await;
    assert_eq!(fixture.active(), None);
    fixture.take_notices();

    fixture.activate(&alice).await;
    fixture.unlink("alice");
    leave(&alice).await;
    assert_eq!(fixture.active(), None);
    assert_eq!(
        fixture.take_notices(),
        ["2 accounts, 0 signed in", "none active"]
    );

    fixture.runtime.shut_down().await;
    leave(&alice).await;
    assert!(fixture.take_notices().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn restoring_activates_the_preferred_account_and_then_keeps_the_active_one() {
    let fixture = Fixture::new(&[]).await;
    assert_eq!(fixture.restore(None).await, AccountNext::Onboarding);
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    let first = fixture.restore(Some(&bob)).await;
    assert_eq!(switched_to(&first), Some(bob.as_str()));
    let again = fixture.restore(Some(&alice)).await;
    assert_eq!(again, first, "the same scope");
    // Another switch while the accounts are read stands, and is what the page starts with.
    let (restored, _) = tokio::join!(fixture.restore(Some(&bob)), fixture.activate(&alice));
    assert_eq!(switched_to(&restored), Some(alice.as_str()));
    assert_eq!(fixture.active().as_ref(), Some(&alice));
    fixture.sign_out("bob").await.expect("sign out");
    fixture.sign_out("alice").await.expect("sign out");
    assert_eq!(fixture.restore(Some(&bob)).await, AccountNext::Onboarding);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_created_identity_is_active_with_the_chosen_profile() {
    let fixture = Fixture::new(&[NOBODY]).await;
    let created = fixture
        .accounts
        .create(
            &fixture.runtime,
            &fixture.session,
            Some(UserProfile {
                display_name: Some("Chosen Heron".to_owned()),
                ..Default::default()
            }),
        )
        .await
        .expect("create");
    assert_eq!(
        created.profile.display_name.as_deref(),
        Some("Chosen Heron")
    );
    assert_eq!(
        created.account.display_name.as_deref(),
        Some("Chosen Heron")
    );
    assert_ne!(created.readiness, AccountSetupReadiness::NetworkReady);
    let id = created.account.account_id_hex;
    let lease = fixture.runtime.lease().expect("lease");
    let readiness = setup_readiness(&lease, id.clone())
        .await
        .expect("readiness");
    assert_ne!(readiness, AccountSetupReadiness::NetworkReady);
    drop(lease);
    assert_eq!(created.scope.expect("active").account_id_hex, id);
    assert_eq!(fixture.active().as_ref(), Some(&id));
    assert!(
        fixture.list().await.accounts[0].local_signing,
        "its key is here"
    );

    // MDK resumes the setup that is not published yet, instead of minting a second identity.
    let again = fixture
        .accounts
        .create(&fixture.runtime, &fixture.session, None)
        .await;
    assert!(matches!(
        again,
        Err(OpenError::Command(CommandError::AccountSetupRetryRequired))
    ));
    assert_eq!(fixture.active(), Some(id));
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_login_leaves_the_active_account() {
    let fixture = Fixture::new(&[NOBODY]).await;
    let alice = fixture.add("alice");
    let scope = fixture.activate(&alice).await;
    for bad in ["npub1abc", "nsec1nonsense"] {
        let refused = fixture
            .accounts
            .login(
                &fixture.runtime,
                &fixture.session,
                Zeroizing::new(bad.to_owned()),
            )
            .await;
        assert!(matches!(refused, Err(OpenError::Command(_))), "{bad}");
    }
    assert!(fixture.session.scope(scope.id()).is_ok());
    assert_eq!(fixture.list().await.accounts.len(), 1);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn logging_in_with_the_key_of_a_signed_out_account_brings_that_account_back() {
    let relay = MockRelay::run().await.expect("relay");
    let fixture = Fixture::new(&[relay.url().await.as_str()]).await;
    let alice = fixture.home().create_nostr_account().expect("create");
    let alice = alice.account_id_hex;
    let lease = fixture.runtime.lease().expect("lease");
    let nsec = reveal_nsec(&lease, alice.clone()).await.expect("reveal").0;
    fixture.sign_out(&alice).await.expect("sign out");

    let back = fixture
        .accounts
        .login(&fixture.runtime, &fixture.session, Zeroizing::new(nsec))
        .await
        .expect("log in");
    assert_eq!(back.account.account_id_hex, alice);
    assert_eq!(fixture.list().await.accounts.len(), 1);
    assert_eq!(fixture.active(), Some(alice));
    drop(lease);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn logging_in_with_a_new_key_adds_its_account_and_makes_it_active() {
    use nostr::prelude::ToBech32 as _;
    let relay = MockRelay::run().await.expect("relay");
    let fixture = Fixture::new(&[relay.url().await.as_str()]).await;
    let alice = fixture.add("alice");
    fixture.activate(&alice).await;
    let keys = nostr::prelude::Keys::generate();
    let nsec = keys.secret_key().to_bech32().expect("nsec");

    let entered = fixture
        .accounts
        .login(
            &fixture.runtime,
            &fixture.session,
            Zeroizing::new(format!(" {nsec} ")),
        )
        .await
        .expect("log in");
    let id = keys.public_key().to_hex();
    assert_eq!(entered.account.account_id_hex, id);
    assert!(entered.account.local_signing && entered.account.running);
    assert_eq!(fixture.active().as_ref(), Some(&id));
    assert_eq!(
        fixture.take_notices(),
        ["2 accounts, 2 signed in".to_owned(), format!("active {id}")]
    );

    // A complete account needs no recovery.
    let refused = fixture
        .accounts
        .login_recovering(
            &fixture.runtime,
            &fixture.session,
            Zeroizing::new(nsec),
            true,
        )
        .await;
    assert!(matches!(refused, Err(OpenError::Command(_))));
    assert_eq!(fixture.active(), Some(id));
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn keys_are_exported_raw_and_encrypted() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let lease = fixture.runtime.lease().expect("lease");
    let nsec = reveal_nsec(&lease, "alice".to_owned())
        .await
        .expect("reveal");
    assert!(nsec.0.starts_with("nsec1"));
    let keys = nostr::prelude::Keys::parse(&nsec.0).expect("a key");
    assert_eq!(keys.public_key().to_hex(), alice);

    let export = |account: &str, passphrase: &str| {
        export_encrypted_secret_key(
            &lease,
            account.to_owned(),
            Zeroizing::new(passphrase.to_owned()),
        )
    };
    let encrypted = export(&alice, "long and unique").await.expect("export");
    assert!(encrypted.0.starts_with("ncryptsec1"));
    assert_eq!(
        export(&alice, "").await.expect_err("refused").code(),
        "EmptyPassphrase"
    );
    assert_eq!(
        export("nobody", "long and unique")
            .await
            .expect_err("refused")
            .code(),
        "UnknownAccount"
    );
    drop(lease);
    fixture.runtime.shut_down().await;
}
