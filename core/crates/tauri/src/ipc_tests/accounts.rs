// SPDX-License-Identifier: AGPL-3.0-only
//! The commands as the front end calls them, with a real runtime and no relay.

use std::sync::Arc;

use marmot_account::AccountHome;
use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
};

use pc_domain::{
    Core,
    notify::{self, local::LocalNotifications, wake},
};
use pc_marmot::runtime::{
    AppRuntime, MarmotHost, RuntimeOwner,
    testing::{self, MemorySecretStore},
};

use super::*;

fn call(webview: &WebviewWindow<MockRuntime>, command: &str, args: Value) -> Result<Value, Value> {
    get_ipc_response(
        webview,
        InvokeRequest {
            cmd: command.to_owned(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: "tauri://localhost".parse().expect("url"),
            body: InvokeBody::Json(args),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_owned(),
        },
    )
    .map(|body| body.deserialize().expect("JSON"))
}

/// Storage that lets every notification through.
struct Shown;

impl wake::WakeReads for Shown {
    fn local_notifications_enabled(&self, _account_ref: &str) -> Option<bool> {
        Some(true)
    }

    fn chat_mute(
        &self,
        _account_ref: &str,
        _group_id_hex: &str,
    ) -> Option<notify::preferences::MdkMute> {
        Some(Default::default())
    }

    fn chats(&self, _account_ref: &str) -> Option<Vec<(String, bool)>> {
        Some(Vec::new())
    }
}

/// A notification of the account `label` waits for its batch, as MDK names the account in it: by its label.
fn notification_waits(notifications: &LocalNotifications, label: &str, account_id_hex: &str) {
    let mut update = notify::fixtures::update("g1", "m1", 1);
    update.account_ref = label.to_owned();
    update.account_id_hex = account_id_hex.to_owned();
    update.receiver.account_id_hex = account_id_hex.to_owned();
    let preferences = notify::preferences::PreferencesSnapshot(Some(Default::default()));
    let shown = notifications
        .presenter()
        .present(&update, &preferences, &Shown, 0);
    assert!(shown.is_some(), "shown");
}

/// Whether a notification of the account still waits. Asking takes them away.
fn still_waits(notifications: &LocalNotifications, label: &str) -> bool {
    !notifications.presenter().account_left(label).is_empty()
}

#[test]
fn accounts_are_driven_by_commands() {
    let _turn = pc_domain::identity::accounts::testing::TURN.blocking_lock();
    let app_data = tempfile::tempdir().expect("temporary directory");
    let secrets = MemorySecretStore::default();
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(Vec::new(), secrets.clone()),
    ));
    tauri::async_runtime::block_on(owner.start()).expect("start");
    let root = app_data.path().join("Marmot");
    let home = AccountHome::open_with_secret_store(&root, Arc::new(secrets));
    let alice = home.create_account("alice").expect("create").account_id_hex;
    let bob = home.create_account("bob").expect("create").account_id_hex;

    // The core. It tells nobody what happens, but for a change of a profile's backup: this app has no events. It has a push device, as a build with the feature `push` gives it, and the
    // device has no push service.
    let backups_told = Arc::new(std::sync::Mutex::new(Vec::new()));
    let told = Arc::new({
        let backups_told = backups_told.clone();
        move |event: pc_domain::ports::CoreEvent| {
            if let pc_domain::ports::CoreEvent::ProfileBackupChanged(changed) = event {
                backups_told
                    .lock()
                    .expect("told")
                    .push(changed.account_id_hex);
            }
        }
    });
    let core = Core::builder(owner.clone(), crate::testing::about(), told)
        .push_device(Arc::new(pc_domain::ports::push::NoDevice), None)
        .device_folder(Some(app_data.path().join("device")))
        .build();
    let notifications = core.local_notifications().clone();
    let registry = core.registry();
    let app = mock_builder()
        .manage(core.clone())
        .invoke_handler(tauri::generate_handler![
            crate::commands::subscriptions::table::activate_account_scope,
            table::list_accounts,
            table::account_setup_readiness,
            table::resume_account_setup,
            table::sign_out,
            table::remove_account,
            table::remove_account_locally,
            table::erase_app_data,
            table::app_data_erasure_pending,
            table::finish_app_data_erasure,
            table::reveal_nsec,
            table::export_encrypted_secret_key,
            table::open_account_attention,
            table::profile_backup,
            table::mark_profile_backed_up,
            table::backup_card,
            table::backup_card_shown,
        ])
        .build(mock_context(noop_assets()))
        .expect("build");
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("window");
    let call = |command: &str, args: Value| call(&webview, command, args);
    let account = |account: &str| json!({ "accountRef": account });
    let unknown = |account: &str| Err(json!({ "code": "UnknownAccount", "accountRef": account }));

    let list = call("list_accounts", json!({})).expect("list");
    assert_eq!(list["accounts"].as_array().expect("accounts").len(), 2);
    let item = |id: &str| {
        let items = list["accounts"].as_array().expect("accounts");
        items.iter().find(|item| item["accountIdHex"] == id)
    };
    assert_eq!(item(&alice).expect("listed")["displayName"], "alice");
    let active = call("activate_account_scope", account(&bob)).expect("activate");
    assert_eq!(active["accountIdHex"], bob.as_str());

    // What is known of a backup: nothing yet, and no card before a real chat.
    let bobs = json!({ "accountIdHex": bob });
    let scope = json!({ "scopeId": active["scopeId"] });
    assert_eq!(
        call("profile_backup", bobs.clone()),
        Ok(json!({ "backedUp": null }))
    );
    let no_card = json!({ "due": false, "againAtMs": null });
    assert_eq!(call("backup_card", scope.clone()), Ok(no_card.clone()));
    assert_eq!(call("backup_card_shown", scope.clone()), Ok(Value::Null));
    let backed_up = json!({ "accountIdHex": bob, "way": "code" });
    let answer = call("mark_profile_backed_up", backed_up).expect("backed up");
    assert_eq!(answer["backedUp"]["way"], "code");
    assert_eq!(call("profile_backup", bobs), Ok(answer));
    assert_eq!(call("backup_card", scope), Ok(no_card));
    assert_eq!(
        *backups_told.lock().expect("told"),
        [bob.clone(), bob.clone()]
    );
    let stale = json!({ "scopeId": "999" });
    assert!(
        call("backup_card", stale).is_err(),
        "another scope's is refused"
    );

    let opened = call(
        "open_account_attention",
        json!({ "channel": "__CHANNEL__:7" }),
    );
    let snapshot = opened.expect("open")["snapshot"].clone();
    assert_eq!(snapshot["accounts"].as_array().expect("accounts").len(), 2);
    assert_eq!(registry.count(), 1);

    let nsec = call("reveal_nsec", account(&alice)).expect("reveal");
    assert!(nsec.as_str().expect("text").starts_with("nsec1"));
    let export = json!({ "accountRef": "alice", "passphrase": "" });
    assert_eq!(
        call("export_encrypted_secret_key", export),
        Err(json!({ "code": "EmptyPassphrase" }))
    );
    assert_eq!(call("account_setup_readiness", account("x")), unknown("x"));
    assert_eq!(call("resume_account_setup", account("x")), unknown("x"));
    let ready = call("account_setup_readiness", account("alice")).expect("readiness");
    let waiting = ready == json!("localReady") || ready == json!("publishing");
    assert_eq!(
        call("resume_account_setup", account("alice")),
        Ok(json!(waiting))
    );

    // Signing out takes push from the account, which MDK keeps otherwise.
    let push = |enabled| {
        let lease = owner.lease().expect("lease");
        let set = async { lease.runtime.set_native_push_enabled("bob", enabled).await };
        tauri::async_runtime::block_on(set).expect("set push")
    };
    let wants_push = || {
        let lease = owner.lease().expect("lease");
        let settings = lease
            .runtime
            .notification_settings("bob")
            .expect("settings");
        settings.native_push_enabled
    };
    push(true);
    assert!(wants_push());

    // The badges outlive the switch, and a signed-out account cannot be switched to.
    // Which account is next is the front end's choice, also with one left.
    // The page names it by its id here, and its waiting notifications, kept by its label, still go.
    notification_waits(&notifications, "bob", &bob);
    notification_waits(&notifications, "alice", &alice);
    let left = call("sign_out", account(&bob)).expect("sign out");
    assert!(!still_waits(&notifications, "bob"), "bob's went");
    assert!(still_waits(&notifications, "alice"), "alice's stay");
    assert_eq!(left["next"], json!({ "type": "choose" }));
    assert_eq!(registry.count(), 1);
    assert!(!wants_push());
    assert_eq!(call("activate_account_scope", account(&bob)), unknown(&bob));

    let path = root.join("accounts/bob/account.json");
    let mut record: Value =
        serde_json::from_slice(&std::fs::read(&path).expect("read")).expect("JSON");
    record["signed_out"] = true.into();
    record["unlinked"] = true.into();
    std::fs::write(&path, record.to_string()).expect("write");
    assert_eq!(
        call("activate_account_scope", account("bob")),
        Err(json!({ "code": "AccountUnlinked", "accountRef": "bob" }))
    );

    notification_waits(&notifications, "alice", &alice);
    let gone = call("remove_account", account(&alice)).expect("remove");
    assert!(!still_waits(&notifications, "alice"), "alice's went");
    assert_eq!(gone["removed"], true);
    assert_eq!(gone["outcome"]["localCleanup"]["completed"], true);

    // Without the network: an unlinked account, then everything.
    notification_waits(&notifications, "bob", &bob);
    let gone = call("remove_account_locally", account(&bob)).expect("remove here");
    assert!(!still_waits(&notifications, "bob"), "bob's went");
    assert_eq!(
        (&gone["removed"], &gone["outcome"]),
        (&json!(true), &Value::Null)
    );
    home.create_account("carol").expect("create");
    std::fs::write(root.join("left-behind"), "x").expect("write");
    // Link previews were turned on: erasing turns them off again (White Noise: `LinkPreviewPreference.reset`).
    let previews = core.link_previews();
    previews
        .set_enabled(app_data.path(), true)
        .expect("turn on");
    // The device's settings were changed: erasing makes them a new device's.
    let settings = pc_domain::session::settings::SettingsStore::in_folder(core.device_folder());
    let calls_on = pc_domain::session::settings::DeviceSettingsChange {
        calls_enabled: Some(true),
        ..Default::default()
    };
    assert!(settings.change(calls_on).expect("saved").calls_enabled);
    // So were the app lock's: the lock that is running forgets them too, and not only the file.
    let lock = core.app_lock();
    let shown = tauri::async_runtime::block_on(lock.set_hide_content(false)).expect("saved");
    assert!(!shown.hide_content);
    assert_eq!(
        call("app_data_erasure_pending", json!({})),
        Ok(json!(false))
    );
    let erased = call("erase_app_data", json!({})).expect("erase");
    assert_eq!(erased, json!({ "type": "onboarding" }));
    assert!(!settings.read().calls_enabled);
    // It is owed until the page says it emptied what the web view keeps, also over a restart: the mark is in the file.
    assert_eq!(call("app_data_erasure_pending", json!({})), Ok(json!(true)));
    assert!(settings.erasing());
    assert_eq!(call("finish_app_data_erasure", json!({})), Ok(Value::Null));
    assert_eq!(
        call("app_data_erasure_pending", json!({})),
        Ok(json!(false))
    );
    assert!(lock.state().hide_content);
    assert!(!root.join("left-behind").exists());
    assert!(
        !app_data
            .path()
            .join(pc_domain::conversation::link_previews::SETTINGS_FILE)
            .exists()
    );
    assert!(!previews.enabled(Some(app_data.path())));
    let list = call("list_accounts", json!({})).expect("list");
    assert_eq!(list["accounts"], json!([]));
    tauri::async_runtime::block_on(owner.shut_down());
    assert_eq!(
        call("list_accounts", json!({})),
        Err(json!({ "code": "runtimeUnavailable" }))
    );
}
