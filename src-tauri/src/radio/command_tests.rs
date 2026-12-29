// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_reach.rs (the reach as the interface sees
// it). Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! `radioState`, `chatReach`, `radioMessages` and `openRadioChanges` over a real runtime and a relay in this process.
//! Sending by radio is in tests/radio_sending.rs.

use std::sync::Arc;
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
    radio::{MockMesh, MockPorts, view::ChatReachView},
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
    /// The computer's USB ports, with mock radios.
    ports: MockPorts,
}

impl Kit {
    async fn new() -> Self {
        Self::with_ports(true).await
    }

    /// Without ports, as on a phone.
    async fn phone() -> Self {
        Self::with_ports(false).await
    }

    async fn with_ports(computer: bool) -> Self {
        let ports = MockPorts::new();
        let state = RadioPortsState(
            computer.then(|| Arc::new(ports.clone()) as Arc<dyn crate::radio::RadioPorts>),
        );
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
            .manage(state)
            .build(mock_context(noop_assets()))
            .expect("build");
        Self {
            _app_data: app_data,
            relay,
            _turn: turn,
            owner,
            app,
            ports,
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

    /// The recovery of the connection that the scope's radio path asks.
    fn connectivity(&self, scope: U64Text) -> crate::connectivity::Connectivity {
        let session = self.app.state::<SessionState>();
        let scope = session.scope(scope.into()).expect("the scope");
        scope.around().connectivity.clone()
    }

    async fn state(&self, scope: U64Text) -> Result<RadioState, OpenError> {
        radio_state(scope, self.app.state(), self.app.state(), self.app.state()).await
    }

    async fn reach(&self, scope: U64Text, group: &str) -> Result<ChatReachView, OpenError> {
        chat_reach(
            scope,
            group.to_owned(),
            self.app.state(),
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    async fn messages(&self, scope: U64Text, group: &str) -> Result<Vec<MessageRadio>, OpenError> {
        radio_messages(
            scope,
            group.to_owned(),
            self.app.state(),
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    async fn ports_listed(&self, scope: U64Text) -> Result<Vec<RadioPortView>, OpenError> {
        self.ports_by(scope, None).await
    }

    async fn ports_by(
        &self,
        scope: U64Text,
        link: Option<RadioLinkView>,
    ) -> Result<Vec<RadioPortView>, OpenError> {
        radio_ports(
            scope,
            link,
            self.app.state(),
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    async fn pair(&self, scope: U64Text, port: &str) -> Result<(), OpenError> {
        pair_radio(
            scope,
            port.to_owned(),
            self.app.state(),
            self.app.state(),
            self.app.state(),
        )
        .await
    }

    async fn forget(&self, scope: U64Text) -> Result<(), OpenError> {
        forget_radio(scope, self.app.state(), self.app.state(), self.app.state()).await
    }

    async fn contacts(&self, scope: U64Text) -> Result<RadioContactsView, OpenError> {
        radio_contacts(scope, self.app.state(), self.app.state(), self.app.state()).await
    }

    /// The radio's state once `check` holds for it.
    async fn state_until(
        &self,
        scope: U64Text,
        what: &str,
        check: impl Fn(&Value) -> bool,
    ) -> Value {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let state = wire(self.state(scope).await.expect("the radio's state"));
            if check(&state) {
                return state;
            }
            assert!(Instant::now() < deadline, "{what}: {state}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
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
            "canPair": true,
            "pairsBy": ["usb"],
            "sharing": true,
            "inRangeNotices": false,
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

/// A relay outage while the network stays up (#1042): once MDK's liveness says the relay is connected again after it had
/// counted as gone, the account's radio path asks the app's connectivity recovery, as the network's return does. Nothing
/// tells the app that the network came back.
#[tokio::test(flavor = "multi_thread")]
async fn a_relay_back_after_an_outage_asks_the_connectivity_recovery() {
    let kit = Kit::new().await;
    let account = kit.account().await;
    let scope = kit.activate(&account).await;
    let connectivity = kit.connectivity(scope);
    connectivity.follow(kit.owner.clone());
    let group = "ab".repeat(32);
    let reach_until = async |expected: &str| {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            let reach = wire(kit.reach(scope, &group).await.expect("reach"));
            if reach["reach"] == expected {
                return;
            }
            assert!(Instant::now() < deadline, "not {expected}: {reach}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    reach_until("internet").await;

    kit.relay.set_offline(true);
    reach_until("unreachable").await;
    // The start of the runtime may have asked already; the outage asks nothing.
    let before = connectivity.requested();
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(connectivity.requested(), before);

    kit.relay.set_offline(false);
    let back = Instant::now();
    reach_until("internet").await;
    while connectivity.requested() == before {
        assert!(
            back.elapsed() < Duration::from_secs(15),
            "the recovery was not asked for"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(connectivity.requested(), before + 1);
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

const RADIO_PORT: &str = "/dev/cu.usbmodem1101";
const MOVED_PORT: &str = "/dev/cu.usbmodem2101";
const OTHER_PORT: &str = "/dev/cu.usbserial-0001";

/// The problem a pairing command failed with.
fn problem<T>(result: Result<T, OpenError>) -> RadioPairingProblem {
    match result {
        Err(OpenError::Command(CommandError::RadioPairing { problem })) => problem,
        Err(other) => panic!("expected a pairing problem, got {}", wire(other)),
        Ok(_) => panic!("expected a pairing problem"),
    }
}

/// Pairing over USB with mock radios on mock ports (adapted from the earlier client's core/tests/radio_pairing.rs): the
/// ports, the refusals, the radio with its port and preset, its link dropping and coming back, and forgetting it.
#[tokio::test(flavor = "multi_thread")]
async fn pairs_a_radio_on_a_usb_port_opens_it_again_and_forgets_it() {
    let kit = Kit::new().await;
    let account = kit.account().await;
    let scope = kit.activate(&account).await;
    let mesh = MockMesh::new();
    let radio = mesh.radio("Ada's radio");
    kit.ports.plug(RADIO_PORT, &radio);
    kit.ports.plug_other(OTHER_PORT, "CP2102 USB to UART");
    let (opened, mut changes) = kit.changes(scope).await;
    let opened = opened.expect("open the radio's changes");

    assert_eq!(
        wire(kit.ports_listed(scope).await.expect("the ports")),
        json!([
            {"path": RADIO_PORT, "description": "Mock radio", "link": "usb", "signalDbm": null},
            {"path": OTHER_PORT, "description": "CP2102 USB to UART", "link": "usb", "signalDbm": null},
        ])
    );
    // By link (#1045): the same USB ports, and no Bluetooth on a computer that pairs over USB alone (Windows, Linux).
    assert_eq!(
        kit.ports_by(scope, Some(RadioLinkView::Usb))
            .await
            .expect("the USB ports")
            .len(),
        2
    );
    assert!(
        kit.ports_by(scope, Some(RadioLinkView::Bluetooth))
            .await
            .expect("no Bluetooth")
            .is_empty()
    );
    // A device that isn't a radio doesn't answer, and a port that went can't be paired.
    assert_eq!(
        problem(kit.pair(scope, OTHER_PORT).await),
        RadioPairingProblem::NoAnswer
    );
    assert_eq!(
        problem(kit.pair(scope, "/dev/cu.gone").await),
        RadioPairingProblem::PortGone
    );
    assert_eq!(
        wire(kit.state(scope).await.expect("state"))["radio"],
        json!(null)
    );

    kit.pair(scope, RADIO_PORT).await.expect("pair");
    let state = wire(kit.state(scope).await.expect("state"));
    assert_eq!(
        state["radio"],
        json!({
            "mesh": "meshcore",
            "name": "Ada's radio",
            "publicKey": radio.public_key(),
            "connected": true,
            "connection": "connected",
            "port": RADIO_PORT,
            "link": "usb",
            "frequencyKhz": 869_618,
            "bandwidthHz": 62_500,
            "spreadingFactor": 8,
            "codingRate": 8,
            "expectedPreset": true,
            // What the radio told of itself when its link opened (#1071); a radio on USB has no link checks, so no battery.
            "model": "Mock radio",
            "firmware": "mock",
            "battery": null,
        })
    );
    // The front end hears of it.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        let message = tokio::time::timeout(left, changes.recv())
            .await
            .expect("a `radio` change in time")
            .expect("a message");
        kit.app
            .state::<SubscriptionRegistry>()
            .acknowledge(opened.sub_id.into());
        if message["data"]["kind"] == "radio" {
            break;
        }
    }
    // Pairing it again changes nothing.
    let opened_ports = kit.ports.opened().len();
    kit.pair(scope, RADIO_PORT).await.expect("pair again");
    assert_eq!(kit.ports.opened().len(), opened_ports);

    // The radio restarts: the app looks for it until it is back, also on another port with its serial number.
    let session = kit.app.state::<SessionState>();
    session
        .scope(scope.into())
        .expect("the scope")
        .radio()
        .current()
        .expect("the path")
        .set_reconnect_wait(Duration::from_millis(50));
    kit.ports.unplug(RADIO_PORT);
    let looking = kit
        .state_until(scope, "looking for it", |state| {
            state["radio"]["connection"] == "connecting"
        })
        .await;
    assert_eq!(looking["radio"]["port"], RADIO_PORT);
    assert_eq!(looking["radio"]["connected"], false);
    kit.ports.plug(MOVED_PORT, &radio);
    let back = kit
        .state_until(scope, "back on the other port", |state| {
            state["radio"]["connection"] == "connected"
        })
        .await;
    assert_eq!(back["radio"]["port"], MOVED_PORT);

    // Forgotten: the app stops using it and stops looking for it.
    kit.forget(scope).await.expect("forget");
    assert_eq!(
        wire(kit.state(scope).await.expect("state"))["radio"],
        json!(null)
    );
    kit.ports.unplug(MOVED_PORT);
    kit.ports.plug(RADIO_PORT, &radio);
    let opened_ports = kit.ports.opened().len();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        kit.ports.opened().len(),
        opened_ports,
        "nothing looks for it"
    );
}

/// The paired radio is remembered with the account: when the account becomes active again, its new scope opens the radio
/// by itself, before anything asks for the radio.
#[tokio::test(flavor = "multi_thread")]
async fn the_paired_radio_is_opened_again_when_its_account_becomes_active() {
    let kit = Kit::new().await;
    let first = kit.account().await;
    let second = kit.account().await;
    let mesh = MockMesh::new();
    let radio = mesh.radio("Ada's radio");
    kit.ports.plug(RADIO_PORT, &radio);
    let scope = kit.activate(&first).await;
    kit.pair(scope, RADIO_PORT).await.expect("pair");

    // Another account: it has no radio of its own, and nothing is opened for it.
    let other = kit.activate(&second).await;
    let session = kit.app.state::<SessionState>();
    let ports = kit.app.state::<RadioPortsState>();
    let lease = kit.owner.lease().expect("lease");
    let other_scope = session.scope(other.into()).expect("the scope");
    radio::scope::open_if_paired(&other_scope, &lease, &ports).await;
    assert!(
        other_scope.radio().current().is_none(),
        "nothing paired, nothing opened"
    );

    // Back to the first: its radio opens again.
    let again = kit.activate(&first).await;
    let scope = session.scope(again.into()).expect("the scope");
    let opened = kit.ports.opened().len();
    radio::scope::open_if_paired(&scope, &lease, &ports).await;
    drop(lease);
    let path = scope.radio().current().expect("the path opened");
    let deadline = Instant::now() + Duration::from_secs(10);
    while path.status().radio.map(|radio| radio.connection) != Some(radio::Connection::Connected) {
        assert!(Instant::now() < deadline, "the paired radio opened again");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(kit.ports.opened().len() > opened);
}

/// A phone has no ports: nothing to list or pair, and the Radio row is not offered.
#[tokio::test(flavor = "multi_thread")]
async fn a_device_without_ports_cant_pair() {
    let kit = Kit::phone().await;
    let account = kit.account().await;
    let scope = kit.activate(&account).await;
    assert_eq!(
        wire(kit.state(scope).await.expect("state"))["canPair"],
        false
    );
    assert_eq!(
        problem(kit.ports_listed(scope).await),
        RadioPairingProblem::CantPair
    );
    assert_eq!(
        problem(kit.pair(scope, RADIO_PORT).await),
        RadioPairingProblem::CantPair
    );
}

/// Without contacts with radios: MeshCore with none, and nobody heard.
#[tokio::test(flavor = "multi_thread")]
async fn the_contacts_without_radios() {
    let kit = Kit::new().await;
    let account = kit.account().await;
    let scope = kit.activate(&account).await;
    assert_eq!(
        wire(kit.contacts(scope).await.expect("contacts")),
        json!({
            "directContacts": 0,
            "byMesh": [{"mesh": "meshcore", "contacts": 0}],
            "onSeveralMeshes": 0,
            "onExpectedPreset": 0,
            "heard": [],
        })
    );
    let other = kit.account().await;
    kit.activate(&other).await;
    assert_eq!(
        kit.contacts(scope).await.err(),
        Some(OpenError::SCOPE_CLOSED)
    );
}

/// The two radio switches of the settings (#1046): "Share my radio address" (on unless turned off) and "A contact comes
/// within radio range" (off unless turned on). Each change is in `radioState` and told as a `radio` change, and both are
/// kept in the account's radio store, so a path opened again after the runtime stopped has them.
#[tokio::test(flavor = "multi_thread")]
async fn the_radio_switches_change_the_state_and_are_kept() {
    let kit = Kit::new().await;
    let account = kit.account().await;
    let scope = kit.activate(&account).await;
    let (opened, mut changes) = kit.changes(scope).await;
    let opened = opened.expect("open the radio's changes");
    let state = wire(kit.state(scope).await.expect("state"));
    assert_eq!(
        (&state["sharing"], &state["inRangeNotices"]),
        (&json!(true), &json!(false))
    );

    set_radio_in_range_notices(
        scope,
        true,
        kit.app.state(),
        kit.app.state(),
        kit.app.state(),
    )
    .await
    .expect("turn the notices on");
    let message = tokio::time::timeout(Duration::from_secs(10), changes.recv())
        .await
        .expect("a change in time")
        .expect("a message");
    assert_eq!(message["data"], json!({"kind": "radio"}), "{message}");
    kit.app
        .state::<SubscriptionRegistry>()
        .acknowledge(opened.sub_id.into());
    set_radio_sharing(
        scope,
        false,
        kit.app.state(),
        kit.app.state(),
        kit.app.state(),
    )
    .await
    .expect("stop sharing");
    let state = wire(kit.state(scope).await.expect("state"));
    assert_eq!(
        (&state["sharing"], &state["inRangeNotices"]),
        (&json!(false), &json!(true))
    );

    // The runtime stops and starts again: a new path. (That the store's file keeps them is in store_tests.rs.)
    let session = kit.app.state::<SessionState>();
    let held = session.scope(scope.into()).expect("the scope");
    kit.owner.suspend().await;
    let deadline = Instant::now() + Duration::from_secs(30);
    while held.radio().holds() {
        assert!(Instant::now() < deadline, "the path is let go");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    kit.owner.resume().await.expect("resume");
    let state = wire(kit.state(scope).await.expect("state"));
    assert_eq!(
        (&state["sharing"], &state["inRangeNotices"]),
        (&json!(false), &json!(true))
    );
}
