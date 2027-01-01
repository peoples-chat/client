// SPDX-License-Identifier: AGPL-3.0-only
//! The commands of a real core, called by name with JSON, over a runtime and a relay in this process.

use std::time::Duration;

use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;
use pc_domain::{api::app::AppInfo, ports::CoreEvent, session::ScopeAccount};
use pc_marmot::runtime::{MarmotHost, RuntimeOwner};
use pc_testkit::{
    runtime::{self as testing, MemorySecretStore},
    two_clients::TestRelay,
};
use tokio::sync::mpsc;

use super::*;

/// A core with one account, which is the active one, and one conversation.
struct World {
    core: Core,
    scope_id: Value,
    group_id_hex: String,
    _app_data: tempfile::TempDir,
    _relay: TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
}

impl World {
    async fn new() -> Self {
        // One runtime at a time in this process, and none beside the worlds of the host's tests: CI runs all of this
        // crate's tests in one process, where a message waited for past its minute (PR #758).
        let turn = crate::host::testing::default_s_turn().await;
        let relay = TestRelay::start().await;
        let url = relay.url().to_owned();
        let app_data = tempfile::tempdir().expect("temporary directory");
        let config = testing::config(vec![url.clone()], MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let runtime = owner.lease().expect("lease").runtime.clone();
        let relays = vec![TransportEndpoint(url)];
        let account = runtime
            .create_identity(AccountSetupRequest {
                default_relays: relays.clone(),
                bootstrap_relays: relays.clone(),
                inbox_relays: relays,
                publish_missing_relay_lists: true,
                publish_initial_key_package: true,
                ..Default::default()
            })
            .await
            .expect("create an account")
            .account;
        let group = runtime
            .create_group(&account.account_id_hex, "Window", &[], None)
            .await
            .expect("create a group")
            .operation
            .expect("the group");
        let about = AppInfo {
            version: "9.8.7".to_owned(),
            mdk_version: "1.2.3".to_owned(),
            mdk_commit: "0123abc".to_owned(),
        };
        let core = Core::builder(owner, about, std::sync::Arc::new(|_: CoreEvent| {})).build();
        let session = core.session().clone();
        let scope = session
            .activate(
                session.request(),
                ScopeAccount {
                    account_ref: account.label,
                    account_id_hex: account.account_id_hex,
                },
            )
            .await
            .expect("activate");
        Self {
            scope_id: to_json(scope.id().wire()),
            group_id_hex: hex::encode(group.as_slice()),
            core,
            _app_data: app_data,
            _relay: relay,
            _turn: turn,
        }
    }

    async fn call(&self, name: &str, arguments: Value, outbox: &Outbox) -> Answer {
        call(&self.core, name, arguments, outbox)
            .expect("a command of that name")
            .await
    }
}

fn nobody() -> Outbox {
    Outbox::new(|_, _| false)
}

/// A read, a send and a subscription, with nothing but names and JSON: the three shapes of the tables.
#[tokio::test(flavor = "multi_thread")]
async fn commands_are_called_by_name_with_json() {
    let world = World::new().await;

    // A command that does not wait, has no argument and cannot fail. No arguments at all is the same as none.
    let info = world.call("app_info", Value::Null, &nobody()).await;
    assert_eq!(
        info,
        Ok(json!({ "version": "9.8.7", "mdkVersion": "1.2.3", "mdkCommit": "0123abc" }))
    );

    // A subscription: its messages come to the outbox of its call.
    let (sent, mut received) = mpsc::unbounded_channel();
    let outbox =
        Outbox::new(move |channel, message| sent.send((channel.to_owned(), message)).is_ok());
    let open = json!({
        "scopeId": world.scope_id,
        "groupIdHex": world.group_id_hex,
        "target": { "type": "latest" },
        "initialRows": null,
        "timeoutMs": 0,
        "channel": "c7",
    });
    let opened = world
        .call("open_conversation_window", open, &outbox)
        .await
        .expect("opened");
    let sub_id = opened["subId"].clone();
    assert!(sub_id.is_string(), "{opened}");

    // A command that waits, with arguments in camel case, and an answer or a refusal.
    let send = json!({
        "scopeId": world.scope_id,
        "groupIdHex": world.group_id_hex,
        "text": "Over JSON",
        "tags": [],
        "clientToken": "first",
    });
    let accepted = world
        .call("send_text_with_client_token", send, &nobody())
        .await
        .expect("sent");
    assert!(accepted["messageIdHex"].is_string(), "{accepted}");

    // The window says so.
    let shown = async {
        loop {
            let (channel, message) = received.recv().await.expect("a message");
            // Under the id the call named its channel with.
            assert_eq!(channel, "c7");
            assert_eq!(message["type"], "update", "{message}");
            assert_eq!(message["subId"], sub_id);
            if message.to_string().contains("Over JSON") {
                break;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(60), shown)
        .await
        .expect("the message in the window");

    world.core.runtime().shut_down().await;
}

/// What Tauri refuses, this refuses: a name the core does not have, and arguments that are not the command's.
#[tokio::test(flavor = "multi_thread")]
async fn what_is_not_a_command_is_refused() {
    let world = World::new().await;
    assert!(call(&world.core, "no_such_command", json!({}), &nobody()).is_none());

    let missing = json!({ "scopeId": world.scope_id, "groupIdHex": world.group_id_hex });
    let refused = world
        .call("send_text_with_client_token", missing, &nobody())
        .await
        .expect_err("refused");
    assert!(
        refused
            .as_str()
            .is_some_and(|text| text.contains("missing field `text`")),
        "{refused}"
    );

    // The command's own refusal is JSON as the front end's `OpenError` is.
    let closed = json!({
        "scopeId": "18446744073709551615",
        "groupIdHex": world.group_id_hex,
        "text": "To nobody",
        "tags": [],
        "clientToken": "second",
    });
    let refused = world
        .call("send_text_with_client_token", closed, &nobody())
        .await
        .expect_err("refused");
    assert_eq!(refused["code"], "scopeClosed", "{refused}");

    world.core.runtime().shut_down().await;
}
