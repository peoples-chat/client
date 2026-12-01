// SPDX-License-Identifier: AGPL-3.0-only
//! A build without push, over a real runtime with no relay.

use std::sync::Arc;

use marmot_account::AccountHome;

use super::*;
use crate::{
    error::CommandError,
    runtime::{
        MarmotHost, RuntimeOwner, RuntimePhase,
        testing::{self, MemorySecretStore},
    },
};

fn unavailable<T: std::fmt::Debug>(answer: Result<T, PushError>) {
    let error = answer.expect_err("an answer without push");
    assert_eq!(
        serde_json::to_value(error).expect("serialise"),
        serde_json::json!({ "code": "pushUnavailable" })
    );
}

#[tokio::test]
async fn everything_about_push_answers_that_there_is_none() {
    // Nothing is opened, so none of these can have asked the runtime.
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        None,
        testing::config(Vec::new(), MemorySecretStore::default()),
    ));
    let push = NoPush::new(owner.clone());
    let status = push.status().await.expect("status");
    assert!(status.unavailable.is_some());
    assert!(!status.token_received && !status.token_failed);
    unavailable(push.set_native("alice", true).await);
    unavailable(push.set_native("alice", false).await);
    unavailable(push.registration("alice").await);
    unavailable(push.sync_now("alice").await);
    unavailable(push.request_token().await);
    unavailable(push.refresh_token().await);
    push.begin_exit("alice").await.finish(true).await;
    assert_ne!(owner.state().phase, RuntimePhase::Running);
}

#[tokio::test(flavor = "multi_thread")]
async fn local_notifications_are_still_a_choice() {
    let _turn = crate::accounts::tests::TURN.lock().await;
    let app_data = tempfile::tempdir().expect("temporary directory");
    let secrets = MemorySecretStore::default();
    let home = AccountHome::open_with_secret_store(
        app_data.path().join("Marmot"),
        Arc::new(secrets.clone()),
    );
    let alice = home.create_account("alice").expect("create").account_id_hex;
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(Vec::new(), secrets),
    ));
    owner.start().await.expect("start");
    let push = NoPush::new(owner.clone());

    let before = push.settings(&alice).await.expect("settings");
    assert_eq!(before.account_ref, "alice");
    assert!(before.local_notifications_enabled && !before.native_push_enabled);
    let off = push.set_local(&alice, false).await.expect("off");
    assert!(!off.local_notifications_enabled);
    assert!(matches!(
        push.settings("nobody").await,
        Err(PushError::Command(CommandError::UnknownAccount { .. }))
    ));

    // What the user asks for brings the runtime back.
    owner.suspend().await;
    let on = push.set_local("alice", true).await.expect("on");
    assert!(on.local_notifications_enabled && !on.native_push_enabled);
    owner.shut_down().await;
}
