// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio.rs (the mock mesh). White Noise has no radio.
//! Mock radios on a mock mesh, and mock USB ports: the `Radio` interface in memory.

use std::time::Duration;

use peoples_chat_lib::radio::{
    ContactKind, MAX_TEXT_BYTES, MOCK_SETTINGS, Mesh, MockMesh, MockPorts, Radio, RadioError,
    RadioEvent, RadioPorts, RadioSettings,
};

use crate::next_event;

#[tokio::test]
async fn mock_radios_exchange_text_and_confirm_delivery() {
    let mesh = MockMesh::new();
    let ada = mesh.radio("Ada");
    let bea = mesh.radio("Bea");
    let mut ada_events = ada.events();
    let mut bea_events = bea.events();

    let info = ada.info().await.unwrap();
    assert_eq!(info.public_key, ada.public_key());
    assert_eq!(info.name, "Ada");
    assert_eq!(info.mesh, Mesh::MeshCore);
    assert_eq!(info.settings, MOCK_SETTINGS);
    let contacts = ada.contacts().await.unwrap();
    assert_eq!(contacts.len(), 1);
    assert_eq!(contacts[0].public_key, bea.public_key());
    assert_eq!(contacts[0].name, "Bea");
    assert_eq!(contacts[0].kind, ContactKind::Chat);

    let sent = ada
        .send_text(bea.public_key(), "Storm tonight")
        .await
        .unwrap();
    match next_event(&mut bea_events).await {
        RadioEvent::TextReceived {
            from_prefix,
            from,
            text,
            sent_at,
            ..
        } => {
            assert_eq!(from_prefix, &ada.public_key()[..12]);
            assert_eq!(from.as_deref(), Some(ada.public_key()));
            assert_eq!(text, "Storm tonight");
            // Whole seconds, as the mesh carries them.
            assert_eq!(sent_at % 1000, 0);
        }
        other => panic!("expected a message, got {other:?}"),
    }
    assert_eq!(
        next_event(&mut ada_events).await,
        RadioEvent::Delivered { ack: sent.ack }
    );

    // Out of range, a message goes out but never arrives, and nothing confirms it.
    mesh.set_in_range(bea.public_key(), false);
    ada.send_text(bea.public_key(), "Are you there?")
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(200), bea_events.recv())
            .await
            .is_err()
    );
    assert!(ada_events.try_recv().is_err());
    mesh.set_in_range(bea.public_key(), true);
    bea.advertise();
    assert_eq!(
        next_event(&mut ada_events).await,
        RadioEvent::ContactHeard {
            public_key: bea.public_key().to_owned()
        }
    );
}

#[tokio::test]
async fn mock_radios_say_what_is_wrong() {
    let mesh = MockMesh::new();
    let ada = mesh.radio("Ada");
    let bea = mesh.radio("Bea");
    let mut events = ada.events();

    assert!(matches!(
        ada.send_text("00ff", "Hi").await,
        Err(RadioError::UnknownContact(_))
    ));
    let long = "x".repeat(MAX_TEXT_BYTES + 1);
    assert!(matches!(
        ada.send_text(bea.public_key(), &long).await,
        Err(RadioError::TooLong {
            max: MAX_TEXT_BYTES
        })
    ));
    assert!(matches!(
        ada.send_text(bea.public_key(), "a\0b").await,
        Err(RadioError::InvalidText)
    ));

    ada.disconnect().await.unwrap();
    assert_eq!(next_event(&mut events).await, RadioEvent::Disconnected);
    assert!(matches!(ada.info().await, Err(RadioError::NotConnected)));
    assert!(matches!(
        ada.contacts().await,
        Err(RadioError::NotConnected)
    ));
    assert!(matches!(
        ada.set_contact(bea.public_key(), "Bea").await,
        Err(RadioError::NotConnected)
    ));
    assert!(matches!(
        ada.send_text(bea.public_key(), "Hi").await,
        Err(RadioError::NotConnected)
    ));
}

#[tokio::test]
async fn mock_radios_report_their_mesh_and_settings() {
    let mesh = MockMesh::new();
    let other_preset = RadioSettings {
        frequency_mhz: 868.0,
        ..MOCK_SETTINGS
    };
    let elsewhere = mesh.radio_with("Elsewhere", other_preset);
    assert_eq!(elsewhere.info().await.unwrap().settings, other_preset);

    let meshtastic = mesh.meshtastic_radio("Tasha");
    assert_eq!(meshtastic.mesh(), Mesh::Meshtastic);
    let info = meshtastic.info().await.unwrap();
    assert_eq!(info.mesh, Mesh::Meshtastic);
    let details = info.meshtastic.expect("a Meshtastic radio's details");
    assert_eq!(details.preset.as_deref(), Some("LONG_FAST"));
    assert_eq!(details.region.as_deref(), Some("EU_868"));
    // A MeshCore radio has none.
    assert_eq!(elsewhere.info().await.unwrap().meshtastic, None);
    assert_ne!(elsewhere.public_key(), meshtastic.public_key());
}

#[tokio::test]
async fn mock_ports_list_open_and_lose_their_radios() {
    let mesh = MockMesh::new();
    let ada = mesh.radio("Ada");
    let bea = mesh.radio("Bea");
    let ports = MockPorts::new();
    ports.plug("/dev/cu.usbmodem1101", &ada);
    ports.plug_other("/dev/cu.usbserial-0001", "CP2102 USB to UART");

    let listed = ports.list().await.unwrap();
    let paths: Vec<&str> = listed.iter().map(|port| port.path.as_str()).collect();
    assert_eq!(paths, ["/dev/cu.usbmodem1101", "/dev/cu.usbserial-0001"]);
    assert_eq!(listed[0].description.as_deref(), Some("Mock radio"));
    assert_eq!(listed[1].description.as_deref(), Some("CP2102 USB to UART"));

    // The radio on a port is the one plugged in.
    let opened = ports.open("/dev/cu.usbmodem1101").await.unwrap();
    assert_eq!(opened.info().await.unwrap().public_key, ada.public_key());
    // A device that isn't a radio doesn't answer as one; a port that isn't there fails at once.
    assert!(matches!(
        ports.open("/dev/cu.usbserial-0001").await.err(),
        Some(RadioError::Timeout)
    ));
    assert!(matches!(
        ports.open("/dev/cu.nothing").await.err(),
        Some(RadioError::Link(_))
    ));
    assert_eq!(
        ports.opened(),
        [
            "/dev/cu.usbmodem1101",
            "/dev/cu.usbserial-0001",
            "/dev/cu.nothing"
        ]
    );

    // Pulling the cable ends the link; plugging it in again and opening it brings the radio back.
    let mut events = opened.events();
    ports.unplug("/dev/cu.usbmodem1101");
    assert_eq!(next_event(&mut events).await, RadioEvent::Disconnected);
    assert!(matches!(
        opened.send_text(bea.public_key(), "Hi").await,
        Err(RadioError::NotConnected)
    ));
    assert_eq!(ports.list().await.unwrap().len(), 1);
    ports.plug("/dev/cu.usbmodem2101", &ada);
    let again = ports.open("/dev/cu.usbmodem2101").await.unwrap();
    again.send_text(bea.public_key(), "Back").await.unwrap();
}
