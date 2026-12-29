// SPDX-License-Identifier: AGPL-3.0-only
//! The flow's calls over a real runtime. Its one relay is a closed port of this machine, so nothing public is contacted.

use std::sync::Arc;

use marmot_account::AccountHome;

use super::{
    super::{PushUnavailable, without_device},
    *,
};
use crate::runtime::{
    MarmotHost, RuntimeOwner, RuntimePhase,
    testing::{self, MemorySecretStore},
};

const NOBODY: &str = "ws://127.0.0.1:9";

struct Fixture {
    _turn: tokio::sync::MutexGuard<'static, ()>,
    _app_data: tempfile::TempDir,
    owner: AppRuntime,
    alice: String,
}

impl Fixture {
    async fn new() -> Self {
        let turn = crate::accounts::testing::TURN.lock().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let home = AccountHome::open_with_secret_store(
            app_data.path().join("Marmot"),
            Arc::new(secrets.clone()),
        );
        let alice = home.create_account("alice").expect("create").account_id_hex;
        let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(vec![NOBODY.to_owned()], secrets),
        ));
        owner.start().await.expect("start");
        Self {
            _turn: turn,
            _app_data: app_data,
            owner,
            alice,
        }
    }

    fn calls(&self) -> MarmotCalls {
        MarmotCalls::new(self.owner.clone())
    }
}

fn config() -> PushServerConfig {
    PushServerConfig {
        server_pubkey_hex: "73a4996bd18de19f6ac5f6ad42f5f2671eba6e5b739ea9695f07b00b0693fc04"
            .to_owned(),
        relay_hint: "wss://relay.example".to_owned(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_token_is_registered_changed_and_cleared() {
    let f = Fixture::new().await;
    let calls = f.calls();
    let before = calls.settings("alice").await.expect("settings");
    assert!(before.local_notifications_enabled && !before.native_push_enabled);
    let listed = calls.accounts().await.expect("accounts");
    assert_eq!((listed.len(), listed[0].account_ref.as_str()), (1, "alice"));

    let on = calls.set_native("alice", true).await.expect("on");
    assert!(on.native_push_enabled);
    assert!(calls.registration("alice").await.expect("read").is_none());
    let first = calls
        .upsert("alice", PushPlatform::Apns, &"ab".repeat(32), &config())
        .await
        .expect("register");
    assert_eq!(first.platform, PushPlatform::Apns);
    assert_eq!(first.relay_hint.as_deref(), Some("wss://relay.example"));
    let second = calls
        .upsert("alice", PushPlatform::Apns, &"cd".repeat(32), &config())
        .await
        .expect("register");
    assert_ne!(first.token_fingerprint, second.token_fingerprint);
    assert!(calls.registration("alice").await.expect("read").is_some());

    calls.clear("alice").await.expect("clear");
    assert!(calls.registration("alice").await.expect("read").is_none());
    let off = calls.set_native("alice", false).await.expect("off");
    assert!(!off.native_push_enabled);
    f.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn local_notifications_are_a_choice_of_their_own() {
    let f = Fixture::new().await;
    let calls = f.calls();
    let off = calls.set_local("alice", false).await.expect("off");
    assert!(!off.local_notifications_enabled);
    let read = calls.settings("alice").await.expect("settings");
    assert!(!read.local_notifications_enabled && !read.native_push_enabled);
    f.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_is_found_by_its_label_its_id_and_its_npub() {
    let f = Fixture::new().await;
    let calls = f.calls();
    let npub = marmot_app::npub_for_account_id(&f.alice).expect("npub");
    for account_ref in ["alice", f.alice.as_str(), npub.as_str()] {
        assert_eq!(calls.label(account_ref).await, Ok("alice".to_owned()));
    }
    assert!(matches!(
        calls.label("nobody").await,
        Err(PushError::Command(CommandError::UnknownAccount { .. }))
    ));
    let push = without_device(f.owner.clone());
    let settings = push.settings(&npub).await.expect("settings");
    assert_eq!(settings.account_ref, "alice");
    assert_eq!(push.registration(&f.alice).await, Ok(None));
    f.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_malformed_token_is_refused() {
    let f = Fixture::new().await;
    let calls = f.calls();
    calls.set_native("alice", true).await.expect("on");
    let refused = calls
        .upsert("alice", PushPlatform::Apns, "not hex", &config())
        .await;
    assert!(matches!(refused, Err(PushError::Command(_))), "{refused:?}");
    f.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn signing_out_through_the_flow_leaves_no_registration() {
    let f = Fixture::new().await;
    let push = without_device(f.owner.clone());
    let calls = f.calls();
    calls.set_native("alice", true).await.expect("on");
    calls
        .upsert("alice", PushPlatform::Apns, &"ab".repeat(32), &config())
        .await
        .expect("register");
    // Commands also take the id of an account.
    push.begin_exit(&f.alice).await.finish(false).await;
    assert!(calls.registration("alice").await.expect("read").is_none());
    let settings = calls.settings("alice").await.expect("settings");
    assert!(!settings.native_push_enabled);
    f.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_account_is_removed_only_when_a_strict_read_says_so() {
    let f = Fixture::new().await;
    let calls = f.calls();
    assert_eq!(calls.presence("alice").await, Presence::SignedIn);
    assert_eq!(calls.presence("nobody").await, Presence::Removed);
    f.owner.suspend().await;
    assert_eq!(calls.presence("alice").await, Presence::Unknown);
}

#[tokio::test(flavor = "multi_thread")]
async fn reads_do_not_bring_the_runtime_back_and_what_the_user_asks_for_does() {
    let f = Fixture::new().await;
    let calls = f.calls();
    f.owner.suspend().await;
    assert!(matches!(
        calls.settings("alice").await,
        Err(PushError::Runtime(_))
    ));
    assert_eq!(f.owner.state().phase, RuntimePhase::Suspended);
    drop(calls.for_user().await.expect("lease"));
    assert!(calls.settings("alice").await.is_ok());
    f.owner.shut_down().await;
}

#[tokio::test]
async fn a_system_without_the_plugin_has_no_push() {
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        None,
        testing::config(Vec::new(), MemorySecretStore::default()),
    ));
    let push = without_device(owner);
    let status = push.status().await.expect("status");
    assert_eq!(status.unavailable, Some(PushUnavailable::Unsupported));
    assert!(!status.token_received);
}
