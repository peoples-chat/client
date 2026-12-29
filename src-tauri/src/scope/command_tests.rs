// SPDX-License-Identifier: AGPL-3.0-only
//! The commands as the front end calls them, with a real runtime and no relay.

use std::sync::Arc;

use marmot_account::AccountHome;
use marmot_app::{ChatListView, ChatListWindowSnapshot};
use serde_json::{Value, json};
use tauri::{
    Manager, WebviewWindow, WebviewWindowBuilder,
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
    subscriptions::{OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry},
};

/// The shape of an area's open command.
#[tauri::command]
async fn open_example(
    scope_id: U64Text,
    channel: SubscriptionChannel<u32>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<u32>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let source = runtime
        .lease()?
        .runtime
        .open_chat_list_window(&scope.account().account_ref, ChatListView::Chats, None)
        .await?;
    registry.open(
        ticket,
        Opening {
            snapshot: source.snapshot.clone(),
            commands: source.window_handle(),
            source,
            convert: |snapshot: ChatListWindowSnapshot| {
                crate::ipc::saturating_u32(snapshot.rows.len())
            },
            sink: channel,
        },
    )
}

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
fn scopes_and_subscriptions_are_driven_by_commands() {
    let app_data = tempfile::tempdir().expect("temporary directory");
    let secrets = MemorySecretStore::default();
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(Vec::new(), secrets.clone()),
    ));
    tauri::async_runtime::block_on(owner.start()).expect("start");
    let home =
        AccountHome::open_with_secret_store(app_data.path().join("Marmot"), Arc::new(secrets));
    let alice = home.create_account("alice").expect("create");
    home.create_account("bob").expect("create");

    let app = mock_builder()
        .manage(owner.clone())
        // As on a phone: no ports to pair a radio on.
        .manage(crate::radio::scope::RadioPortsState::default())
        .invoke_handler(tauri::generate_handler![
            activate_account_scope,
            table::deactivate_account_scope,
            table::close_subscription,
            table::ack_subscription,
            open_example,
        ])
        .build(mock_context(noop_assets()))
        .expect("build");
    // The session and the registry as the app has them: the core's.
    let core = crate::launch::core_with(app.handle(), Err(crate::updates::UpdatesOff::NotInBuild));
    let registry = core.registry().clone();
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("window");
    let activate = |account: &str| {
        call(
            &webview,
            "activate_account_scope",
            json!({ "accountRef": account }),
        )
    };
    let open = |scope: &Value| {
        call(
            &webview,
            "open_example",
            json!({ "scopeId": scope["scopeId"], "channel": "__CHANNEL__:7" }),
        )
    };
    let closed = Err(json!({ "code": "scopeClosed" }));

    assert_eq!(
        activate("nobody"),
        Err(json!({ "code": "UnknownAccount", "accountRef": "nobody" }))
    );
    let first = activate("alice").expect("activate");
    assert_eq!(first["accountIdHex"], alice.account_id_hex);
    assert_eq!(activate(&alice.account_id_hex), Ok(first.clone()));

    let opened = open(&first).expect("open");
    assert_eq!(opened["snapshot"], 0);
    let kept = open(&first).expect("open another");
    assert_ne!(opened["subId"], kept["subId"]);
    let id = json!({ "subId": opened["subId"] });
    assert_eq!(
        call(&webview, "ack_subscription", id.clone()),
        Ok(Value::Null)
    );
    for _ in 0..2 {
        let answer = call(&webview, "close_subscription", id.clone());
        assert_eq!(answer, Ok(Value::Null));
    }
    assert_eq!(registry.count(), 1);

    let second = activate("bob").expect("switch");
    assert_ne!(first["scopeId"], second["scopeId"]);
    assert_eq!(registry.count(), 0, "the other account's are closed");
    assert_eq!(open(&first), closed);
    open(&second).expect("open");

    crate::launch::page_replaced(app.handle());
    assert_eq!(registry.count(), 0, "the page that had it is gone");
    assert_eq!(open(&second), closed);

    let third = activate("bob").expect("activate");
    open(&third).expect("open");
    assert_eq!(
        call(&webview, "deactivate_account_scope", json!({})),
        Ok(Value::Null)
    );
    assert_eq!(registry.count(), 0);
    assert_eq!(open(&third), closed);

    tauri::async_runtime::block_on(owner.suspend());
    // Activating is something the user does, so it brings the runtime back.
    let fourth = activate("alice").expect("activate");
    open(&fourth).expect("open");
    tauri::async_runtime::block_on(owner.suspend());
    assert_eq!(open(&fourth), Err(json!({ "code": "runtimeUnavailable" })));
    tauri::async_runtime::block_on(owner.shut_down());
    assert!(app.try_state::<SessionState>().is_some());
}
