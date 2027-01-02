// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from whitenoise-mac/whitenoise-macTests/AccountTests.swift and AccountRosterTests.swift
//! Accounts over a real runtime. Its one relay is in this process or a closed port of this machine, so nothing public is
//! contacted.

use std::{path::Path, sync::Mutex};

use marmot_account::AccountHome;
use nostr_sdk::local_relay::MockRelay;
use tempfile::TempDir;

use super::{testing::TURN, *};
use crate::{
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    subscriptions::SubscriptionRegistry,
};

const NOBODY: &str = "ws://127.0.0.1:9";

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
                    Notice::Removed(removed) => format!("removed {}", removed.label),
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

    fn take_notices(&self) -> Vec<String> {
        std::mem::take(&mut *self.notices.lock().expect("notices"))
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
        key_missing: false,
    }
}

#[test]
fn where_the_app_goes_depends_on_who_is_still_signed_in() {
    let (a, b, c) = (account("a", false), account("b", false), account("c", true));
    let two = [a.clone(), b.clone(), c.clone()];
    assert_eq!(destination(Some("a"), &two), AccountNext::Stay);
    assert_eq!(destination(None, &two), AccountNext::Choose);
    assert_eq!(destination(Some("c"), &two), AccountNext::Choose);
    // One left is the front end's choice too: the back end never moves into it.
    let one = [c.clone(), b.clone()];
    assert_eq!(destination(Some("c"), &one), AccountNext::Choose);
    assert_eq!(destination(Some("b"), &one), AccountNext::Stay);
    assert_eq!(destination(Some("c"), &[c]), AccountNext::Onboarding);
    assert_eq!(destination(None, &[]), AccountNext::Onboarding);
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
        SecretText::new("PRIVATE"),
        account("PRIVATE", false),
        UserProfile {
            name: Some("PRIVATE".to_owned()),
            ..Default::default()
        }
    );
    assert!(!shown.contains("PRIVATE"), "{shown}");
}

#[test]
fn a_secret_crosses_as_plain_text_and_is_wiped_when_dropped() {
    let secret = SecretText::new("nsec1private");
    assert_eq!(
        serde_json::to_value(&secret).expect("JSON"),
        serde_json::json!("nsec1private")
    );
    // What wipes it: the text is held in a `Zeroizing`, whose drop overwrites it.
    fn wiped_on_drop<T: zeroize::ZeroizeOnDrop>(text: &T) -> &T {
        text
    }
    assert_eq!(wiped_on_drop(&secret.0).as_str(), "nsec1private");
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
async fn signing_out_keeps_the_account() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let scope = fixture.activate(&alice).await;
    let id = scope.id();

    let left = fixture.sign_out("alice").await.expect("sign out");
    assert!(left.signed_out && left.outcome.is_some());
    assert_eq!(left.next, AccountNext::Onboarding);
    assert_eq!(fixture.active(), None);
    assert!(fixture.session.scope(id).is_err());
    assert_eq!(
        fixture.take_notices(),
        ["1 accounts, 0 signed in", "none active"]
    );
    assert!(fixture.list().await.accounts[0].signed_out);

    let again = fixture.sign_out("alice").await.expect("sign out again");
    assert!(again.signed_out && again.outcome.is_none());
    fixture.runtime.shut_down().await;
}

/// The file a picture was cut from, as the page hands it over.
fn original() -> crate::people::originals::OriginalPicture {
    use crate::people::originals::{Crop, CropOffset, OriginalPicture};
    OriginalPicture {
        data: "b3JpZ2luYWw=".to_owned(),
        media_type: "image/jpeg".to_owned(),
        crop: Crop {
            side: 320.0,
            zoom: 1.0,
            offset: CropOffset { x: 0.0, y: 0.0 },
        },
        src: None,
        pending: false,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_files_pictures_were_cut_from_stay_at_a_sign_out_and_all_go_with_an_account() {
    use crate::people::originals::OriginalPictures;
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    fixture.add("bob");
    let originals = OriginalPictures::in_folder(fixture.app_data.path());
    let group = format!("group:{alice}");
    originals.keep(&alice, &original()).expect("kept");
    originals.keep(&group, &original()).expect("kept");

    fixture.sign_out("bob").await.expect("sign out");
    assert!(originals.kept(&alice).is_some() && originals.kept(&group).is_some());
    // A group's cannot be told apart by account, so every one goes: nothing that was cut away stays behind.
    assert!(fixture.remove("bob").await.expect("remove").removed);
    assert!(originals.kept(&alice).is_none() && originals.kept(&group).is_none());
    fixture.runtime.shut_down().await;
}

/// The names an account gave to others are its own (C8): a sign-out keeps them, and they go with the account, whether
/// or not a page is there. What the accounts that stay call it is theirs.
#[tokio::test(flavor = "multi_thread")]
async fn the_names_an_account_gave_to_others_go_with_it_and_no_other_s() {
    use crate::people::nicknames::Nicknames;
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    let names = Nicknames::in_folder(fixture.app_data.path());
    let carol = "cc".repeat(32);
    names.set(&alice, &carol, "Caz").expect("kept");
    names.set(&bob, &carol, "Carol from work").expect("kept");
    names.set(&alice, &bob, "Bobby").expect("kept");

    fixture.sign_out("bob").await.expect("sign out");
    assert_eq!(
        names.snapshot().of(&bob, &carol).as_deref(),
        Some("Carol from work")
    );
    assert!(fixture.remove("bob").await.expect("remove").removed);
    let left = names.snapshot();
    assert_eq!(left.of(&bob, &carol), None);
    assert_eq!(left.of(&alice, &carol).as_deref(), Some("Caz"));
    assert_eq!(left.of(&alice, &bob).as_deref(), Some("Bobby"));
    fixture.runtime.shut_down().await;
}

/// What an account deleted for itself is its own, as `MessageHideStore` keeps it: a sign-out keeps it, and it goes with
/// the account. What another account hid stays.
#[tokio::test(flavor = "multi_thread")]
async fn what_an_account_deleted_for_itself_goes_with_it_and_no_other_s() {
    use crate::conversation::hidden::HiddenMessages;
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    let hidden = HiddenMessages::in_folder(fixture.app_data.path());
    let (chat, message) = ("c0ffee", "ab".repeat(32));
    hidden.hide(&alice, chat, &message).expect("kept");
    hidden.hide(&bob, chat, &message).expect("kept");

    fixture.sign_out("bob").await.expect("sign out");
    assert_eq!(hidden.of(&bob, chat).len(), 1);
    assert!(fixture.remove("bob").await.expect("remove").removed);
    assert!(hidden.of(&bob, chat).is_empty());
    assert_eq!(hidden.of(&alice, chat).len(), 1);
    fixture.runtime.shut_down().await;
}

/// The back end never moves into another account, not even the only one left: the front end chooses (#23).
#[tokio::test(flavor = "multi_thread")]
async fn signing_out_leaves_the_choice_of_the_next_account_to_the_front_end() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    let carol = fixture.add("carol");
    fixture.add("dave");
    fixture.activate(&alice).await;

    // Somebody else's sign-out leaves the active account alone.
    let other = fixture.sign_out("dave").await.expect("sign out");
    assert_eq!(other.next, AccountNext::Stay);
    assert_eq!(fixture.active(), Some(alice.clone()));
    fixture.take_notices();

    let left = fixture.sign_out("alice").await.expect("sign out");
    assert_eq!(left.next, AccountNext::Choose);
    assert_eq!(fixture.active(), None);
    assert_eq!(
        fixture.take_notices(),
        ["4 accounts, 2 signed in", "none active"]
    );

    fixture.activate(&bob).await;
    let left = fixture.sign_out("bob").await.expect("sign out");
    assert_eq!(left.next, AccountNext::Choose, "one is left");
    assert_eq!(fixture.active(), None);

    fixture.activate(&carol).await;
    let left = fixture.sign_out("carol").await.expect("sign out");
    assert_eq!(left.next, AccountNext::Onboarding);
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
        for (lists, expected) in [
            (&one_left, AccountNext::Choose),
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
    // Its switch is under way.
    let under_way = session.request();
    let next = fixture.accounts.finish(session, &list).await;
    assert_eq!(next, AccountNext::Choose);
    assert_eq!(fixture.active(), None, "Bob is not moved into");
    assert_eq!(fixture.take_notices()[1..], ["none active"]);
    // The switch is the front end's, and stands.
    let alice = account("alice", false).scope_account();
    assert!(session.activate(under_way, alice).await.is_ok());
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
    assert_eq!(next, AccountNext::Choose, "Alice is not moved into");
    assert_eq!(fixture.active(), None);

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
    fixture.add("bob");
    fixture.sign_out("alice").await.expect("sign out");
    // A switch that was under way when she was signed out.
    for stale in [alice.as_str(), "removed"] {
        fixture.activate(stale).await;
        {
            let _change = fixture.accounts.roster.change().await;
            fixture.list().await;
            assert_eq!(fixture.active().as_deref(), Some(stale));
        }
        fixture.take_notices();
        fixture.list().await;
        // Bob is the front end's to open.
        assert_eq!(fixture.active(), None);
        assert_eq!(
            fixture.take_notices(),
            ["2 accounts, 1 signed in", "none active"]
        );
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
    assert_eq!(gone.next, AccountNext::Choose);
    assert_eq!(fixture.active(), None, "Bob is the front end's to open");
    assert!(!fixture.record("alice").exists());
    assert!(
        !fixture
            .secrets
            .has_secret_for_account_id(&alice)
            .expect("look up")
    );

    let twice = fixture.remove(&alice).await.expect("remove again");
    assert!(twice.removed && twice.outcome.is_none());
    assert_eq!(twice.next, AccountNext::Choose);
    fixture.activate(&bob).await;

    // One that was signed out has nothing left to tell the network.
    fixture.sign_out("bob").await.expect("sign out");
    let gone = fixture.remove("bob").await.expect("remove");
    assert!(gone.removed && gone.outcome.is_none());
    assert_eq!(gone.next, AccountNext::Onboarding);
    assert!(fixture.list().await.accounts.is_empty());
    fixture.runtime.shut_down().await;
}

impl Fixture {
    fn preferences(&self) -> crate::notify::PreferencesStore {
        crate::notify::PreferencesStore::in_folder(self.app_data.path())
    }

    /// A chat of the account set to "mentions only", which this device keeps outside MDK.
    fn choose_mentions_only(&self, account_id_hex: &str) {
        self.preferences()
            .set_chat_mode(
                account_id_hex,
                "g1",
                crate::notify::ChatNotifyMode::MentionsOnly,
            )
            .expect("write the choice");
    }

    fn mode(&self, account_id_hex: &str) -> crate::notify::ChatNotifyMode {
        self.preferences()
            .snapshot()
            .stored_mode(account_id_hex, "g1")
    }

    fn has_secret(&self, account_id_hex: &str) -> bool {
        use marmot_account::AccountSecretStore as _;
        self.secrets
            .has_secret_for_account_id(account_id_hex)
            .expect("look up")
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn removing_here_only_works_offline_and_leaves_nothing_of_the_account_on_the_device() {
    use crate::notify::ChatNotifyMode;
    // The one relay is a closed port: nothing could be told.
    let fixture = Fixture::new(&[NOBODY]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    fixture.activate(&alice).await;
    fixture.choose_mentions_only(&alice);
    fixture.choose_mentions_only(&bob);
    let folder = fixture.app_data.path().join("Marmot/accounts/alice");
    assert!(folder.exists());
    fixture.take_notices();

    let Fixture {
        runtime, session, ..
    } = &fixture;
    let gone = fixture
        .accounts
        .remove_locally(runtime, session, "alice")
        .await
        .expect("remove");
    assert!(gone.removed && gone.outcome.is_none(), "nothing told");
    assert_eq!(gone.next, AccountNext::Choose, "bob is left to choose");
    assert!(!folder.exists(), "its folder, database and record");
    assert!(!fixture.has_secret(&alice));
    assert_eq!(fixture.mode(&alice), ChatNotifyMode::All);
    assert_eq!(
        fixture.mode(&bob),
        ChatNotifyMode::MentionsOnly,
        "others keep theirs"
    );
    assert_eq!(
        fixture.take_notices()[0],
        "removed alice",
        "the front end forgets its own keys"
    );
    assert!(fixture.has_secret(&bob));

    // Twice is no failure.
    let again = fixture
        .accounts
        .remove_locally(runtime, session, "alice")
        .await
        .expect("again");
    assert!(again.removed);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn deleting_a_profile_forgets_its_notification_choices_too() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    fixture.activate(&alice).await;
    fixture.choose_mentions_only(&alice);
    fixture.take_notices();
    assert!(fixture.remove("alice").await.expect("remove").removed);
    assert_eq!(fixture.mode(&alice), crate::notify::ChatNotifyMode::All);
    assert!(fixture.take_notices().contains(&"removed alice".to_owned()));
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn erasing_removes_every_account_offline_empties_the_storage_folder_and_starts_again() {
    use marmot_app::MARMOT_ROOT_RUNTIME_LOCK_FILE;
    let fixture = Fixture::new(&[NOBODY]).await;
    let alice = fixture.add("alice");
    let bob = fixture.add("bob");
    fixture.activate(&alice).await;
    fixture.sign_out("bob").await.expect("sign out");
    fixture.choose_mentions_only(&alice);
    let root = fixture.app_data.path().join("Marmot");
    std::fs::write(root.join("left-behind"), "x").expect("a file in the root");
    let lock = std::fs::metadata(root.join(MARMOT_ROOT_RUNTIME_LOCK_FILE)).expect("lock");
    let originals = crate::people::originals::OriginalPictures::in_folder(fixture.app_data.path());
    originals.keep(&alice, &original()).expect("kept");
    let names = crate::people::nicknames::Nicknames::in_folder(fixture.app_data.path());
    names.set(&alice, &bob, "Bobby").expect("kept");
    // One whose account is no longer listed: only the erase itself takes it.
    names.set(&"dd".repeat(32), &bob, "Bob").expect("kept");
    let hidden = crate::conversation::hidden::HiddenMessages::in_folder(fixture.app_data.path());
    hidden
        .hide(&alice, "c0ffee", &"ab".repeat(32))
        .expect("kept");
    let backups = crate::backup::Backups::in_folder(fixture.app_data.path());
    // One whose account is no longer listed, as above.
    backups.real_chat(&"dd".repeat(32), 1).expect("kept");
    fixture.take_notices();

    let next = fixture
        .accounts
        .erase(&fixture.runtime, &fixture.session)
        .await
        .expect("erase");
    assert_eq!(next, AccountNext::Onboarding);
    assert_eq!(fixture.active(), None);
    let notices = fixture.take_notices();
    for removed in ["removed alice", "removed bob"] {
        assert!(notices.contains(&removed.to_owned()), "{notices:?}");
    }
    assert_eq!(notices.last().map(String::as_str), Some("none active"));

    // Nothing of either account, nor anything else that was in the folder.
    assert!(!fixture.has_secret(&alice) && !fixture.has_secret(&bob));
    assert!(!root.join("left-behind").exists());
    assert!(originals.kept(&alice).is_none());
    let names_file = fixture
        .app_data
        .path()
        .join(crate::people::nicknames::FILE_NAME);
    assert!(!names_file.exists(), "nobody's name for anybody stays");
    let hidden_file = fixture
        .app_data
        .path()
        .join(crate::conversation::hidden::FILE_NAME);
    assert!(
        !hidden_file.exists(),
        "nor what anybody deleted for themselves"
    );
    let backups_file = fixture.app_data.path().join(crate::backup::FILE_NAME);
    assert!(!backups_file.exists(), "nor what is known of a backup");
    let records = std::fs::read_dir(root.join("accounts"))
        .map(|entries| entries.count())
        .unwrap_or(0);
    assert_eq!(records, 0);
    assert!(
        !fixture
            .app_data
            .path()
            .join(crate::notify::preferences::FILE_NAME)
            .exists()
    );
    // The lock file is the same one, so another process's lock still means something.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let after = std::fs::metadata(root.join(MARMOT_ROOT_RUNTIME_LOCK_FILE)).expect("lock");
        assert_eq!(after.ino(), lock.ino());
    }
    #[cfg(not(unix))]
    drop(lock);

    // The runtime runs again, empty, and takes a new account.
    assert_eq!(
        fixture.runtime.state().phase,
        crate::runtime::RuntimePhase::Running
    );
    assert!(fixture.list().await.accounts.is_empty());
    fixture.add("carol");
    assert_eq!(fixture.list().await.accounts.len(), 1);
    fixture.runtime.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_erasure_asked_for_while_the_runtime_is_closed_opens_it_first() {
    let fixture = Fixture::new(&[]).await;
    let alice = fixture.add("alice");
    fixture.runtime.suspend().await;
    let next = fixture
        .accounts
        .erase(&fixture.runtime, &fixture.session)
        .await
        .expect("erase");
    assert_eq!(next, AccountNext::Onboarding);
    assert!(!fixture.has_secret(&alice));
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
async fn an_unlinked_account_is_left_and_can_be_removed() {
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
async fn a_retry_starts_mdk_again_only_while_the_setup_is_unfinished() {
    let fixture = Fixture::new(&[NOBODY]).await;
    let created = fixture
        .accounts
        .create(&fixture.runtime, &fixture.session, None)
        .await
        .expect("create");
    let id = created.account.account_id_hex;
    let lease = fixture.runtime.lease().expect("lease");
    let before = setup_readiness(&lease, id.clone())
        .await
        .expect("readiness");
    assert!(
        matches!(
            before,
            AccountSetupReadiness::LocalReady | AccountSetupReadiness::Publishing
        ),
        "{before:?}"
    );
    assert!(resume_setup(&lease, id.clone()).await.expect("resume"));
    // A second start leaves the runtime and the account as they were: no new identity, no error.
    assert!(resume_setup(&lease, id.clone()).await.expect("again"));
    let after = setup_readiness(&lease, id.clone())
        .await
        .expect("readiness");
    assert_ne!(after, AccountSetupReadiness::NetworkReady);
    drop(lease);
    assert_eq!(fixture.list().await.accounts.len(), 1);
    assert_eq!(fixture.active(), Some(id));

    // An account whose setup is not waiting is not started again; an unknown one is an error.
    let alice = fixture.add("alice");
    let lease = fixture.runtime.lease().expect("lease");
    let readiness = setup_readiness(&lease, alice.clone())
        .await
        .expect("readiness");
    assert!(!matches!(
        readiness,
        AccountSetupReadiness::LocalReady | AccountSetupReadiness::Publishing
    ));
    assert!(!resume_setup(&lease, alice).await.expect("resume"));
    assert!(matches!(
        resume_setup(&lease, "nobody".to_owned()).await,
        Err(CommandError::UnknownAccount { .. })
    ));
    drop(lease);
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
        .login(&fixture.runtime, &fixture.session, nsec)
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
    // Twelve characters as a reader counts them: an emoji is one, however many code points it is made of.
    let family = "\u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467}";
    for short in ["a", "eleven char", &family.repeat(11)] {
        let refused = export(&alice, short).await.expect_err("refused");
        assert_eq!(
            serde_json::to_value(&refused).expect("JSON"),
            serde_json::json!({ "code": "PassphraseTooShort", "minimum": 12 })
        );
    }
    for long_enough in ["twelve chars", &family.repeat(12)] {
        let encrypted = export(&alice, long_enough).await.expect("export");
        assert!(encrypted.0.starts_with("ncryptsec1"));
    }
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
