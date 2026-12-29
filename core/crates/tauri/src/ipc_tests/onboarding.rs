// SPDX-License-Identifier: AGPL-3.0-only
//! The commands as the front end calls them, with a real runtime and a relay that is a closed port of this machine.

use nostr::prelude::{Keys, ToBech32};
use serde_json::{Value, json};
use tauri::{
    WebviewWindow, WebviewWindowBuilder,
    ipc::{CallbackFn, InvokeBody},
    test::{INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets},
    webview::InvokeRequest,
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

#[test]
fn a_setup_is_driven_by_commands() {
    let _turn = pc_domain::identity::accounts::testing::TURN.blocking_lock();
    let app_data = tempfile::tempdir().expect("temporary directory");
    let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
        Some(app_data.path().to_owned()),
        testing::config(
            vec!["ws://127.0.0.1:9".to_owned()],
            MemorySecretStore::default(),
        ),
    ));
    tauri::async_runtime::block_on(owner.start()).expect("start");
    let told = std::sync::Arc::new(|_: pc_domain::ports::CoreEvent| {});
    let core = pc_domain::Core::builder(owner.clone(), crate::testing::about(), told).build();
    let app = mock_builder()
        .manage(core.clone())
        .invoke_handler(tauri::generate_handler![
            table::list_onboarding,
            table::begin_onboarding,
            table::onboarding_snapshot,
            table::onboarding_recovery_required,
            table::open_onboarding,
            table::advance_onboarding,
            table::run_onboarding,
            table::retry_onboarding_step,
            table::continue_onboarding_without,
            table::set_onboarding_discovery_relays,
            table::search_onboarding_default_relays,
            table::propose_onboarding_recommended_relays,
            table::propose_onboarding_relays,
            table::propose_onboarding_relay_repair,
            table::propose_onboarding_profile,
            table::propose_onboarding_follows,
            table::use_onboarding_recommended_relays,
            table::save_onboarding_profile,
            table::approve_onboarding_repair,
            table::cancel_onboarding_repair,
            table::acknowledge_onboarding_single_device,
            table::cancel_onboarding,
            table::recover_onboarding,
        ])
        .build(mock_context(noop_assets()))
        .expect("build");
    let webview = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("window");
    let call = |command: &str, args: Value| call(&webview, command, args);
    let unavailable = Err(json!({ "code": "OnboardingActionUnavailable" }));

    assert_eq!(
        call("begin_onboarding", json!({ "nsec": "npub1abc" })),
        Err(json!({ "code": "InvalidIdentity", "details": "not a private key" }))
    );
    let keys = Keys::generate();
    let id = keys.public_key().to_hex();
    let nsec = keys.secret_key().to_bech32().expect("nsec");
    let begun = call("begin_onboarding", json!({ "nsec": nsec })).expect("begin");
    assert_eq!(begun["account"]["accountIdHex"], id.as_str());
    assert_eq!(begun["snapshot"]["steps"][0]["status"], "pending");
    let scope = begun["scope"]["scopeId"].clone();

    let account = json!({ "accountRef": id });
    let with = |more: Value| {
        let mut args = account.clone();
        for (name, value) in more.as_object().expect("arguments") {
            args[name] = value.clone();
        }
        args
    };
    let saved = call("onboarding_snapshot", account.clone()).expect("read");
    assert_eq!(saved, begun["snapshot"]);
    let listed = call("list_onboarding", json!({})).expect("list");
    assert_eq!(
        listed,
        json!([{ "accountIdHex": id, "state": { "type": "unfinished", "snapshot": saved } }])
    );
    assert_eq!(
        call("onboarding_recovery_required", account.clone()),
        Ok(json!(false))
    );
    let opened = call(
        "open_onboarding",
        json!({ "scopeId": scope, "channel": "__CHANNEL__:7" }),
    );
    assert_eq!(opened.expect("open")["snapshot"], saved);
    assert_eq!(
        call(
            "open_onboarding",
            json!({ "scopeId": "1", "channel": "__CHANNEL__:8" })
        ),
        Err(json!({ "code": "scopeClosed" }))
    );

    for (command, args) in [
        ("retry_onboarding_step", json!({ "step": "profile" })),
        ("continue_onboarding_without", json!({ "step": "relays" })),
        (
            "set_onboarding_discovery_relays",
            json!({ "discoveryRelays": [] }),
        ),
        (
            "propose_onboarding_recommended_relays",
            json!({ "step": "relays" }),
        ),
        (
            "propose_onboarding_relays",
            json!({ "step": "inboxRelays", "readRelays": ["wss://a.example"], "writeRelays": [] }),
        ),
        (
            "propose_onboarding_relay_repair",
            json!({ "step": "inboxRelays" }),
        ),
        (
            "propose_onboarding_profile",
            json!({ "profile": { "displayName": "Ada" } }),
        ),
        ("propose_onboarding_follows", json!({ "follows": [] })),
        (
            "use_onboarding_recommended_relays",
            json!({ "step": "relays" }),
        ),
        (
            "save_onboarding_profile",
            json!({ "profile": { "displayName": "Ada" } }),
        ),
        (
            "approve_onboarding_repair",
            json!({ "revision": "1", "recoveryEpoch": null, "acceptInconclusiveCheck": false }),
        ),
        ("cancel_onboarding_repair", json!({})),
        (
            "acknowledge_onboarding_single_device",
            json!({ "revision": "1", "recoveryEpoch": "epoch" }),
        ),
        (
            "recover_onboarding",
            json!({ "acknowledgeLatestOnlyEvidence": true }),
        ),
    ] {
        assert_eq!(call(command, with(args)), unavailable, "{command}");
    }

    // No relay answers, so the first check fails and can be tried again.
    let advanced = call(
        "advance_onboarding",
        with(json!({ "acknowledgeSingleDevice": true })),
    );
    let advanced = advanced.expect("advance");
    assert_eq!(advanced["steps"][0]["status"], "retryableFailure");
    for command in ["run_onboarding", "search_onboarding_default_relays"] {
        let answer = call(command, account.clone()).expect(command);
        assert_eq!(
            answer["steps"][0]["status"], "retryableFailure",
            "{command}"
        );
    }

    let cancelled = call("cancel_onboarding", account.clone()).expect("cancel");
    assert_eq!(cancelled, json!({ "next": { "type": "onboarding" } }));
    assert_eq!(core.registry().count(), 0);
    assert_eq!(
        call("onboarding_snapshot", account.clone()),
        Ok(Value::Null)
    );
    tauri::async_runtime::block_on(owner.shut_down());
    assert_eq!(
        call("list_onboarding", json!({})),
        Err(json!({ "code": "runtimeUnavailable" }))
    );
}
