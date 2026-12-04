// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_reach.rs (the reach as the interface sees
// it). Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! `radioState`, `chatReach`, `radioMessages` and `openRadioChanges` over a real runtime and a relay in this process.
//! Sending by radio is in tests/radio_sending.rs.

use std::time::Duration;

use cgka_traits::TransportEndpoint;
use marmot_app::AccountSetupRequest;
use serde_json::{Value, json};
use tauri::{
    App, Manager,
    ipc::{Channel, InvokeResponseBody},
    test::{MockRuntime, mock_builder, mock_context, noop_assets},
};
use tokio::sync::mpsc;
use tokio::time::Instant;

use super::*;
use crate::{
    commands::chats::command_tests::{TURN, relay},
    error::CommandError,
    radio::view::ChatReachView,
    runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    },
    scope::ScopeAccount,
};

type Messages = mpsc::UnboundedReceiver<Value>;

struct Kit {
    _app_data: tempfile::TempDir,
    relay: relay::TestRelay,
    _turn: tokio::sync::MutexGuard<'static, ()>,
    owner: AppRuntime,
    app: App<MockRuntime>,
}

impl Kit {
    async fn new() -> Self {
        let turn = TURN.lock().await;
        let relay = relay::TestRelay::start().await;
        let app_data = tempfile::tempdir().expect("temporary directory");
        let config = testing::config(vec![relay.url().to_owned()], MemorySecretStore::default());
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        let registry = SubscriptionRegistry::new(owner.subscribe());
        let app = mock_builder()
            .manage(owner.clone())
            .manage(SessionState::new(registry.clone()))
            .manage(registry)
            .build(mock_context(noop_assets()))
            .expect("build");
        Self {
            _app_data: app_data,
            relay,
            _turn: turn,
            owner,
            app,
        }
    }

    async fn account(&self) -> ScopeAccount {
        let relays = vec![TransportEndpoint(self.relay.url().to_owned())];
        let runtime = self.owner.lease().expect("lease").runtime.clone();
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
        ScopeAccount {
            account_ref: account.label,
            account_id_hex: account.account_id_hex,
        }
    }

    async fn activate(&self, account: &ScopeAccount) -> U64Text {
        let session = self.app.state::<SessionState>();
        let scope = session.activate(session.request(), account.clone()).await;
        scope.expect("activate").id().wire()
    }

    async fn state(&self, scope: U64Text) -> Result<RadioState, OpenError> {
        radio_state(scope, self.app.state(), self.app.state()).await
    }

    async fn reach(&self, scope: U64Text, group: &str) -> Result<ChatReachView, OpenError> {
        chat_reach(scope, group.to_owned(), self.app.state(), self.app.state()).await
    }

    async fn messages(&self, scope: U64Text, group: &str) -> Result<Vec<MessageRadio>, OpenError> {
        radio_messages(scope, group.to_owned(), self.app.state(), self.app.state()).await
    }

    async fn changes(
        &self,
        scope: U64Text,
    ) -> (Result<OpenedSubscription<RadioChange>, OpenError>, Messages) {
        let (sender, messages) = mpsc::unbounded_channel();
        let channel = SubscriptionChannel(Channel::new(move |body| {
            if let InvokeResponseBody::Json(text) = body {
                let _ = sender.send(serde_json::from_str(&text).expect("JSON"));
            }
            Ok(())
        }));
        let opened = open_radio_changes(
            scope,
            channel,
            self.app.state(),
            self.app.state(),
            self.app.state(),
        )
        .await;
        (opened, messages)
    }
}

fn wire(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("serialise")
}

#[tokio::test(flavor = "multi_thread")]
async fn without_a_radio_the_state_is_empty_and_a_chat_goes_by_the_relays() {
    let kit = Kit::new().await;
    let account = kit.account().await;
    let scope = kit.activate(&account).await;
    let (opened, mut changes) = kit.changes(scope).await;
    let opened = opened.expect("open the radio's changes");
    assert_eq!(wire(&opened.snapshot), json!({"kind": "radio"}));

    assert_eq!(
        wire(kit.state(scope).await.expect("the radio's state")),
        json!({
            "radio": null,
            "airtime": {"usedMs": 0, "capMs": 36_000, "left": true, "freesAtMs": null},
            "transmissions": [],
        })
    );
    // A chat that isn't direct: the internet while the relay is up, and never radio.
    let group = "ab".repeat(32);
    let reach = kit
        .reach(scope, &group.to_uppercase())
        .await
        .expect("reach");
    assert_eq!(
        wire(reach),
        json!({"reach": "internet", "radioIssue": null})
    );
    assert!(
        kit.messages(scope, &group)
            .await
            .expect("messages")
            .is_empty()
    );
    assert!(matches!(
        kit.reach(scope, "not hex").await,
        Err(OpenError::Command(CommandError::InvalidHex { .. }))
    ));

    // The relay goes away. Once MDK reports it gone for long enough, the chat can't be reached, and that is told.
    kit.relay.set_offline(true);
    let deadline = Instant::now() + Duration::from_secs(60);
    let changed = loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let message = tokio::time::timeout(left, changes.recv())
            .await
            .expect("a change of reach in time")
            .expect("a message");
        assert_eq!(message["type"], "update", "{message}");
        let registry = kit.app.state::<SubscriptionRegistry>();
        registry.acknowledge(opened.sub_id.into());
        if message["data"]["kind"] == "reach" {
            break message["data"].clone();
        }
    };
    assert_eq!(
        changed,
        json!({"kind": "reach", "groupIdHex": group, "reach": {"reach": "unreachable", "radioIssue": null}})
    );
    let reach = kit.reach(scope, &group).await.expect("reach");
    assert_eq!(
        wire(reach),
        json!({"reach": "unreachable", "radioIssue": null})
    );
}

/// A phone suspends the app: MDK's runtime stops, the scope lets go of the radio path and all it held of that runtime, and
/// opens a new one over the next runtime when next asked.
#[tokio::test(flavor = "multi_thread")]
async fn the_path_is_let_go_when_the_runtime_stops_and_opened_again_after() {
    let kit = Kit::new().await;
    let account = kit.account().await;
    let scope_id = kit.activate(&account).await;
    kit.state(scope_id).await.expect("the radio's state");
    let session = kit.app.state::<SessionState>();
    let scope = session.scope(scope_id.into()).expect("the scope");
    let first = scope.radio().current().expect("an open path");

    kit.owner.suspend().await;
    let deadline = Instant::now() + Duration::from_secs(30);
    while scope.radio().holds() {
        assert!(Instant::now() < deadline, "the path is let go");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!first.following());
    drop(first);

    kit.owner.resume().await.expect("resume");
    kit.state(scope_id).await.expect("the radio's state again");
    let second = scope.radio().current().expect("a new path");
    assert!(second.following());
}

#[tokio::test(flavor = "multi_thread")]
async fn another_accounts_scope_is_refused() {
    let kit = Kit::new().await;
    let first = kit.account().await;
    let second = kit.account().await;
    let old = kit.activate(&first).await;
    kit.state(old).await.expect("the first account's radio");
    kit.activate(&second).await;
    assert_eq!(kit.state(old).await.err(), Some(OpenError::SCOPE_CLOSED));
    assert_eq!(
        kit.reach(old, &"ab".repeat(32)).await.err(),
        Some(OpenError::SCOPE_CLOSED)
    );
    assert_eq!(
        kit.messages(old, &"ab".repeat(32)).await.err(),
        Some(OpenError::SCOPE_CLOSED)
    );
    assert_eq!(
        kit.changes(old).await.0.err(),
        Some(OpenError::SCOPE_CLOSED)
    );
}
