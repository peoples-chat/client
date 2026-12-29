// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: tests of docs/device-linking-protocol.md sections 6.2 and 6.4 to 6.7, end to end.
//! Flow A between two installations of the app and a relay in this process: the new one shows a code, the old one
//! scans it, the user approves, the key moves, the new one signs in, and MDK's pairing links it with its emoji compared
//! by the devices. And the ways the user stops it.

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;
use nostr::prelude::{Keys, ToBech32};
use tauri::{
    App, Manager,
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use zeroize::Zeroizing;

use crate::{
    accounts::Accounts,
    commands::chats::command_tests::{TURN, relay::TestRelay},
    devices::requests::LinkRequests,
    ipc::U64Text,
    linking::{
        device::{CodeLinkEmoji, CodeLinkEndReason, CodeLinkState, CodeLinks},
        qr::QrCode,
        schedule::EphemeralKey,
    },
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::{ScopeAccount, SessionState},
};

/// One installation of the app.
struct Installation {
    _app_data: tempfile::TempDir,
    owner: AppRuntime,
    app: App<MockRuntime>,
    /// For the commands that are the core's. Its session is the one the app holds.
    core: pc_domain::Core,
    links: Arc<CodeLinks>,
    told: Arc<Mutex<Vec<CodeLinkState>>>,
    /// Runs on each state as the link tells it, before the link goes on.
    on_state: Hook,
}

type Hook = Arc<Mutex<Option<Box<dyn Fn(&CodeLinkState) + Send>>>>;

impl Installation {
    async fn new(relay: &TestRelay) -> Self {
        Self::with_rendezvous(relay, None).await
    }

    /// With `rendezvous` as the relay that carries a handover besides `relay`, as nos.lol does for the released app.
    async fn with_rendezvous(relay: &TestRelay, rendezvous: Option<&TestRelay>) -> Self {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let mut config =
            testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
        config.rendezvous_relays = rendezvous
            .map(|relay| vec![relay.url().to_owned()])
            .unwrap_or_default();
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let told: Arc<Mutex<Vec<CodeLinkState>>> = Arc::default();
        let telling = told.clone();
        let on_state: Hook = Arc::default();
        let hook = on_state.clone();
        let links = Arc::new(CodeLinks::new(Arc::new(move |state| {
            if let Some(hook) = hook.lock().expect("hook").as_ref() {
                hook(&state);
            }
            telling.lock().expect("told").push(state);
        })));
        let core = crate::commands::chats::command_tests::core(&owner);
        let app = mock_builder()
            .manage(owner.clone())
            .manage(core.session().clone())
            .manage(Accounts::new(Arc::new(|_| {})))
            .manage(LinkRequests::default())
            .manage(links.clone())
            .build(mock_context(noop_assets()))
            .expect("build");
        Self {
            _app_data: app_data,
            owner,
            app,
            core,
            links,
            told,
            on_state,
        }
    }

    fn core(&self) -> &pc_domain::Core {
        &self.core
    }

    /// Signed in, as a device that has used the account for a while, with a published profile when `profile` names one.
    async fn signed_in(
        relay: &TestRelay,
        nsec: &str,
        profile: Option<&str>,
    ) -> (Self, U64Text, ScopeAccount) {
        Self::signed_in_with_rendezvous(relay, None, nsec, profile).await
    }

    async fn signed_in_with_rendezvous(
        relay: &TestRelay,
        rendezvous: Option<&TestRelay>,
        nsec: &str,
        profile: Option<&str>,
    ) -> (Self, U64Text, ScopeAccount) {
        let installation = Self::with_rendezvous(relay, rendezvous).await;
        let relays = vec![TransportEndpoint(relay.url().to_owned())];
        let runtime = installation.owner.lease().expect("lease").runtime.clone();
        let setup = AccountSetupRequest {
            import_nsec: Some(Zeroizing::new(nsec.to_owned())),
            default_relays: relays.clone(),
            bootstrap_relays: relays.clone(),
            inbox_relays: relays,
            publish_missing_relay_lists: true,
            publish_initial_key_package: true,
            ..Default::default()
        };
        let account = runtime
            .create_or_import_account(setup)
            .await
            .expect("sign in")
            .account;
        let account = ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        };
        if let Some(name) = profile {
            let profile = serde_json::json!({ "name": name, "displayName": name });
            let publish = || {
                crate::commands::people::publish_user_profile(
                    installation.core(),
                    account.account_ref.clone(),
                    serde_json::from_value(profile.clone()).expect("a profile"),
                )
            };
            crate::commands::groups::command_tests::settled(publish)
                .await
                .expect("publish the profile");
        }
        let session = installation.app.state::<SessionState>();
        let scope = session.activate(session.request(), account.clone()).await;
        let scope = scope.expect("activate").id().wire();
        (installation, scope, account)
    }

    fn handle(&self) -> tauri::AppHandle<MockRuntime> {
        self.app.handle().clone()
    }

    /// Waits until the link is in a state `wanted` accepts, and answers it.
    async fn until(&self, what: &str, wanted: impl Fn(&CodeLinkState) -> bool) -> CodeLinkState {
        let wait = async {
            loop {
                let state = self.links.state();
                if wanted(&state) {
                    return state;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(120), wait)
            .await
            .unwrap_or_else(|_| panic!("{what} in time; now {:?}", self.links.state_name()))
    }

    async fn ended(&self) -> CodeLinkEndReason {
        match self
            .until("the end", |state| {
                matches!(state, CodeLinkState::Ended { .. })
            })
            .await
        {
            CodeLinkState::Ended { reason } => reason,
            _ => unreachable!(),
        }
    }

    async fn show(&self) -> String {
        let shown = self
            .links
            .show_code(self.handle(), "Anna's phone".into(), "iOS".into())
            .await;
        let CodeLinkState::ShowingCode { code, expires_at } = shown else {
            panic!("a code");
        };
        assert!(expires_at > 0);
        code
    }

    async fn accounts(&self) -> usize {
        let lease = self.owner.lease().expect("lease");
        crate::accounts::signed_in(&lease)
            .await
            .expect("accounts")
            .len()
    }
}

impl CodeLinks {
    /// The state's name only: the code is secret even in a failing test's output.
    fn state_name(&self) -> String {
        let value = serde_json::to_value(self.state()).expect("serialise");
        value["type"].as_str().unwrap_or_default().to_owned()
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_device_shows_a_code_the_old_one_scans_and_it_is_signed_in_and_linked() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, account) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let new = Installation::new(&relay).await;
    assert_eq!(new.accounts().await, 0);

    let code = new.show().await;
    assert!(code.starts_with("PCL1:"));
    let approve = old
        .links
        .scan_code(old.handle(), scope, code.clone())
        .await
        .expect("scan");
    assert_eq!(
        approve,
        CodeLinkState::Approve {
            device_name: "Anna's phone".into(),
            platform: "iOS".into(),
            account_id_hex: account.account_id_hex.clone(),
            join: false,
        }
    );
    new.until("waiting", |state| {
        matches!(state, CodeLinkState::WaitingForApproval)
    })
    .await;
    // Nothing moves before the approval; "Sign in as …?" is not an answer the old device can give.
    assert!(!old.links.answer_sign_in(true));
    assert!(old.links.approve());

    let confirm = new
        .until("Sign in as …?", |state| {
            matches!(state, CodeLinkState::ConfirmSignIn { .. })
        })
        .await;
    let CodeLinkState::ConfirmSignIn {
        account_id_hex,
        npub,
        ..
    } = confirm
    else {
        unreachable!()
    };
    assert_eq!(account_id_hex, account.account_id_hex);
    assert!(npub.starts_with("npub1"));
    // Nothing is stored before the yes.
    assert_eq!(new.accounts().await, 0);
    assert!(new.links.answer_sign_in(true));

    // The user checks nothing more: the devices compare MDK's emoji themselves.
    let linked = CodeLinkState::Linked {
        account_id_hex: account.account_id_hex.clone(),
    };
    let done = |state: &CodeLinkState| {
        matches!(
            state,
            CodeLinkState::Linked { .. } | CodeLinkState::Ended { .. }
        )
    };
    // No code is left in these states: their JSON can show in a failure.
    let json = |state: CodeLinkState| serde_json::to_value(state).expect("serialise");
    assert_eq!(json(new.until("linked", done).await), json(linked.clone()));
    assert_eq!(json(old.until("linked", done).await), json(linked));
    assert_eq!(new.accounts().await, 1);
    let lease = old.owner.lease().expect("lease");
    let devices = lease
        .runtime
        .linked_devices(&account.account_ref)
        .await
        .expect("devices");
    assert_eq!(devices.len(), 2);
    assert!(devices.iter().any(|device| device.label == "Anna's phone"));

    // What each screen went through, in order; the code never in a Debug output.
    let names = |told: &Mutex<Vec<CodeLinkState>>| -> Vec<String> {
        let told = told.lock().expect("told");
        let mut names: Vec<String> = Vec::new();
        for state in told.iter() {
            let name = serde_json::to_value(state).expect("serialise")["type"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            if names.last() != Some(&name) {
                names.push(name);
            }
            assert!(!format!("{state:?}").contains("PCL1"));
        }
        names
    };
    assert_eq!(
        names(&new.told),
        [
            "showingCode",
            "waitingForApproval",
            "confirmSignIn",
            "signingIn",
            "linking",
            "linked"
        ]
    );
    assert_eq!(
        names(&old.told),
        ["connecting", "approve", "sending", "linking", "linked"]
    );
    drop(lease);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn no_stop_on_the_new_device_and_cancel_on_the_old_one_share_nothing() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let new = Installation::new(&relay).await;

    // "No, stop" after the key arrived: it is not stored, and the old device hears it.
    let code = new.show().await;
    old.links
        .scan_code(old.handle(), scope, code)
        .await
        .expect("scan");
    assert!(old.links.approve());
    new.until("Sign in as …?", |state| {
        matches!(state, CodeLinkState::ConfirmSignIn { .. })
    })
    .await;
    assert!(new.links.answer_sign_in(false));
    assert_eq!(new.ended().await, CodeLinkEndReason::Declined);
    assert_eq!(old.ended().await, CodeLinkEndReason::CancelledElsewhere);
    assert_eq!(new.accounts().await, 0);

    // Cancel on the old device at the approval: the new one hears it, and no key moved.
    let code = new.show().await;
    let approve = old
        .links
        .scan_code(old.handle(), scope, code)
        .await
        .expect("scan");
    assert!(matches!(approve, CodeLinkState::Approve { .. }));
    assert!(old.links.cancel());
    assert_eq!(old.ended().await, CodeLinkEndReason::Cancelled);
    assert_eq!(new.ended().await, CodeLinkEndReason::CancelledElsewhere);
    assert_eq!(new.accounts().await, 0);

    // Cancel on the new device while its code is shown: it ends, and the code is no longer answered.
    let code = new.show().await;
    assert!(new.links.cancel());
    assert_eq!(new.ended().await, CodeLinkEndReason::Cancelled);
    let scanned = old
        .links
        .scan_code(old.handle(), scope, code)
        .await
        .expect("scan");
    assert_eq!(
        scanned,
        CodeLinkState::Ended {
            reason: CodeLinkEndReason::NoAnswer
        }
    );
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_device_whose_setup_needs_its_user_is_signed_in_and_not_linked_yet() {
    // The account never published a profile, so its setup asks the user for one: MDK links only a set-up account.
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, None).await;
    let new = Installation::new(&relay).await;
    let code = new.show().await;
    old.links
        .scan_code(old.handle(), scope, code)
        .await
        .expect("scan");
    assert!(old.links.approve());
    new.until("Sign in as …?", |state| {
        matches!(state, CodeLinkState::ConfirmSignIn { .. })
    })
    .await;
    assert!(new.links.answer_sign_in(true));
    assert_eq!(new.ended().await, CodeLinkEndReason::SetupNeeded);
    assert_eq!(old.ended().await, CodeLinkEndReason::LinkFailed);
    // Signed in with the key: the setup screens and then the devices page take it from here.
    assert_eq!(new.accounts().await, 1);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scan_that_is_not_a_new_devices_code_starts_nothing() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, None).await;
    let scan = |text: String| old.links.scan_code(old.handle(), scope, text);
    let ended = |reason| CodeLinkState::Ended { reason };
    // A key's QR code, a web address: not a linking code.
    assert_eq!(
        scan(nsec.clone()).await.expect("scan"),
        ended(CodeLinkEndReason::NotACode)
    );
    assert_eq!(
        scan("https://peoples.chat".into()).await.expect("scan"),
        ended(CodeLinkEndReason::NotACode)
    );
    assert_eq!(
        scan("PCL1:AAAA".into()).await.expect("scan"),
        ended(CodeLinkEndReason::DamagedCode)
    );
    // Another old device's code (flow B): two old devices.
    let other = QrCode::new(
        crate::linking::Role::Source,
        EphemeralKey::generate().public(),
        vec![],
    );
    assert_eq!(
        scan(other.encode().to_string()).await.expect("scan"),
        ended(CodeLinkEndReason::SameRole)
    );
    // None of these is a link, and none started one.
    assert_eq!(old.links.state(), CodeLinkState::Idle);
    // Another account's scope: closed.
    let closed = old
        .links
        .scan_code(old.handle(), U64Text(999), "x".into())
        .await;
    assert!(closed.is_err());
    old.owner.shut_down().await;
}

// ----- Flow B: the old device shows, the new device scans -----

impl Installation {
    /// Old device: shows its code for the account of `scope`.
    async fn show_source(&self, scope: U64Text) -> String {
        let shown = self
            .links
            .show_source_code(self.handle(), scope)
            .await
            .expect("show");
        let CodeLinkState::ShowingCode { code, expires_at } = shown else {
            panic!("a code, not {:?}", self.links.state_name());
        };
        assert!(expires_at > 0);
        code
    }

    /// New device: scans the old device's code; answers the three emoji it shows.
    async fn scan_source(&self, code: String) -> Vec<CodeLinkEmoji> {
        let scanned = self
            .links
            .scan_source_code(self.handle(), code, "Anna's laptop".into(), "macOS".into())
            .await;
        let CodeLinkState::CheckEmoji { emoji } = scanned else {
            panic!("the emoji, not {:?}", self.links.state_name());
        };
        emoji
    }

    /// Old device: the rows, once they are shown.
    async fn rows(&self) -> (String, Vec<Vec<CodeLinkEmoji>>) {
        match self
            .until("the rows", |state| {
                matches!(state, CodeLinkState::PickRow { .. })
            })
            .await
        {
            CodeLinkState::PickRow {
                device_name, rows, ..
            } => (device_name, rows),
            _ => unreachable!(),
        }
    }
}

fn names(told: &Mutex<Vec<CodeLinkState>>) -> Vec<String> {
    let told = told.lock().expect("told");
    let mut names: Vec<String> = Vec::new();
    for state in told.iter() {
        let name = serde_json::to_value(state).expect("serialise")["type"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        if names.last() != Some(&name) {
            names.push(name);
        }
        assert!(!format!("{state:?}").contains("PCL1"));
    }
    names
}

#[tokio::test(flavor = "multi_thread")]
async fn an_old_device_shows_a_code_the_new_one_scans_the_user_taps_its_emoji_and_it_is_linked() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, account) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let new = Installation::new(&relay).await;

    let code = old.show_source(scope).await;
    assert!(code.starts_with("PCL1:"));
    let emoji = new.scan_source(code).await;
    assert_eq!(emoji.len(), 3);
    assert!(
        emoji
            .iter()
            .all(|e| !e.emoji.is_empty() && !e.description.is_empty())
    );

    // 6.4: three rows; the new device's is one of them, and the decoys share no emoji with it.
    let (device_name, rows) = old.rows().await;
    assert_eq!(device_name, "Anna's laptop");
    assert_eq!(rows.len(), 3);
    assert_eq!(rows.iter().filter(|row| **row == emoji).count(), 1);
    for row in rows.iter().filter(|row| **row != emoji) {
        assert!(row.iter().all(|e| !emoji.contains(e)));
    }
    let right = rows.iter().position(|row| *row == emoji).expect("the row") as u32;
    // Nothing moves before the right row: approving straight away does nothing.
    assert!(!old.links.approve());
    assert_eq!(new.accounts().await, 0);
    assert_eq!(old.links.pick_row(Some(right)), Some(true));
    assert!(old.links.approve());

    new.until("Sign in as …?", |state| {
        matches!(state, CodeLinkState::ConfirmSignIn { .. })
    })
    .await;
    assert_eq!(new.accounts().await, 0);
    assert!(new.links.answer_sign_in(true));
    let done = |state: &CodeLinkState| {
        matches!(
            state,
            CodeLinkState::Linked { .. } | CodeLinkState::Ended { .. }
        )
    };
    let json = |state: CodeLinkState| serde_json::to_value(state).expect("serialise");
    let linked = json(CodeLinkState::Linked {
        account_id_hex: account.account_id_hex.clone(),
    });
    assert_eq!(json(new.until("linked", done).await), linked);
    assert_eq!(json(old.until("linked", done).await), linked);
    assert_eq!(new.accounts().await, 1);
    let lease = old.owner.lease().expect("lease");
    let devices = lease
        .runtime
        .linked_devices(&account.account_ref)
        .await
        .expect("devices");
    assert_eq!(devices.len(), 2);
    assert!(devices.iter().any(|device| device.label == "Anna's laptop"));
    drop(lease);

    assert_eq!(
        names(&new.told),
        [
            "connecting",
            "checkEmoji",
            "confirmSignIn",
            "signingIn",
            "linking",
            "linked"
        ]
    );
    assert_eq!(
        names(&old.told),
        [
            "showingCode",
            "connecting",
            "pickRow",
            "sending",
            "linking",
            "linked"
        ]
    );
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn another_row_or_none_of_these_stops_both_devices_and_shares_nothing() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let new = Installation::new(&relay).await;

    // A decoy row.
    let code = old.show_source(scope).await;
    let emoji = new.scan_source(code).await;
    let (_, rows) = old.rows().await;
    let wrong = rows.iter().position(|row| *row != emoji).expect("a decoy") as u32;
    assert_eq!(old.links.pick_row(Some(wrong)), Some(false));
    assert_eq!(old.ended().await, CodeLinkEndReason::NotMatched);
    assert_eq!(new.ended().await, CodeLinkEndReason::NotMatched);
    // The link is over: no approval, no second pick.
    assert!(!old.links.approve());
    assert_eq!(old.links.pick_row(Some(0)), None);

    // "None of these".
    let code = old.show_source(scope).await;
    new.scan_source(code).await;
    old.rows().await;
    assert_eq!(old.links.pick_row(None), Some(false));
    assert_eq!(old.ended().await, CodeLinkEndReason::NotMatched);
    assert_eq!(new.ended().await, CodeLinkEndReason::NotMatched);

    // A row out of range is not the right one either.
    let code = old.show_source(scope).await;
    new.scan_source(code).await;
    old.rows().await;
    assert_eq!(old.links.pick_row(Some(7)), Some(false));
    assert_eq!(new.ended().await, CodeLinkEndReason::NotMatched);

    // Cancel on the new device while it shows its emoji: the old device hears it.
    let code = old.show_source(scope).await;
    new.scan_source(code).await;
    old.rows().await;
    assert!(new.links.cancel());
    assert_eq!(new.ended().await, CodeLinkEndReason::Cancelled);
    assert_eq!(old.ended().await, CodeLinkEndReason::CancelledElsewhere);

    assert_eq!(new.accounts().await, 0);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_used_code_is_not_answered_again_and_the_wrong_kind_of_code_starts_nothing() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let new = Installation::new(&relay).await;
    let other = Installation::new(&relay).await;

    // The new device reads only an old device's code (6.1).
    let ended = |reason| CodeLinkState::Ended { reason };
    let scan = |text: &str| {
        new.links
            .scan_source_code(new.handle(), text.into(), "x".into(), "y".into())
    };
    assert_eq!(scan(&nsec).await, ended(CodeLinkEndReason::NotACode));
    assert_eq!(
        scan("PCL1:AAAA").await,
        ended(CodeLinkEndReason::DamagedCode)
    );
    let flow_a_code = other.show().await;
    assert_eq!(scan(&flow_a_code).await, ended(CodeLinkEndReason::SameRole));
    assert!(other.links.cancel());
    assert_eq!(new.links.state(), CodeLinkState::Idle);

    // A code is used up by the first scan: a second device that scans it later hears nothing, or ends the session as a
    // second answer (section 7). Either way it never gets the rows.
    let code = old.show_source(scope).await;
    new.scan_source(code.clone()).await;
    old.rows().await;
    let late = other
        .links
        .scan_source_code(other.handle(), code, "x".into(), "y".into())
        .await;
    assert!(
        matches!(
            late,
            CodeLinkState::Ended {
                reason: CodeLinkEndReason::NoAnswer
            }
        ),
        "{:?}",
        other.links.state_name()
    );
    // Its B1 came after the first: two answers before S2, so the old device ends the link.
    assert_eq!(old.ended().await, CodeLinkEndReason::TwoAnswers);
    assert_eq!(new.ended().await, CodeLinkEndReason::TwoAnswers);
    assert_eq!(new.accounts().await, 0);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
    other.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_old_device_shows_at_most_ten_codes_an_hour() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    for _ in 0..crate::linking::limits::SESSIONS_PER_HOUR {
        old.show_source(scope).await;
        assert!(old.links.cancel());
        old.ended().await;
    }
    let refused = old
        .links
        .show_source_code(old.handle(), scope)
        .await
        .expect("show");
    assert_eq!(
        refused,
        CodeLinkState::Ended {
            reason: CodeLinkEndReason::RateLimited
        }
    );
    old.owner.shut_down().await;
}

// ----- Relays that refuse the kind (#463) -----

/// The app's own relay refuses the handover's kind "blocked: …", as the White Noise relays and ours do; the rendezvous
/// relay carries it. The link completes, both ways of it on the rendezvous relay, the rest of it (MDK's pairing) on the
/// app's relay.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_completes_on_the_rendezvous_relay_when_the_apps_relay_refuses_the_kind() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    relay.refuse_kind(crate::linking::KIND);
    let rendezvous = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, account) =
        Installation::signed_in_with_rendezvous(&relay, Some(&rendezvous), &nsec, Some("Anna"))
            .await;
    let new = Installation::with_rendezvous(&relay, Some(&rendezvous)).await;

    let code = new.show().await;
    old.links
        .scan_code(old.handle(), scope, code)
        .await
        .expect("scan");
    old.until("approve", |state| {
        matches!(state, CodeLinkState::Approve { .. })
    })
    .await;
    assert!(old.links.approve());
    new.until("Sign in as …?", |state| {
        matches!(state, CodeLinkState::ConfirmSignIn { .. })
    })
    .await;
    assert!(new.links.answer_sign_in(true));
    let done = |state: &CodeLinkState| {
        matches!(
            state,
            CodeLinkState::Linked { .. } | CodeLinkState::Ended { .. }
        )
    };
    let linked = CodeLinkState::Linked {
        account_id_hex: account.account_id_hex.clone(),
    };
    let json = |state: CodeLinkState| serde_json::to_value(state).expect("serialise");
    assert_eq!(json(new.until("linked", done).await), json(linked.clone()));
    assert_eq!(json(old.until("linked", done).await), json(linked));
    assert_eq!(new.accounts().await, 1);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

/// No relay takes the kind: the old device says no relay would carry the link, not that the network is gone.
#[tokio::test(flavor = "multi_thread")]
async fn when_no_relay_carries_the_kind_the_link_ends_refused() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    relay.refuse_kind(crate::linking::KIND);
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let new = Installation::new(&relay).await;

    // The relay takes the subscription, so the new device shows its code; its answer is refused.
    let code = new.show().await;
    old.links
        .scan_code(old.handle(), scope, code)
        .await
        .expect("scan");
    assert_eq!(old.ended().await, CodeLinkEndReason::RelaysRefused);
    assert_eq!(new.accounts().await, 0);
    assert!(new.links.cancel());
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

/// No connection at all: the network.
#[tokio::test(flavor = "multi_thread")]
async fn without_a_connection_the_link_ends_unreachable() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, scope, _) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let code = QrCode::new(
        crate::linking::Role::Target,
        EphemeralKey::generate().public(),
        vec![],
    );
    relay.set_offline(true);
    old.links
        .scan_code(old.handle(), scope, code.encode().to_string())
        .await
        .expect("scan");
    assert_eq!(old.ended().await, CodeLinkEndReason::Unreachable);
    old.owner.shut_down().await;
}

// ----- A join (spike #474): the new device already signed in with the profile key -----

impl Installation {
    /// New device of a join: shows its code for the account of `scope`.
    async fn show_join(&self, scope: U64Text) -> String {
        let shown = self
            .links
            .show_join_code(self.handle(), scope, "Anna's phone".into(), "iOS".into())
            .await
            .expect("show");
        let CodeLinkState::ShowingCode { code, .. } = shown else {
            panic!("a code, not {:?}", self.links.state_name());
        };
        code
    }

    async fn devices(&self, account: &ScopeAccount) -> usize {
        let lease = self.owner.lease().expect("lease");
        lease
            .runtime
            .linked_devices(&account.account_ref)
            .await
            .expect("devices")
            .len()
    }
}

/// Linked, or an end, on both devices; with the state's JSON, which holds no code.
async fn both_done(
    new: &Installation,
    old: &Installation,
) -> (serde_json::Value, serde_json::Value) {
    let done = |state: &CodeLinkState| {
        matches!(
            state,
            CodeLinkState::Linked { .. } | CodeLinkState::Ended { .. }
        )
    };
    let json = |state: CodeLinkState| serde_json::to_value(state).expect("serialise");
    (
        json(new.until("the new device's end", done).await),
        json(old.until("the old device's end", done).await),
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_signed_in_with_the_key_shows_a_code_the_old_one_scans_and_it_is_linked_without_the_key()
 {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, old_scope, account) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let (new, new_scope, _) = Installation::signed_in(&relay, &nsec, None).await;
    // A device group of its own: no other device linked yet.
    assert_eq!(old.devices(&account).await, 0);

    let code = new.show_join(new_scope).await;
    let approve = old
        .links
        .scan_code(old.handle(), old_scope, code)
        .await
        .expect("scan");
    // The approval says it is a join: no key leaves this device.
    assert_eq!(
        approve,
        CodeLinkState::Approve {
            device_name: "Anna's phone".into(),
            platform: "iOS".into(),
            account_id_hex: account.account_id_hex.clone(),
            join: true,
        }
    );
    new.until("waiting", |state| {
        matches!(state, CodeLinkState::WaitingForApproval)
    })
    .await;
    // Nothing is linked, and the new device asks nothing of MDK, before the approval.
    let lease = new.owner.lease().expect("lease");
    let snapshot = lease
        .runtime
        .device_link_snapshot(&account.account_ref)
        .await
        .expect("snapshot");
    drop(lease);
    assert!(!matches!(
        snapshot.new_device,
        Some(marmot_app::NewDeviceLinkState::Comparing { .. })
    ));
    assert!(old.links.approve());

    let linked = serde_json::to_value(CodeLinkState::Linked {
        account_id_hex: account.account_id_hex.clone(),
    })
    .expect("serialise");
    assert_eq!(both_done(&new, &old).await, (linked.clone(), linked));
    assert_eq!(old.devices(&account).await, 2);
    // The profile key was never read on the old device: nothing revealed, nothing to mark as handled insecurely.
    assert_eq!(old.links.key_reads(), 0);
    // No "Sign in as …?" and no emoji screen on the new device.
    assert_eq!(
        names(&new.told),
        ["showingCode", "waitingForApproval", "linking", "linked"]
    );
    assert_eq!(
        names(&old.told),
        ["connecting", "approve", "linking", "linked"]
    );
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_old_device_shows_a_code_a_device_signed_in_with_the_key_scans_and_it_is_linked_without_the_key()
 {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, old_scope, account) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let (new, new_scope, _) = Installation::signed_in(&relay, &nsec, None).await;

    let code = old.show_source(old_scope).await;
    let scanned = new
        .links
        .scan_join_code(
            new.handle(),
            new_scope,
            code,
            "Anna's laptop".into(),
            "macOS".into(),
        )
        .await
        .expect("scan");
    let CodeLinkState::CheckEmoji { emoji } = scanned else {
        panic!("the emoji, not {:?}", new.links.state_name());
    };
    // Flow B's rows stay (spike #474, question 2), and the old device knows it is a join.
    let rows = old
        .until("the rows", |state| {
            matches!(state, CodeLinkState::PickRow { .. })
        })
        .await;
    let CodeLinkState::PickRow { rows, join, .. } = rows else {
        unreachable!()
    };
    assert!(join);
    let right = rows.iter().position(|row| *row == emoji).expect("the row") as u32;
    assert!(!old.links.approve());
    assert_eq!(old.links.pick_row(Some(right)), Some(true));
    assert!(old.links.approve());

    let linked = serde_json::to_value(CodeLinkState::Linked {
        account_id_hex: account.account_id_hex.clone(),
    })
    .expect("serialise");
    assert_eq!(both_done(&new, &old).await, (linked.clone(), linked));
    assert_eq!(old.devices(&account).await, 2);
    assert_eq!(old.links.key_reads(), 0);
    assert_eq!(
        names(&new.told),
        ["connecting", "checkEmoji", "linking", "linked"]
    );
    assert_eq!(
        names(&old.told),
        ["showingCode", "connecting", "pickRow", "linking", "linked"]
    );
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_signed_in_to_another_profile_is_told_so_on_both_devices() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let other = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, old_scope, account) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let (new, new_scope, _) = Installation::signed_in(&relay, &other, None).await;

    // Flow A: the old device scans, reads S6, and stops before its user is asked.
    let code = new.show_join(new_scope).await;
    let scanned = old
        .links
        .scan_code(old.handle(), old_scope, code)
        .await
        .expect("scan");
    assert_eq!(
        scanned,
        CodeLinkState::Ended {
            reason: CodeLinkEndReason::OtherProfile
        }
    );
    assert_eq!(new.ended().await, CodeLinkEndReason::OtherProfile);

    // Flow B: the same, before the rows.
    let code = old.show_source(old_scope).await;
    new.links
        .scan_join_code(new.handle(), new_scope, code, "x".into(), "y".into())
        .await
        .expect("scan");
    assert_eq!(old.ended().await, CodeLinkEndReason::OtherProfile);
    assert_eq!(new.ended().await, CodeLinkEndReason::OtherProfile);
    assert!(!names(&old.told).contains(&"pickRow".to_owned()));

    assert_eq!(old.devices(&account).await, 0);
    assert_eq!(old.links.key_reads(), 0);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
}

/// Someone else holds the profile key and runs it on a device of their own, which answers whatever asks and links it at
/// once (spike #474, section 4); the old device's MDK pauses as it says go, so the attacker answers the new device's
/// first request first. Which device wins the requests after that is MDK's race (`link_step_tests.rs` drives it
/// exactly). Whatever happens, the new device never joins the attacker's group and nobody compares emoji: it is
/// linked to the user's own group, or both devices end "answered elsewhere" or "not verified" with nothing linked and
/// no request of the new device left live.
#[tokio::test(flavor = "multi_thread")]
async fn an_attacker_with_the_key_who_answers_first_never_gets_the_new_device() {
    let _turn = TURN.lock().await;
    let relay = TestRelay::start().await;
    let nsec = Keys::generate().secret_key().to_bech32().expect("nsec");
    let (old, old_scope, account) = Installation::signed_in(&relay, &nsec, Some("Anna")).await;
    let (new, new_scope, _) = Installation::signed_in(&relay, &nsec, None).await;
    let (attacker, _, _) = Installation::signed_in(&relay, &nsec, None).await;

    // The old device's MDK pauses as it says go, so that the attacker's answers the request first.
    let pausing = old.owner.clone();
    let paused = Arc::new(AtomicBool::new(false));
    let once = paused.clone();
    *old.on_state.lock().expect("hook") = Some(Box::new(move |state| {
        if matches!(state, CodeLinkState::Linking { .. }) && !once.swap(true, Ordering::SeqCst) {
            tokio::spawn(pausing.suspend());
        }
    }));
    // The attacker's device links whatever asks, at once.
    let stop = Arc::new(AtomicBool::new(false));
    let attacking = {
        let lease = attacker.owner.lease().expect("lease");
        let runtime = lease.runtime.clone();
        let account_ref = account.account_ref.clone();
        let stop = stop.clone();
        tokio::spawn(async move {
            let mut answered = false;
            while !stop.load(Ordering::SeqCst) {
                if let Ok(snapshot) = runtime.device_link_snapshot(&account_ref).await {
                    for prompt in snapshot.prompts {
                        if matches!(
                            prompt.state,
                            marmot_app::DeviceLinkPromptState::Comparing { .. }
                        ) {
                            let choices = marmot_app::DeviceLinkChoices::new("Mallory");
                            let _ = runtime
                                .link_device(&account_ref, &prompt.prompt_id, choices)
                                .await;
                            answered = true;
                        }
                    }
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            answered
        })
    };

    let code = new.show_join(new_scope).await;
    old.links
        .scan_code(old.handle(), old_scope, code)
        .await
        .expect("scan");
    assert!(old.links.approve());
    // Once the attacker has answered, the old device's MDK runs again.
    let resumed =
        async {
            loop {
                let lease = attacker.owner.lease().expect("lease");
                let snapshot = lease
                    .runtime
                    .device_link_snapshot(&account.account_ref)
                    .await
                    .expect("snapshot");
                if snapshot.prompts.iter().any(|prompt| {
                    !matches!(prompt.state, marmot_app::DeviceLinkPromptState::Preparing)
                }) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            old.owner.resume().await.expect("resume");
        };
    tokio::time::timeout(Duration::from_secs(120), resumed)
        .await
        .expect("the attacker answered");
    assert!(paused.load(Ordering::SeqCst));

    let (new_end, old_end) = both_done(&new, &old).await;
    stop.store(true, Ordering::SeqCst);
    assert!(
        attacking.await.expect("the attacker"),
        "the attacker answered"
    );
    // The attacker's group never got the new device.
    assert_eq!(attacker.devices(&account).await, 0);
    let linked = serde_json::to_value(CodeLinkState::Linked {
        account_id_hex: account.account_id_hex.clone(),
    })
    .expect("serialise");
    if new_end == linked {
        // The old device won a later request: linked to the user's own group, on both devices.
        assert_eq!(old_end, linked);
        assert_eq!(old.devices(&account).await, 2);
    } else {
        let ended =
            |reason| serde_json::to_value(CodeLinkState::Ended { reason }).expect("serialise");
        assert!(
            [
                CodeLinkEndReason::AnsweredElsewhere,
                CodeLinkEndReason::NotVerified
            ]
            .into_iter()
            .any(|reason| new_end == ended(reason)),
            "{new_end}"
        );
        assert_eq!(new_end, old_end);
        assert_eq!(old.devices(&account).await, 0);
        let lease = new.owner.lease().expect("lease");
        let snapshot = lease
            .runtime
            .device_link_snapshot(&account.account_ref)
            .await
            .expect("snapshot");
        drop(lease);
        assert!(
            !matches!(
                snapshot.new_device,
                Some(
                    marmot_app::NewDeviceLinkState::Joining
                        | marmot_app::NewDeviceLinkState::Linked
                        | marmot_app::NewDeviceLinkState::WaitingForOtherDevice
                        | marmot_app::NewDeviceLinkState::WaitingForAnswer
                        | marmot_app::NewDeviceLinkState::Comparing { .. }
                )
            ),
            "{:?}",
            snapshot.new_device
        );
    }
    // Never an emoji screen on the new device.
    let states = names(&new.told);
    assert_eq!(
        states[..3],
        ["showingCode", "waitingForApproval", "linking"]
    );
    assert_eq!(states.len(), 4);
    assert_eq!(old.links.key_reads(), 0);
    old.owner.shut_down().await;
    new.owner.shut_down().await;
    attacker.owner.shut_down().await;
}
