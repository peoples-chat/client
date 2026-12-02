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

use super::*;
use crate::runtime::{
    MarmotHost, RuntimeOwner,
    testing::{self, MemorySecretStore},
};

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

#[test]
fn accounts_are_driven_by_commands() {
    let _turn = crate::accounts::tests::TURN.blocking_lock();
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

    let registry = SubscriptionRegistry::new(owner.subscribe());
    let app = mock_builder()
        .manage(owner.clone())
        .manage(SessionState::new(registry.clone()))
        .manage(registry.clone())
        .manage(Accounts::new(Arc::new(|_| {})))
        .manage(crate::push::without_device(owner.clone()))
        .manage(crate::plugins::notify::LocalNotifications::default())
        .invoke_handler(tauri::generate_handler![
            crate::commands::subscriptions::activate_account_scope,
            list_accounts,
            restore_account,
            account_setup_readiness,
            login,
            sign_in_account,
            sign_out,
            remove_account,
            reveal_nsec,
            export_encrypted_secret_key,
            open_account_attention,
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
    let restored = call("restore_account", json!({ "preferredAccountIdHex": bob }));
    let next = restored.expect("restore")["next"].clone();
    assert_eq!(
        (&next["type"], &next["scope"]["accountIdHex"]),
        (&json!("switched"), &json!(bob))
    );

    let opened = call("open_account_attention", json!({ "channel": "__CHANNEL__:7" }));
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
    assert_eq!(
        call("login", json!({ "nsec": "npub1abc" })),
        Err(json!({ "code": "InvalidIdentity", "details": "not a private key" }))
    );

    // With the feature, signing out takes push from the account, which MDK keeps otherwise.
    let push = |enabled| {
        let lease = owner.lease().expect("lease");
        let set = async { lease.runtime.set_native_push_enabled("bob", enabled).await };
        tauri::async_runtime::block_on(set).expect("set push")
    };
    let wants_push = || {
        let lease = owner.lease().expect("lease");
        let settings = lease.runtime.notification_settings("bob").expect("settings");
        settings.native_push_enabled
    };
    push(cfg!(feature = "push"));
    assert_eq!(wants_push(), cfg!(feature = "push"));

    // The badges outlive the switch, and a signed-out account cannot be switched to.
    let left = call("sign_out", account("bob")).expect("sign out");
    assert_eq!(left["next"]["scope"]["accountIdHex"], alice.as_str());
    assert_eq!(registry.count(), 1);
    assert!(!wants_push());
    assert_eq!(call("activate_account_scope", account(&bob)), unknown(&bob));
    let back = call("sign_in_account", account(&bob)).expect("sign in");
    assert_eq!(back["scope"]["accountIdHex"], bob.as_str());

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

    let gone = call("remove_account", account("alice")).expect("remove");
    assert_eq!(gone["removed"], true);
    assert_eq!(gone["outcome"]["localCleanup"]["completed"], true);
    tauri::async_runtime::block_on(owner.shut_down());
    assert_eq!(
        call("list_accounts", json!({})),
        Err(json!({ "code": "runtimeUnavailable" }))
    );
}
