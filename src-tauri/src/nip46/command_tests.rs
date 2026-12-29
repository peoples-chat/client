// SPDX-License-Identifier: AGPL-3.0-only
//! The commands as the front end calls them, with a real runtime and no relay: what they take and answer on the wire.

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
use crate::{
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    subscriptions::SubscriptionRegistry,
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
fn remote_signers_are_driven_by_commands() {
    let _turn = crate::accounts::testing::TURN.blocking_lock();
    let app_data = tempfile::tempdir().expect("temporary directory");
    let secrets = MemorySecretStore::default();
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(Vec::new(), secrets.clone()),
    ));
    tauri::async_runtime::block_on(owner.start()).expect("start");
    let home =
        AccountHome::open_with_secret_store(app_data.path().join("Marmot"), Arc::new(secrets));
    let local = home.create_account("alice").expect("create").account_id_hex;

    let registry = SubscriptionRegistry::new(owner.subscribe());
    let app = mock_builder()
        .manage(owner.clone())
        .manage(SessionState::new(registry.clone()))
        .manage(registry)
        .manage(Accounts::new(Arc::new(|_| {})))
        .manage(RemoteSigners::new(vec!["ws://127.0.0.1:9".to_owned()]))
        .invoke_handler(tauri::generate_handler![
            start_remote_signer_pairing,
            approve_remote_signer_pairing,
            remote_signer_pairing_status,
            complete_remote_signer_pairing_approval,
            cancel_remote_signer_pairing,
            sign_in_with_remote_signer,
            remote_signer_status,
            reconnect_remote_signer,
            remove_remote_signer,
        ])
        .build(mock_context(noop_assets()))
        .expect("build");
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("window");
    let call = |command: &str, args: Value| call(&webview, command, args);
    let refused = |reason: &str| Err(json!({ "code": "Nip46", "reason": reason }));

    let not_a_link = json!({ "method": { "type": "bunkerLink", "link": "nsec1abc" } });
    assert_eq!(
        call("start_remote_signer_pairing", not_a_link),
        refused("invalid")
    );

    let code = json!({ "method": { "type": "connectionCode" } });
    let pairing = call("start_remote_signer_pairing", code).expect("start");
    assert_eq!(pairing["pairingId"], json!(1));
    assert_eq!(pairing["permissions"]["version"], json!(2));
    assert_eq!(
        pairing["permissions"]["grants"].as_array().map(Vec::len),
        Some(16)
    );
    let id = json!({ "pairingId": 1 });
    assert_eq!(
        call("remote_signer_pairing_status", id.clone()),
        Ok(json!({
            "state": "permissionApproval",
            "lastError": "permissionApprovalRequired",
            "approval": null,
            "generation": "0",
        }))
    );
    let wrong = json!({ "pairingId": 1, "permissions": { "version": 3, "grants": [] } });
    assert_eq!(
        call("approve_remote_signer_pairing", wrong),
        refused("permissionApprovalRequired")
    );
    let approved = json!({ "pairingId": 1, "permissions": pairing["permissions"] });
    assert_eq!(
        call("approve_remote_signer_pairing", approved),
        Ok(Value::Null)
    );
    let status = call("remote_signer_pairing_status", id.clone()).expect("status");
    assert_eq!(status["state"], json!("unavailable"));
    assert_eq!(status["lastError"], Value::Null);
    let stale = json!({ "pairingId": 1, "requestId": "gone" });
    let status = call("complete_remote_signer_pairing_approval", stale).expect("ignored");
    assert_eq!(status["approval"], Value::Null);
    assert_eq!(
        call("sign_in_with_remote_signer", id.clone()),
        refused("unavailable")
    );

    assert_eq!(
        call("cancel_remote_signer_pairing", id.clone()),
        Ok(Value::Null)
    );
    assert_eq!(
        call("remote_signer_pairing_status", id.clone()),
        refused("cancelled")
    );
    assert_eq!(call("cancel_remote_signer_pairing", id), Ok(Value::Null));

    // An account with a key of its own has no signer.
    let account = json!({ "accountRef": local });
    assert_eq!(
        call("remote_signer_status", account.clone()),
        Ok(Value::Null)
    );
    assert_eq!(
        call("reconnect_remote_signer", account.clone()),
        refused("unavailable")
    );
    assert_eq!(
        call("remove_remote_signer", account),
        refused("unavailable")
    );
    let nobody = json!({ "accountRef": "nobody" });
    assert_eq!(
        call("remote_signer_status", nobody),
        Err(json!({ "code": "UnknownAccount", "accountRef": "nobody" }))
    );
    tauri::async_runtime::block_on(owner.shut_down());
}
