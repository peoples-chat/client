// SPDX-License-Identifier: AGPL-3.0-only
//! A build without push, over a real runtime with no relay.

use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};

use marmot_account::AccountHome;
use tauri_plugin_notify::PermissionAnswer;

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
    let push = NoPush::new(owner.clone(), None);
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
    let _turn = crate::accounts::testing::TURN.lock().await;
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
    let push = NoPush::new(owner.clone(), None);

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

/// The system's question as a phone has it: what holds, what asking turns it into, and how often it was asked.
struct Phone {
    now: std::sync::Mutex<Permission>,
    /// What the user answers when the system asks.
    answers: Permission,
    asked: AtomicUsize,
    fails: bool,
}

impl Phone {
    fn new(now: Permission, answers: Permission) -> Self {
        Self {
            now: std::sync::Mutex::new(now),
            answers,
            asked: AtomicUsize::new(0),
            fails: false,
        }
    }

    fn asked(&self) -> usize {
        self.asked.load(Ordering::SeqCst)
    }
}

impl Asker for Phone {
    async fn permission(&self) -> Result<Option<Permission>, PushError> {
        Ok(Some(*self.now.lock().expect("permission")))
    }

    /// As both systems: the question is shown once, afterwards the answer stands.
    async fn request(&self) -> Result<Option<Permission>, PushError> {
        self.asked.fetch_add(1, Ordering::SeqCst);
        if self.fails {
            return Err(PushErrorCode::PushUnavailable.into());
        }
        let mut now = self.now.lock().expect("permission");
        if *now == Permission::NotDetermined {
            *now = self.answers;
        }
        Ok(Some(*now))
    }
}

/// Alice, with her local notifications on, over a running runtime.
struct Device {
    _turn: tokio::sync::MutexGuard<'static, ()>,
    _app_data: tempfile::TempDir,
    owner: AppRuntime,
    alice: String,
}

impl Device {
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
            testing::config(Vec::new(), secrets),
        ));
        owner.start().await.expect("start");
        Self {
            _turn: turn,
            _app_data: app_data,
            owner,
            alice,
        }
    }

    fn push(&self, phone: Phone) -> NoPush<Phone> {
        NoPush::with_asker(self.owner.clone(), phone)
    }
}

async fn local(push: &NoPush<impl Asker>, account: &str) -> bool {
    let settings = push.settings(account).await.expect("settings");
    settings.local_notifications_enabled
}

fn denied<T>(answer: Result<T, PushError>) {
    let Err(error) = answer else {
        panic!("an answer without the permission")
    };
    assert_eq!(
        serde_json::to_value(error).expect("serialise"),
        serde_json::json!({ "code": "permissionDenied" })
    );
}

#[test]
fn the_native_sides_answer_the_permission_in_these_words() {
    for (wire, permission) in [
        ("notDetermined", Permission::NotDetermined),
        ("denied", Permission::Denied),
        ("granted", Permission::Granted),
    ] {
        let answer: PermissionAnswer =
            serde_json::from_value(serde_json::json!({ "permission": wire })).expect("an answer");
        assert_eq!(answer.permission, permission);
    }
    let unknown = serde_json::json!({ "permission": "maybe" });
    assert!(serde_json::from_value::<PermissionAnswer>(unknown).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_status_says_what_the_system_says() {
    let device = Device::new().await;
    for (system, told) in [
        (
            Permission::NotDetermined,
            NotificationPermission::NotDetermined,
        ),
        (Permission::Denied, NotificationPermission::Denied),
        (Permission::Granted, NotificationPermission::Granted),
    ] {
        let push = device.push(Phone::new(system, Permission::Granted));
        let status = push.status().await.expect("status");
        assert_eq!(status.permission, told);
        assert!(status.unavailable.is_some(), "still no push");
        assert_eq!(push.asker.asked(), 0, "reading the status asks nothing");
    }
    device.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn turning_local_notifications_on_asks_first() {
    let device = Device::new().await;
    let alice = device.alice.as_str();

    // Allowed: the choice is written.
    let push = device.push(Phone::new(Permission::NotDetermined, Permission::Granted));
    push.set_local(alice, false).await.expect("off");
    assert_eq!(push.asker.asked(), 0, "turning off asks nothing");
    let on = push.set_local(alice, true).await.expect("on");
    assert!(on.local_notifications_enabled);
    assert_eq!(push.asker.asked(), 1);
    assert_eq!(
        push.status().await.expect("status").permission,
        NotificationPermission::Granted
    );

    // Refused when asked: the choice stays off, and the refusal is remembered as the system has it.
    let push = device.push(Phone::new(Permission::NotDetermined, Permission::Denied));
    push.set_local(alice, false).await.expect("off");
    denied(push.set_local(alice, true).await);
    assert!(!local(&push, alice).await);
    assert_eq!(
        push.status().await.expect("status").permission,
        NotificationPermission::Denied
    );

    // Refused before: the system shows nothing, and the answer is the same.
    denied(push.set_local(alice, true).await);
    assert_eq!(push.asker.asked(), 2);
    assert!(!local(&push, alice).await);

    // A question that fails changes nothing.
    let mut failing = Phone::new(Permission::NotDetermined, Permission::Granted);
    failing.fails = true;
    let push = device.push(failing);
    assert!(push.set_local(alice, true).await.is_err());
    assert!(!local(&push, alice).await);
    device.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_account_asks_and_follows_the_answer_once() {
    let device = Device::new().await;
    let alice = device.alice.as_str();

    // Refused: off, as White Noise.
    let push = device.push(Phone::new(Permission::NotDetermined, Permission::Denied));
    push.enable_by_default("alice").await;
    assert_eq!(push.asker.asked(), 1);
    assert!(!local(&push, alice).await);

    // The user allows them in the system's settings and turns them on and off here; the setup saying again that it is
    // done changes nothing.
    *push.asker.now.lock().expect("permission") = Permission::Granted;
    push.set_local(alice, true).await.expect("on");
    push.set_local(alice, false).await.expect("off");
    push.enable_by_default("alice").await;
    assert_eq!(push.asker.asked(), 2, "asked when turned on only");
    assert!(!local(&push, alice).await);

    // Allowed: on.
    let push = device.push(Phone::new(Permission::NotDetermined, Permission::Granted));
    push.enable_by_default("alice").await;
    assert_eq!(push.asker.asked(), 1);
    assert!(local(&push, alice).await);

    // An account that is not here: nothing but the question.
    push.enable_by_default("nobody").await;
    device.owner.shut_down().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_desktop_system_is_not_asked() {
    let device = Device::new().await;
    let alice = device.alice.as_str();
    let push = NoPush::new(device.owner.clone(), None);
    push.set_local(alice, false).await.expect("off");
    // Nothing to ask: the choice is written as it is.
    let on = push.set_local(alice, true).await.expect("on");
    assert!(on.local_notifications_enabled);
    push.set_local(alice, false).await.expect("off");
    push.enable_by_default("alice").await;
    assert!(
        !local(&push, alice).await,
        "a new account keeps what it has"
    );
    assert_eq!(
        push.status().await.expect("status").permission,
        NotificationPermission::NotDetermined
    );
    device.owner.shut_down().await;
}
