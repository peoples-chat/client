// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: tests of docs/device-linking-protocol.md sections 6.2 and 6.4 to 6.7, end to end.
//! Flow A between two installations of the app and a relay in this process: the new one shows a code, the old one
//! scans it, the user approves, the key moves, the new one signs in, and MDK's pairing links it with its emoji compared
//! by the devices. And the ways the user stops it.

use std::{
    sync::{Arc, Mutex},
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
        device::{CodeLinkEndReason, CodeLinkState, CodeLinks},
        qr::QrCode,
        schedule::EphemeralKey,
    },
    runtime::{
        AppRuntime, MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::{ScopeAccount, SessionState},
    subscriptions::SubscriptionRegistry,
};

/// One installation of the app.
struct Installation {
    _app_data: tempfile::TempDir,
    owner: AppRuntime,
    app: App<MockRuntime>,
    links: Arc<CodeLinks>,
    told: Arc<Mutex<Vec<CodeLinkState>>>,
}

impl Installation {
    async fn new(relay: &TestRelay) -> Self {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let config = testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let told: Arc<Mutex<Vec<CodeLinkState>>> = Arc::default();
        let telling = told.clone();
        let links = Arc::new(CodeLinks::new(Arc::new(move |state| {
            telling.lock().expect("told").push(state);
        })));
        let session = SessionState::new(SubscriptionRegistry::new(owner.subscribe()));
        let app = mock_builder()
            .manage(owner.clone())
            .manage(session)
            .manage(Accounts::new(Arc::new(|_| {})))
            .manage(LinkRequests::default())
            .manage(links.clone())
            .build(mock_context(noop_assets()))
            .expect("build");
        Self {
            _app_data: app_data,
            owner,
            app,
            links,
            told,
        }
    }

    /// Signed in, as a device that has used the account for a while, with a published profile when `profile` names one.
    async fn signed_in(
        relay: &TestRelay,
        nsec: &str,
        profile: Option<&str>,
    ) -> (Self, U64Text, ScopeAccount) {
        let installation = Self::new(relay).await;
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
                    account.account_ref.clone(),
                    serde_json::from_value(profile.clone()).expect("a profile"),
                    installation.app.state(),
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
            CodeLinkState::Linked { .. }
                | CodeLinkState::CompareCodes { .. }
                | CodeLinkState::Ended { .. }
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
