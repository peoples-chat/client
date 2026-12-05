// SPDX-License-Identifier: AGPL-3.0-only
// Partly translated from whitenoise-ios/whitenoise-iosTests/NativePushEnableCoordinatorTests.swift,
// NativePushDisableCoordinatorTests.swift, NativePushRegistrationPolicyTests.swift and AppNotificationsRefreshTests.swift
//! The flow over a fake device and a fake runtime. Time is paused, so the time limits cost nothing.

use std::collections::BTreeMap;

use tokio::sync::Notify as Signal;

use super::*;
use crate::{error::CommandError, runtime::RuntimeErrorCode};

struct FakeDevice {
    status: Mutex<DeviceStatus>,
    grants: AtomicBool,
    log: Arc<Mutex<Vec<String>>>,
    /// What `register` is answered with.
    answer: Mutex<Option<DeviceEvent>>,
    flow: Mutex<Option<PushFlow<FakeDevice, FakeCalls>>>,
}

impl Device for FakeDevice {
    async fn status(&self) -> Result<DeviceStatus, PushError> {
        Ok(*self.status.lock().expect("status"))
    }

    async fn request_permission(&self) -> Result<bool, PushError> {
        self.log.lock().expect("log").push("ask".to_owned());
        let granted = self.grants.load(Ordering::SeqCst);
        self.status.lock().expect("status").permission = if granted {
            Permission::Granted
        } else {
            Permission::Denied
        };
        Ok(granted)
    }

    async fn register(&self) -> Result<(), PushError> {
        self.log.lock().expect("log").push("register".to_owned());
        let answer = self.answer.lock().expect("answer").clone();
        let flow = self.flow.lock().expect("flow").clone();
        if let (Some(answer), Some(flow)) = (answer, flow) {
            flow.device_event(answer);
        }
        Ok(())
    }

    async fn set_auto_init(&self, enabled: bool) -> Result<(), PushError> {
        let entry = format!("auto-init {enabled}");
        self.log.lock().expect("log").push(entry);
        Ok(())
    }
}

#[derive(Clone, Copy, Default)]
struct FakeAccount {
    local: bool,
    native: bool,
    signed_out: bool,
    registered: bool,
}

struct FakeCalls {
    accounts: Mutex<BTreeMap<String, FakeAccount>>,
    log: Arc<Mutex<Vec<String>>>,
    /// Calls that fail, such as "upsert a".
    failing: Mutex<BTreeMap<String, PushError>>,
    running: AtomicBool,
    /// Upserts wait here when it is set.
    gate: Mutex<Option<Arc<Signal>>>,
    upserts: AtomicUsize,
    most_at_once: AtomicUsize,
    at_once: AtomicUsize,
}

impl FakeCalls {
    fn call(&self, entry: String) -> Result<(), PushError> {
        self.log.lock().expect("log").push(entry.clone());
        if !self.running.load(Ordering::SeqCst) {
            return Err(RuntimeErrorCode::RuntimeUnavailable.into());
        }
        match self.failing.lock().expect("failing").get(&entry) {
            Some(error) => Err(error.clone()),
            None => Ok(()),
        }
    }

    fn change(
        &self,
        account: &str,
        change: impl FnOnce(&mut FakeAccount),
    ) -> Result<NotificationSettings, PushError> {
        let mut accounts = self.accounts.lock().expect("accounts");
        let found = accounts
            .get_mut(account)
            .ok_or_else(|| CommandError::UnknownAccount {
                account_ref: account.to_owned(),
            })?;
        change(found);
        Ok(NotificationSettings {
            account_ref: account.to_owned(),
            account_id_hex: String::new(),
            local_notifications_enabled: found.local,
            native_push_enabled: found.native,
        })
    }

    fn account(&self, account: &str) -> FakeAccount {
        self.accounts.lock().expect("accounts")[account]
    }
}

impl Calls for FakeCalls {
    type Lease = ();

    async fn for_user(&self) -> Result<(), PushError> {
        self.running.store(true, Ordering::SeqCst);
        Ok(())
    }

    async fn label(&self, account_ref: &str) -> Result<String, PushError> {
        let label = account_ref.trim_start_matches("id-of-");
        self.change(label, |_| {})?;
        Ok(label.to_owned())
    }

    async fn accounts(&self) -> Result<Vec<ListedAccount>, PushError> {
        if !self.running.load(Ordering::SeqCst) {
            return Err(RuntimeErrorCode::RuntimeUnavailable.into());
        }
        let accounts = self.accounts.lock().expect("accounts");
        Ok(accounts
            .iter()
            .map(|(account_ref, account)| ListedAccount {
                account_ref: account_ref.clone(),
                signed_out: account.signed_out,
            })
            .collect())
    }

    async fn presence(&self, account: &str) -> Presence {
        if !self.running.load(Ordering::SeqCst) {
            return Presence::Unknown;
        }
        match self.accounts.lock().expect("accounts").get(account) {
            Some(account) if account.signed_out => Presence::SignedOut,
            Some(_) => Presence::SignedIn,
            None => Presence::Removed,
        }
    }

    async fn settings(&self, account: &str) -> Result<NotificationSettings, PushError> {
        if !self.running.load(Ordering::SeqCst) {
            return Err(RuntimeErrorCode::RuntimeUnavailable.into());
        }
        self.change(account, |_| {})
    }

    async fn set_local(
        &self,
        account: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        self.call(format!("local {account} {enabled}"))?;
        self.change(account, |account| account.local = enabled)
    }

    async fn set_native(
        &self,
        account: &str,
        enabled: bool,
    ) -> Result<NotificationSettings, PushError> {
        self.call(format!("native {account} {enabled}"))?;
        self.change(account, |account| account.native = enabled)
    }

    async fn registration(&self, account: &str) -> Result<Option<PushRegistration>, PushError> {
        let registered = self.account(account).registered;
        Ok(registered.then(|| registration(account, PushPlatform::Apns, "relay")))
    }

    async fn upsert(
        &self,
        account: &str,
        platform: PushPlatform,
        token: &str,
        config: &PushServerConfig,
    ) -> Result<PushRegistration, PushError> {
        self.upserts.fetch_add(1, Ordering::SeqCst);
        let now = self.at_once.fetch_add(1, Ordering::SeqCst) + 1;
        self.most_at_once.fetch_max(now, Ordering::SeqCst);
        let gate = self.gate.lock().expect("gate").clone();
        if let Some(gate) = gate {
            gate.notified().await;
        }
        self.at_once.fetch_sub(1, Ordering::SeqCst);
        self.call(format!("upsert {account} {token}"))?;
        self.change(account, |account| account.registered = true)?;
        Ok(registration(account, platform, &config.relay_hint))
    }

    async fn clear(&self, account: &str) -> Result<(), PushError> {
        self.call(format!("clear {account}"))?;
        self.change(account, |account| account.registered = false)?;
        Ok(())
    }

    async fn catch_up(&self) -> Result<(), PushError> {
        self.call("catch up".to_owned())
    }
}

fn registration(account: &str, platform: PushPlatform, relay: &str) -> PushRegistration {
    PushRegistration {
        account_ref: account.to_owned(),
        account_id_hex: String::new(),
        platform,
        token_fingerprint: "fingerprint".to_owned(),
        server_pubkey_hex: "ab".repeat(32),
        relay_hint: Some(relay.to_owned()),
        created_at_ms: 1,
        updated_at_ms: 1,
        last_shared_at_ms: None,
    }
}

struct Fixture {
    flow: PushFlow<FakeDevice, FakeCalls>,
    log: Arc<Mutex<Vec<String>>>,
    notices: Arc<Mutex<Vec<Notice>>>,
    dir: tempfile::TempDir,
}

const ON: FakeAccount = FakeAccount {
    local: true,
    native: true,
    signed_out: false,
    registered: false,
};
const OFF: FakeAccount = FakeAccount {
    native: false,
    ..ON
};

impl Fixture {
    fn new(platform: PushPlatform, accounts: &[(&str, FakeAccount)]) -> Self {
        Self::build(platform, accounts, true)
    }

    fn unconfigured(accounts: &[(&str, FakeAccount)]) -> Self {
        Self::build(PushPlatform::Apns, accounts, false)
    }

    fn build(platform: PushPlatform, accounts: &[(&str, FakeAccount)], configured: bool) -> Self {
        let dir = tempfile::tempdir().expect("temporary directory");
        let log: Arc<Mutex<Vec<String>>> = Arc::default();
        let notices: Arc<Mutex<Vec<Notice>>> = Arc::default();
        let noticed = notices.clone();
        let device = FakeDevice {
            status: Mutex::new(DeviceStatus {
                permission: Permission::Granted,
                unavailable: None,
            }),
            grants: AtomicBool::new(true),
            log: log.clone(),
            answer: Mutex::new(None),
            flow: Mutex::new(None),
        };
        let calls = FakeCalls {
            accounts: Mutex::new(
                accounts
                    .iter()
                    .map(|(label, account)| ((*label).to_owned(), *account))
                    .collect(),
            ),
            log: log.clone(),
            failing: Mutex::default(),
            running: AtomicBool::new(true),
            gate: Mutex::default(),
            upserts: AtomicUsize::new(0),
            most_at_once: AtomicUsize::new(0),
            at_once: AtomicUsize::new(0),
        };
        let config = configured.then(|| PushServerConfig {
            server_pubkey_hex: "ab".repeat(32),
            relay_hint: "wss://relay.example".to_owned(),
        });
        let flow = PushFlow::new(
            device,
            calls,
            platform,
            config,
            RestoreIntents::open(Some(dir.path().join(super::super::restore::FILE))),
            Arc::new(move |notice| noticed.lock().expect("notices").push(notice)),
        );
        *flow.device().flow.lock().expect("flow") = Some(flow.clone());
        Self {
            flow,
            log,
            notices,
            dir,
        }
    }

    fn fail(&self, call: &str) {
        let failing = &self.flow.calls().failing;
        let error = PushError::Command(CommandError::RuntimeBusy);
        failing
            .lock()
            .expect("failing")
            .insert(call.to_owned(), error);
    }

    fn mend(&self) {
        self.flow.calls().failing.lock().expect("failing").clear();
    }

    fn token(&self, token: &str) {
        self.flow.device_event(DeviceEvent::Token {
            token: token.to_owned(),
        });
    }

    fn answers(&self, event: DeviceEvent) {
        *self.flow.device().answer.lock().expect("answer") = Some(event);
    }

    fn device(&self, change: impl FnOnce(&mut DeviceStatus)) {
        change(&mut self.flow.device().status.lock().expect("status"));
    }

    /// What was called since the last time, once nothing is left to do.
    async fn log(&self) -> Vec<String> {
        settle().await;
        std::mem::take(&mut self.log.lock().expect("log"))
    }

    fn failures(&self) -> usize {
        let notices = self.notices.lock().expect("notices");
        notices
            .iter()
            .filter(|notice| **notice == Notice::RegistrationFailed)
            .count()
    }

    fn account(&self, account: &str) -> FakeAccount {
        self.flow.calls().account(account)
    }
}

/// Lets the spawned work run to where it waits.
async fn settle() {
    for _ in 0..200 {
        tokio::task::yield_now().await;
    }
}

fn busy() -> PushError {
    CommandError::RuntimeBusy.into()
}

fn code<T: std::fmt::Debug>(result: Result<T, PushError>) -> PushErrorCode {
    match result {
        Err(PushError::Push(failure)) => failure.code,
        other => panic!("{other:?}"),
    }
}

fn listed(accounts: &[(&str, bool)]) -> Vec<ListedAccount> {
    accounts
        .iter()
        .map(|(account_ref, signed_out)| ListedAccount {
            account_ref: (*account_ref).to_owned(),
            signed_out: *signed_out,
        })
        .collect()
}

fn names(accounts: &[&str]) -> Vec<ListedAccount> {
    let signed_in: Vec<_> = accounts.iter().map(|account| (*account, false)).collect();
    listed(&signed_in)
}

#[tokio::test(start_paused = true)]
async fn every_account_that_wants_push_is_registered_when_the_token_comes() {
    let signed_out = FakeAccount {
        signed_out: true,
        ..ON
    };
    let f = Fixture::new(
        PushPlatform::Apns,
        &[("a", ON), ("b", OFF), ("c", ON), ("d", signed_out)],
    );
    f.flow.schedule();
    assert_eq!(f.log().await, ["register"]);
    f.token("01");
    assert_eq!(f.log().await, ["upsert a 01", "upsert c 01"]);
    f.token("02");
    assert_eq!(f.log().await, ["upsert a 02", "upsert c 02"]);
}

#[tokio::test(start_paused = true)]
async fn no_token_is_asked_for_when_nobody_wants_push_or_the_user_said_no() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.flow.schedule();
    assert!(f.log().await.is_empty());
    for permission in [Permission::Denied, Permission::NotDetermined] {
        let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
        f.device(|device| device.permission = permission);
        f.flow.schedule();
        assert!(f.log().await.is_empty());
    }
}

#[tokio::test(start_paused = true)]
async fn without_a_push_server_nothing_happens() {
    let f = Fixture::unconfigured(&[("a", ON), ("b", OFF)]);
    f.flow.accounts_changed(names(&["a"])).await;
    f.flow.accounts_changed(names(&["a", "b"])).await;
    f.flow.schedule();
    f.token("01");
    assert!(f.log().await.is_empty());
    let status = f.flow.status().await.expect("status");
    assert_eq!(status.unavailable, Some(PushUnavailable::NotConfigured));
    assert_eq!(
        code(f.flow.set_native("b", true).await),
        PushErrorCode::PushNotConfigured
    );
    assert_eq!(
        code(f.flow.sync_now("a").await),
        PushErrorCode::PushNotConfigured
    );
    assert!(f.log().await.is_empty());
    // It can still be turned off.
    let settings = f.flow.set_native("a", false).await.expect("off");
    assert!(!settings.native_push_enabled);
}

#[tokio::test(start_paused = true)]
async fn a_failing_account_does_not_stop_the_others_and_is_told_once() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON), ("b", ON)]);
    f.fail("upsert a 01");
    f.token("01");
    assert_eq!(f.log().await, ["upsert a 01", "upsert b 01"]);
    assert_eq!(f.failures(), 1);
    f.flow.schedule();
    f.log().await;
    assert_eq!(f.failures(), 1);
    f.mend();
    f.flow.schedule();
    f.log().await;
    f.fail("upsert b 01");
    f.flow.schedule();
    f.log().await;
    assert_eq!(f.failures(), 2);
}

#[tokio::test(start_paused = true)]
async fn a_closed_runtime_is_no_failure_and_is_not_brought_back() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.flow.calls().running.store(false, Ordering::SeqCst);
    f.token("01");
    assert!(f.log().await.is_empty());
    assert!(!f.flow.calls().running.load(Ordering::SeqCst));
    assert_eq!(f.failures(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_newer_sync_waits_for_the_older_one_which_stops_before_its_next_account() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON), ("b", ON)]);
    let gate = Arc::new(Signal::new());
    *f.flow.calls().gate.lock().expect("gate") = Some(gate.clone());
    f.token("01");
    settle().await;
    f.token("02");
    settle().await;
    assert_eq!(f.flow.calls().upserts.load(Ordering::SeqCst), 1);
    *f.flow.calls().gate.lock().expect("gate") = None;
    gate.notify_one();
    assert_eq!(f.log().await, ["upsert a 01", "upsert a 02", "upsert b 02"]);
    assert_eq!(f.flow.calls().most_at_once.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_sync_stops_before_its_next_account() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON), ("b", ON)]);
    let gate = Arc::new(Signal::new());
    *f.flow.calls().gate.lock().expect("gate") = Some(gate.clone());
    f.token("01");
    settle().await;
    f.flow.cancel();
    gate.notify_one();
    assert_eq!(f.log().await, ["upsert a 01"]);
}

#[tokio::test(start_paused = true)]
async fn turning_push_on_asks_turns_it_on_and_registers() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.token("01");
    f.log().await;
    let settings = f.flow.set_native("a", true).await.expect("on");
    assert!(settings.native_push_enabled);
    assert_eq!(
        f.log().await,
        ["ask", "register", "native a true", "upsert a 01"]
    );
}

#[tokio::test(start_paused = true)]
async fn turning_push_on_without_apnss_token_stands_and_the_token_registers_it() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    let settings = f.flow.set_native("a", true).await.expect("on");
    assert!(settings.native_push_enabled);
    assert_eq!(f.log().await, ["ask", "register", "native a true"]);
    f.token("01");
    assert_eq!(f.log().await, ["upsert a 01"]);
}

#[tokio::test(start_paused = true)]
async fn turning_push_on_is_taken_back_when_registering_fails() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.token("01");
    f.log().await;
    f.fail("upsert a 01");
    assert_eq!(f.flow.set_native("a", true).await, Err(busy()));
    assert!(!f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn turning_push_on_is_refused_without_permission_or_a_push_service() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.flow.device().grants.store(false, Ordering::SeqCst);
    assert_eq!(
        code(f.flow.set_native("a", true).await),
        PushErrorCode::PermissionDenied
    );
    assert_eq!(f.log().await, ["ask"]);
    for (missing, shown) in [
        (Unavailable::Unsupported, PushUnavailable::Unsupported),
        (
            Unavailable::GooglePlayServices,
            PushUnavailable::GooglePlayServices,
        ),
        (Unavailable::Firebase, PushUnavailable::Firebase),
    ] {
        f.device(|device| device.unavailable = Some(missing));
        assert_eq!(
            code(f.flow.set_native("a", true).await),
            PushErrorCode::PushUnavailable
        );
        let status = f.flow.status().await.expect("status");
        assert_eq!(status.unavailable, Some(shown));
    }
    assert!(f.log().await.is_empty());
}

#[tokio::test(start_paused = true)]
async fn turning_push_off_clears_the_registration() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.token("01");
    f.log().await;
    let settings = f.flow.set_native("a", false).await.expect("off");
    assert!(!settings.native_push_enabled);
    assert_eq!(f.log().await, ["native a false", "clear a"]);
    assert!(!f.account("a").registered);
}

#[tokio::test(start_paused = true)]
async fn turning_push_off_is_taken_back_when_clearing_fails() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.fail("clear a");
    assert_eq!(f.flow.set_native("a", false).await, Err(busy()));
    assert!(f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn turning_push_off_waits_for_a_sync_that_is_writing() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    let gate = Arc::new(Signal::new());
    *f.flow.calls().gate.lock().expect("gate") = Some(gate.clone());
    f.token("01");
    settle().await;
    let flow = f.flow.clone();
    let off = tokio::spawn(async move { flow.set_native("a", false).await });
    settle().await;
    assert!(!off.is_finished());
    gate.notify_one();
    off.await.expect("join").expect("off");
    assert_eq!(f.log().await, ["upsert a 01", "native a false", "clear a"]);
    assert!(!f.account("a").registered);
}

#[tokio::test(start_paused = true)]
async fn fcm_is_on_only_once_the_token_is_registered() {
    let f = Fixture::new(PushPlatform::Fcm, &[("a", OFF)]);
    f.answers(DeviceEvent::Token {
        token: "fcm".to_owned(),
    });
    f.flow.set_native("a", true).await.expect("on");
    let log = f.log().await;
    assert_eq!(log[..2], ["ask", "register"]);
    assert!(log.contains(&"upsert a fcm".to_owned()), "{log:?}");
    assert!(log.contains(&"auto-init true".to_owned()), "{log:?}");
    assert!(f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn fcm_without_a_token_is_taken_back() {
    let f = Fixture::new(PushPlatform::Fcm, &[("a", OFF)]);
    assert_eq!(
        code(f.flow.set_native("a", true).await),
        PushErrorCode::PushTokenTimedOut
    );
    assert!(!f.account("a").native);
    assert_eq!(
        f.log().await,
        [
            "ask",
            "register",
            "native a true",
            "native a false",
            "auto-init false"
        ]
    );
    f.answers(DeviceEvent::TokenFailed);
    assert_eq!(
        code(f.flow.set_native("a", true).await),
        PushErrorCode::PushTokenFailed
    );
    assert!(!f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn fcm_renews_its_token_by_itself_only_while_an_account_uses_push() {
    let f = Fixture::new(PushPlatform::Fcm, &[("a", ON), ("b", ON)]);
    f.token("01");
    assert_eq!(
        f.log().await,
        ["auto-init true", "upsert a 01", "upsert b 01"]
    );
    f.flow.set_native("a", false).await.expect("off");
    assert_eq!(
        f.log().await,
        ["native a false", "clear a", "auto-init true"]
    );
    f.flow.set_native("b", false).await.expect("off");
    assert_eq!(
        f.log().await,
        ["native b false", "clear b", "auto-init false"]
    );
}

#[tokio::test(start_paused = true)]
async fn fcm_pauses_when_the_permission_is_taken_away() {
    let f = Fixture::new(PushPlatform::Fcm, &[("a", ON)]);
    f.token("01");
    f.log().await;
    f.device(|device| device.permission = Permission::Denied);
    f.flow.schedule();
    assert_eq!(f.log().await, ["auto-init false"]);
}

#[tokio::test(start_paused = true)]
async fn refreshing_forgets_the_token_first_and_waits_for_the_new_one() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.token("ab");
    f.log().await;
    f.answers(DeviceEvent::Token {
        token: "cd".to_owned(),
    });
    f.flow.refresh_token().await.expect("refresh");
    assert_eq!(f.log().await, ["register", "upsert a cd"]);

    f.answers(DeviceEvent::TokenFailed);
    assert_eq!(
        code(f.flow.refresh_token().await),
        PushErrorCode::PushTokenFailed
    );
    let status = f.flow.status().await.expect("status");
    assert!(!status.token_received && status.token_failed);

    *f.flow.device().answer.lock().expect("answer") = None;
    assert_eq!(
        code(f.flow.refresh_token().await),
        PushErrorCode::PushTokenTimedOut
    );
    let status = f.flow.status().await.expect("status");
    assert!(!status.token_received && !status.token_failed);
}

#[tokio::test(start_paused = true)]
async fn refreshing_without_permission_keeps_the_token() {
    let f = Fixture::new(PushPlatform::Apns, &[]);
    f.token("01");
    f.device(|device| device.permission = Permission::Denied);
    assert_eq!(
        code(f.flow.refresh_token().await),
        PushErrorCode::PermissionDenied
    );
    assert!(f.flow.status().await.expect("status").token_received);
    assert!(f.log().await.is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_token_can_be_asked_for_and_an_account_registered_by_hand() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    assert_eq!(
        code(f.flow.sync_now("a").await),
        PushErrorCode::MissingPushToken
    );
    f.flow.request_token().await.expect("request");
    assert_eq!(f.log().await, ["ask", "register"]);
    f.token("01");
    f.log().await;
    let registration = f.flow.sync_now("a").await.expect("sync");
    assert_eq!(
        registration.relay_hint.as_deref(),
        Some("wss://relay.example")
    );
    f.flow.device().grants.store(false, Ordering::SeqCst);
    assert_eq!(
        code(f.flow.request_token().await),
        PushErrorCode::PermissionDenied
    );
}

#[tokio::test(start_paused = true)]
async fn local_notifications_are_turned_on_only_with_permission() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.flow.set_local("a", false).await.expect("off");
    assert_eq!(f.log().await, ["local a false"]);
    f.flow.device().grants.store(false, Ordering::SeqCst);
    assert_eq!(
        code(f.flow.set_local("a", true).await),
        PushErrorCode::PermissionDenied
    );
    assert!(!f.account("a").local);
    f.flow.device().grants.store(true, Ordering::SeqCst);
    f.flow.set_local("a", true).await.expect("on");
    // A desktop system is not asked here.
    f.log().await;
    f.device(|device| device.unavailable = Some(Unavailable::Unsupported));
    f.flow.set_local("a", true).await.expect("on");
    assert_eq!(f.log().await, ["local a true"]);
}

#[tokio::test(start_paused = true)]
async fn an_account_that_is_added_gets_notifications_by_default_and_the_others_do_not() {
    let f = Fixture::new(PushPlatform::Apns, &[("old", OFF)]);
    f.flow.schedule();
    assert!(f.log().await.is_empty());
    f.token("01");
    f.log().await;
    let mut accounts = f.flow.calls().accounts.lock().expect("accounts").clone();
    accounts.insert("new".to_owned(), OFF);
    *f.flow.calls().accounts.lock().expect("accounts") = accounts;
    f.flow.accounts_changed(names(&["new", "old"])).await;
    let log = f.log().await;
    assert_eq!(
        log[..5],
        [
            "ask",
            "local new true",
            "register",
            "native new true",
            "upsert new 01"
        ]
    );
    assert!(!f.account("old").native);
    // The same list again adds nobody.
    f.flow.accounts_changed(names(&["new", "old"])).await;
    assert!(!f.log().await.contains(&"ask".to_owned()));
}

#[tokio::test(start_paused = true)]
async fn an_added_account_gets_none_when_the_user_says_no() {
    let f = Fixture::new(PushPlatform::Apns, &[("new", OFF)]);
    f.flow.accounts_changed(Vec::new()).await;
    f.log().await;
    f.flow.device().grants.store(false, Ordering::SeqCst);
    f.flow.accounts_changed(names(&["new"])).await;
    assert_eq!(f.log().await, ["ask", "local new false"]);
    assert!(!f.account("new").native);
}

#[tokio::test(start_paused = true)]
async fn the_first_list_is_of_accounts_that_were_there_before() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.flow.accounts_changed(names(&["a"])).await;
    assert!(f.log().await.is_empty());
}

#[tokio::test(start_paused = true)]
async fn an_account_that_signs_in_again_keeps_the_users_choices() {
    let quiet = FakeAccount {
        local: false,
        ..OFF
    };
    let f = Fixture::new(PushPlatform::Apns, &[("a", quiet), ("b", ON)]);
    f.token("01");
    f.log().await;
    let both = |signed_out| listed(&[("a", signed_out), ("b", false)]);
    f.flow.accounts_changed(both(false)).await;
    f.flow.accounts_changed(both(true)).await;
    f.flow.accounts_changed(both(false)).await;
    // Every list syncs the account that had push. Nothing is asked or turned on for the other one.
    let log = f.log().await;
    assert!(!log.is_empty());
    assert!(log.iter().all(|call| call == "upsert b 01"), "{log:?}");
    assert!(!f.account("a").local && !f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn an_account_that_was_signed_out_at_first_gets_no_defaults_when_it_signs_in() {
    let away = FakeAccount {
        local: false,
        signed_out: true,
        ..OFF
    };
    // Known from the first list, or from what the first sync read.
    for from_a_sync in [true, false] {
        let f = Fixture::new(PushPlatform::Apns, &[("a", away)]);
        if from_a_sync {
            f.flow.schedule();
            f.log().await;
        } else {
            f.flow.accounts_changed(listed(&[("a", true)])).await;
        }
        f.flow
            .calls()
            .change("a", |account| account.signed_out = false)
            .expect("sign in");
        f.flow.accounts_changed(names(&["a"])).await;
        assert!(f.log().await.is_empty());
        assert!(!f.account("a").local && !f.account("a").native);
    }
}

#[tokio::test(start_paused = true)]
async fn an_account_that_was_removed_and_is_added_again_gets_the_defaults() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.flow.accounts_changed(names(&["a"])).await;
    f.flow.accounts_changed(Vec::new()).await;
    assert!(f.log().await.is_empty());
    f.flow.accounts_changed(names(&["a"])).await;
    let log = f.log().await;
    assert_eq!(
        log[..4],
        ["ask", "local a true", "register", "native a true"]
    );
    assert!(f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn signing_out_takes_push_away_first_and_nothing_registers_meanwhile() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON), ("b", ON)]);
    f.token("01");
    f.log().await;
    let exit = f.flow.begin_exit("id-of-a").await;
    assert_eq!(f.log().await, ["clear a", "native a false"]);
    f.token("02");
    f.flow.schedule();
    assert!(f.log().await.is_empty());
    f.flow
        .calls()
        .change("a", |account| account.signed_out = true)
        .expect("sign out");
    exit.finish(false).await;
    assert_eq!(f.log().await, ["upsert b 02"]);
    assert!(!f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn a_failed_sign_out_gives_push_back() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.token("01");
    f.log().await;
    let exit = f.flow.begin_exit("a").await;
    f.log().await;
    exit.finish(true).await;
    assert_eq!(f.log().await, ["native a true", "upsert a 01"]);
}

#[tokio::test(start_paused = true)]
async fn signing_out_an_account_without_push_changes_nothing() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", OFF)]);
    f.flow.begin_exit("a").await.finish(true).await;
    f.flow.begin_exit("nobody").await.finish(false).await;
    assert!(f.log().await.is_empty());
    assert!(!f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn a_sign_out_that_was_interrupted_gives_push_back_on_the_next_sync() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.token("01");
    f.log().await;
    // As when the process ends here: nothing but the file says so.
    let exit = f.flow.begin_exit("a").await;
    f.log().await;
    let file = f.dir.path().join(super::super::restore::FILE);
    assert!(file.exists());
    // It waits while the runtime cannot answer.
    f.flow.calls().running.store(false, Ordering::SeqCst);
    drop(exit);
    f.log().await;
    assert!(file.exists());
    f.flow.calls().running.store(true, Ordering::SeqCst);
    f.flow.schedule();
    assert_eq!(f.log().await, ["native a true", "upsert a 01"]);
    assert!(!file.exists());
}

/// A fixture whose sign-out of "a" failed while the runtime refused to give push back.
async fn with_a_pending_restore() -> (Fixture, std::path::PathBuf) {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.token("01");
    f.log().await;
    let exit = f.flow.begin_exit("a").await;
    f.fail("native a true");
    exit.finish(true).await;
    f.log().await;
    let file = f.dir.path().join(super::super::restore::FILE);
    assert!(file.exists());
    f.mend();
    f.log().await;
    (f, file)
}

#[tokio::test(start_paused = true)]
async fn turning_push_off_drops_what_an_exit_left_to_give_back() {
    let (f, file) = with_a_pending_restore().await;
    f.flow.set_native("id-of-a", false).await.expect("off");
    assert!(!file.exists());
    f.log().await;
    f.flow.schedule();
    f.token("02");
    assert!(f.log().await.is_empty());
    assert!(!f.account("a").native && !f.account("a").registered);
}

#[tokio::test(start_paused = true)]
async fn turning_push_on_drops_what_an_exit_left_to_give_back() {
    let (f, file) = with_a_pending_restore().await;
    f.flow.set_native("id-of-a", true).await.expect("on");
    assert!(!file.exists());
    f.log().await;
    f.flow.schedule();
    assert_eq!(f.log().await, ["upsert a 01"]);
    assert!(f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn a_choice_that_fails_keeps_what_an_exit_left_to_give_back() {
    for (enabled, failing) in [
        (false, "native a false"),
        (false, "clear a"),
        (true, "native a true"),
        (true, "upsert a 01"),
    ] {
        let (f, file) = with_a_pending_restore().await;
        f.fail(failing);
        assert_eq!(f.flow.set_native("a", enabled).await, Err(busy()));
        assert!(file.exists(), "{failing}");
        f.mend();
        f.flow.schedule();
        f.log().await;
        assert!(!file.exists() && f.account("a").native, "{failing}");
    }
}

#[tokio::test(start_paused = true)]
async fn turning_push_off_during_an_exit_that_fails_stands() {
    let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
    f.token("01");
    f.log().await;
    let exit = f.flow.begin_exit("a").await;
    f.flow.set_native("a", false).await.expect("off");
    f.log().await;
    exit.finish(true).await;
    assert!(f.log().await.is_empty());
    assert!(!f.account("a").native);
}

#[tokio::test(start_paused = true)]
async fn a_finished_sign_out_gives_nothing_back() {
    for gone in [true, false] {
        let f = Fixture::new(PushPlatform::Apns, &[("a", ON)]);
        let exit = f.flow.begin_exit("a").await;
        let calls = f.flow.calls();
        if gone {
            calls.accounts.lock().expect("accounts").clear();
        } else {
            calls
                .change("a", |account| account.signed_out = true)
                .expect("sign out");
        }
        f.log().await;
        drop(exit);
        assert!(f.log().await.is_empty());
        assert!(!f.dir.path().join(super::super::restore::FILE).exists());
    }
}

#[tokio::test(start_paused = true)]
async fn a_wake_catches_up_once_for_those_that_come_together() {
    let f = Fixture::new(PushPlatform::Fcm, &[]);
    f.flow.device_event(DeviceEvent::Wake);
    f.flow.device_event(DeviceEvent::Wake);
    assert_eq!(f.log().await, ["catch up"]);
    f.flow.device_event(DeviceEvent::Wake);
    assert_eq!(f.log().await, ["catch up"]);
}

#[tokio::test(start_paused = true)]
async fn a_failed_catch_up_is_quiet_and_the_next_wake_tries_again() {
    let f = Fixture::new(PushPlatform::Fcm, &[]);
    f.fail("catch up");
    f.flow.device_event(DeviceEvent::Wake);
    assert_eq!(f.log().await, ["catch up"]);
    f.mend();
    f.flow.device_event(DeviceEvent::Wake);
    assert_eq!(f.log().await, ["catch up"]);
    assert_eq!(f.failures(), 0);
}

#[tokio::test(start_paused = true)]
async fn the_status_says_what_the_device_has_and_changes_are_told() {
    let f = Fixture::new(PushPlatform::Apns, &[]);
    f.token("");
    assert!(f.notices.lock().expect("notices").is_empty());
    f.flow.device_event(DeviceEvent::TokenFailed);
    assert!(f.flow.status().await.expect("status").token_failed);
    f.token("01");
    let status = f.flow.status().await.expect("status");
    assert!(status.token_received && !status.token_failed);
    assert_eq!(status.platform, PushPlatform::Apns);
    assert_eq!(status.permission, NotificationPermission::Granted);
    assert_eq!(status.unavailable, None);
    assert_eq!(
        *f.notices.lock().expect("notices"),
        [Notice::StatusChanged, Notice::StatusChanged]
    );
}
