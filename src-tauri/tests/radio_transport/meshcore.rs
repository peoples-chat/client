// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio.rs (MeshCore), core/tests/issue_132_radio_over_tcp.rs,
// core/tests/issue_35_radio_contacts.rs (the adapter's contacts) and core/tests/issue_135_ble_link.rs (the link that goes
// quiet). White Noise has no radio.
//! `MeshCoreRadio` through meshcore-rs: against a companion radio in the test that answers in MeshCore firmware v1.18.0's
//! frame layouts, and against fake companion radios over TCP (`peoples-chat-fake-radio`).

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use meshcore_rs::MeshCore;
use meshcore_rs::commands::CommandHandler;
use meshcore_rs::events::{Contact, EventDispatcher};
use meshcore_rs::reader::MessageReader;
use peoples_chat_fake_radio::{Config, FakeRadio, Settings, SettingsAnswer, pair, put_in_range};
use peoples_chat_lib::radio::{
    ContactKind, MAX_TEXT_BYTES, Mesh, MeshCoreRadio, Radio, RadioContact, RadioError, RadioEvent,
    RadioSettings, Sent,
};
use tokio::sync::mpsc;

use crate::next_event;

// Against a companion radio in memory.

/// Bea's radio: a contact of the radio, with a known route.
const BEA_KEY: [u8; 32] = [
    0xbe, 0xa0, 0x11, 0x22, 0x33, 0x44, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
];
/// The radio's own key.
const OWN_KEY: [u8; 32] = [0xad; 32];
/// The code the radio expects to confirm its sent message with.
const EXPECTED_ACK: [u8; 4] = [0xa1, 0xb2, 0xc3, 0xd4];

/// A companion radio in a test: it answers meshcore-rs's commands with frames laid out as MeshCore firmware v1.18.0 sends
/// them (`examples/companion_radio/MyMesh.cpp`).
struct InMemoryRadio {
    reader: Arc<MessageReader>,
    /// Message frames waiting for the app to collect them.
    waiting: Mutex<VecDeque<Vec<u8>>>,
    /// The route to Bea's radio: its length byte and its hashes.
    route: Mutex<(u8, Vec<u8>)>,
}

impl InMemoryRadio {
    /// Starts the radio, and returns it with the handler and dispatcher an app talks to.
    fn start() -> (
        Arc<Self>,
        Arc<tokio::sync::Mutex<CommandHandler>>,
        Arc<EventDispatcher>,
    ) {
        let (to_radio, mut from_app) = mpsc::channel::<Vec<u8>>(64);
        let dispatcher = Arc::new(EventDispatcher::new());
        let reader = Arc::new(MessageReader::new(dispatcher.clone()));
        let commands = Arc::new(tokio::sync::Mutex::new(CommandHandler::new(
            to_radio,
            dispatcher.clone(),
            reader.clone(),
        )));
        let radio = Arc::new(Self {
            reader,
            waiting: Mutex::new(VecDeque::new()),
            // One hop.
            route: Mutex::new((1, vec![0x42])),
        });
        let answering = radio.clone();
        tokio::spawn(async move {
            while let Some(command) = from_app.recv().await {
                // meshcore-rs listens for the answer only after it has written the command, so a radio that answers at
                // once would be missed.
                tokio::time::sleep(Duration::from_millis(20)).await;
                for frame in answering.answer(&command) {
                    answering.push(frame).await;
                }
            }
        });
        (radio, commands, dispatcher)
    }

    /// Sends a frame to the app, as the radio would over its link.
    async fn push(&self, frame: Vec<u8>) {
        self.reader.handle_rx(frame).await.unwrap();
    }

    fn answer(&self, command: &[u8]) -> Vec<Vec<u8>> {
        match command[0] {
            1 => vec![self_info()],
            22 => vec![device_info()],
            4 => vec![
                [&[2u8][..], &1u32.to_le_bytes()].concat(),
                contact(&self.route.lock().unwrap()),
                [&[4u8][..], &1_795_300_000u32.to_le_bytes()].concat(),
            ],
            2 => {
                // 02 | txt_type | attempt | timestamp | 6-byte recipient prefix | text
                if command[7..13] == BEA_KEY[..6] {
                    // SENT: direct, expected ACK, suggested timeout 3000 ms.
                    vec![[&[6u8, 0][..], &EXPECTED_ACK, &3000u32.to_le_bytes()].concat()]
                } else {
                    vec![vec![1, 2]] // ERR NOT_FOUND
                }
            }
            10 => vec![
                self.waiting
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or_else(|| vec![10]), // NO_MORE_MESSAGES
            ],
            _ => vec![vec![1, 1]], // ERR UNSUPPORTED_CMD
        }
    }
}

/// SELF_INFO: Ada's radio on MeshCore's EU/UK narrow preset (869.618 MHz, 62.5 kHz, SF 8, CR 8).
fn self_info() -> Vec<u8> {
    let mut frame = vec![5, 1, 22, 22];
    frame.extend_from_slice(&OWN_KEY);
    frame.extend_from_slice(&0i32.to_le_bytes()); // lat
    frame.extend_from_slice(&0i32.to_le_bytes()); // lon
    frame.extend_from_slice(&[0, 0, 0, 0]); // multi_acks, loc policy, telemetry, manual add
    frame.extend_from_slice(&869_618u32.to_le_bytes()); // kHz
    frame.extend_from_slice(&62_500u32.to_le_bytes()); // Hz
    frame.extend_from_slice(&[8, 8]);
    frame.extend_from_slice(b"Ada radio");
    frame
}

/// DEVICE_INFO: firmware code 14 (v1.18.0), a Heltec V3.
fn device_info() -> Vec<u8> {
    let mut frame = vec![13, 14, 175, 40];
    frame.extend_from_slice(&0u32.to_le_bytes()); // BLE PIN
    frame.extend_from_slice(&padded(b"15 Oct 2026", 12));
    frame.extend_from_slice(&padded(b"Heltec V3", 40));
    frame.extend_from_slice(&padded(b"v1.18.0", 20));
    frame.extend_from_slice(&[0, 0]); // client repeat, path hash mode
    frame
}

/// CONTACT: Bea's radio, a chat node with the route `(out_path_len, out_path)`.
fn contact((path_len, path): &(u8, Vec<u8>)) -> Vec<u8> {
    let mut frame = vec![3];
    frame.extend_from_slice(&BEA_KEY);
    frame.extend_from_slice(&[1, 0, *path_len]); // type chat, flags, out_path_len
    frame.extend_from_slice(&padded(path, 64));
    frame.extend_from_slice(&padded(b"Bea", 32));
    frame.extend_from_slice(&1_795_299_000u32.to_le_bytes()); // last advert
    frame.extend_from_slice(&0i32.to_le_bytes());
    frame.extend_from_slice(&0i32.to_le_bytes());
    frame.extend_from_slice(&1_795_300_000u32.to_le_bytes()); // lastmod
    frame
}

/// CONTACT_MSG_RECV_V3 from Bea: SNR 7.25 dB, sent at 1795300100.
fn message_from_bea(text: &str) -> Vec<u8> {
    message_from_bea_by(text, 0xff) // arrived along a known route
}

/// A message from Bea whose path length byte is `path_len`.
fn message_from_bea_by(text: &str, path_len: u8) -> Vec<u8> {
    let mut frame = vec![16, 29, 0, 0]; // snr x4, two reserved bytes
    frame.extend_from_slice(&BEA_KEY[..6]);
    frame.extend_from_slice(&[path_len, 0]); // path_len; txt_type plain
    frame.extend_from_slice(&1_795_300_100u32.to_le_bytes());
    frame.extend_from_slice(text.as_bytes());
    frame
}

fn padded(bytes: &[u8], len: usize) -> Vec<u8> {
    let mut padded = bytes.to_vec();
    padded.resize(len, 0);
    padded
}

/// #1070: the hops of a contact's route come from its route length byte (`out_path_len`), whose top two bits hold the
/// size of each hop's hash. A PATH_UPDATED push carries only the contact's key, so the adapter reads the route again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn meshcore_radio_tells_the_hops_of_a_contacts_route() {
    let (fake, commands, dispatcher) = InMemoryRadio::start();
    let bea = hex::encode(BEA_KEY);
    // Two hops, with hashes of two bytes each.
    *fake.route.lock().unwrap() = (0x42, vec![0xa1, 0xa2, 0xb1, 0xb2]);
    let radio = MeshCoreRadio::over(commands, &dispatcher).await.unwrap();
    let mut events = radio.events();
    assert_eq!(radio.hops(&bea), Some(2));
    assert_eq!(radio.hops(&bea.to_uppercase()), Some(2));
    assert_eq!(radio.contacts().await.unwrap()[0].hops, Some(2));
    assert_eq!(radio.hops(&hex::encode([0x51; 32])), None);

    for (route, hops) in [((0, vec![]), Some(0)), ((0xff, vec![]), None)] {
        *fake.route.lock().unwrap() = route;
        fake.push([&[0x81u8][..], &BEA_KEY].concat()).await; // PATH_UPDATED
        assert_eq!(
            next_event(&mut events).await,
            RadioEvent::RouteChanged {
                public_key: bea.clone()
            }
        );
        assert_eq!(radio.hops(&bea), hops);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn meshcore_radio_reads_the_companion_protocol() {
    let (fake, commands, dispatcher) = InMemoryRadio::start();
    let radio = MeshCoreRadio::over(commands, &dispatcher).await.unwrap();
    let mut events = radio.events();
    assert_eq!(radio.mesh(), Mesh::MeshCore);

    let info = radio.info().await.unwrap();
    assert_eq!(info.mesh, Mesh::MeshCore);
    assert_eq!(info.public_key, hex::encode(OWN_KEY));
    assert_eq!(info.name, "Ada radio");
    assert_eq!(info.settings.frequency_mhz, 869.618);
    assert_eq!(info.settings.bandwidth_khz, 62.5);
    assert_eq!(
        (info.settings.spreading_factor, info.settings.coding_rate),
        (8, 8)
    );
    assert_eq!(info.settings.tx_power_dbm, 22);
    assert_eq!(info.firmware.as_deref(), Some("v1.18.0"));
    assert_eq!(info.model.as_deref(), Some("Heltec V3"));
    assert_eq!(info.meshtastic, None);

    let contacts = radio.contacts().await.unwrap();
    assert_eq!(contacts.len(), 1);
    assert_eq!(contacts[0].public_key, hex::encode(BEA_KEY));
    assert_eq!(contacts[0].name, "Bea");
    assert_eq!(contacts[0].kind, ContactKind::Chat);
    assert_eq!(contacts[0].last_heard, Some(1_795_299_000));
    assert_eq!(contacts[0].hops, Some(1));
    assert_eq!(radio.hops(&hex::encode(BEA_KEY)), Some(1));

    // Sending: the radio tells which code its confirmation will carry.
    let sent = radio
        .send_text(&hex::encode(BEA_KEY), "Storm tonight")
        .await
        .unwrap();
    assert_eq!(
        sent,
        Sent {
            ack: hex::encode(EXPECTED_ACK),
            timeout: Duration::from_millis(3000),
        }
    );
    // SEND_CONFIRMED: the ACK code and the round trip in ms.
    fake.push([&[0x82u8][..], &EXPECTED_ACK, &1200u32.to_le_bytes()].concat())
        .await;
    assert_eq!(
        next_event(&mut events).await,
        RadioEvent::Delivered {
            ack: hex::encode(EXPECTED_ACK)
        }
    );

    // Receiving: the radio says a message waits, and the adapter collects it.
    fake.waiting
        .lock()
        .unwrap()
        .push_back(message_from_bea("Coming at three"));
    fake.push(vec![0x83]).await; // MSG_WAITING
    assert_eq!(
        next_event(&mut events).await,
        RadioEvent::TextReceived {
            from_prefix: hex::encode(&BEA_KEY[..6]),
            from: Some(hex::encode(BEA_KEY)),
            text: "Coming at three".to_owned(),
            sent_at: 1_795_300_100_000,
            snr: Some(7.25),
            hops: None,
        }
    );

    // A flooded one tells the hops it took (#1081): the low six bits of its path length; the top two are the size of
    // each hop's hash.
    fake.waiting
        .lock()
        .unwrap()
        .push_back(message_from_bea_by("Via two repeaters", 0x42));
    fake.push(vec![0x83]).await; // MSG_WAITING
    match next_event(&mut events).await {
        RadioEvent::TextReceived { text, hops, .. } => {
            assert_eq!(text, "Via two repeaters");
            assert_eq!(hops, Some(2));
        }
        other => panic!("expected a message, got {other:?}"),
    }

    // ADVERT carries the whole key; the adapter names the contact it knows.
    fake.push([&[0x80u8][..], &BEA_KEY].concat()).await;
    assert_eq!(
        next_event(&mut events).await,
        RadioEvent::ContactHeard {
            public_key: hex::encode(BEA_KEY)
        }
    );

    // What the radio would refuse is refused before it is sent.
    let stranger = hex::encode([0x51; 32]);
    assert!(matches!(
        radio.send_text(&stranger, "Hi").await,
        Err(RadioError::UnknownContact(_))
    ));
    let long = "x".repeat(MAX_TEXT_BYTES + 1);
    assert!(matches!(
        radio.send_text(&hex::encode(BEA_KEY), &long).await,
        Err(RadioError::TooLong { .. })
    ));
    assert!(matches!(
        radio.send_text(&hex::encode(BEA_KEY), "a\0b").await,
        Err(RadioError::InvalidText)
    ));

    radio.disconnect().await.unwrap();
    assert_eq!(next_event(&mut events).await, RadioEvent::Disconnected);
    assert!(matches!(radio.info().await, Err(RadioError::NotConnected)));
    assert!(matches!(
        radio.contacts().await,
        Err(RadioError::NotConnected)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn meshcore_radio_keeps_waiting_messages_for_its_first_listener() {
    let (fake, commands, dispatcher) = InMemoryRadio::start();
    fake.waiting
        .lock()
        .unwrap()
        .extend([message_from_bea("First"), message_from_bea("Second")]);
    let radio = MeshCoreRadio::over(commands, &dispatcher).await.unwrap();

    // Collecting takes messages off the radio, so nothing goes before someone listens.
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(fake.waiting.lock().unwrap().len(), 2);

    let mut events = radio.events();
    for expected in ["First", "Second"] {
        match next_event(&mut events).await {
            RadioEvent::TextReceived { text, from, .. } => {
                assert_eq!(text, expected);
                assert_eq!(from, Some(hex::encode(BEA_KEY)));
            }
            other => panic!("expected a message, got {other:?}"),
        }
    }
    assert!(fake.waiting.lock().unwrap().is_empty());
}

// Against fake companion radios over TCP.

async fn fake(name: &str) -> FakeRadio {
    FakeRadio::start(Config {
        name: name.to_owned(),
        ..Config::default()
    })
    .await
    .unwrap()
}

/// The adapter over a TCP link it opened itself, watched as `connect_tcp` watches it.
async fn connect(fake: &FakeRadio) -> MeshCoreRadio {
    MeshCoreRadio::connect_tcp("127.0.0.1", fake.addr().port())
        .await
        .unwrap()
}

/// The adapter over a TCP link the test holds. The link must be kept as long as the radio.
async fn over_link(fake: &FakeRadio, reply_timeout: Option<Duration>) -> (MeshCore, MeshCoreRadio) {
    let addr = fake.addr();
    let link = MeshCore::tcp(&addr.ip().to_string(), addr.port())
        .await
        .unwrap();
    if let Some(timeout) = reply_timeout {
        link.set_default_timeout(timeout).await;
    }
    let radio = MeshCoreRadio::over(link.commands().clone(), link.dispatcher())
        .await
        .unwrap();
    (link, radio)
}

fn key(fake: &FakeRadio) -> String {
    hex::encode(fake.public_key())
}

/// The keys and names of the contacts a fake radio holds.
fn listed(fake: &FakeRadio) -> Vec<(String, String)> {
    fake.contacts()
        .into_iter()
        .map(|contact| (hex::encode(contact.public_key), contact.name))
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_adapter_sends_receives_and_gets_confirmation_over_fake_radios() {
    let (ada, bea) = pair(Config::default(), Config::default()).await.unwrap();
    let ada_radio = connect(&ada).await;
    let bea_radio = connect(&bea).await;
    let mut ada_events = ada_radio.events();
    let mut bea_events = bea_radio.events();

    let info = ada_radio.info().await.unwrap();
    assert_eq!(info.public_key, key(&ada));
    assert_eq!(info.settings.frequency_mhz, 869.618);
    assert_eq!(info.model.as_deref(), Some("Fake radio"));

    let sent = ada_radio
        .send_text(&key(&bea), "Storm tonight")
        .await
        .unwrap();
    match next_event(&mut bea_events).await {
        RadioEvent::TextReceived {
            text, from, snr, ..
        } => {
            assert_eq!(text, "Storm tonight");
            assert_eq!(from, Some(key(&ada)));
            assert_eq!(snr, Some(7.25));
        }
        other => panic!("expected a message, got {other:?}"),
    }
    assert_eq!(
        next_event(&mut ada_events).await,
        RadioEvent::Delivered { ack: sent.ack }
    );

    // And back.
    let sent = bea_radio
        .send_text(&key(&ada), "Coming at three")
        .await
        .unwrap();
    match next_event(&mut ada_events).await {
        RadioEvent::TextReceived { text, .. } => assert_eq!(text, "Coming at three"),
        other => panic!("expected a message, got {other:?}"),
    }
    assert_eq!(
        next_event(&mut bea_events).await,
        RadioEvent::Delivered { ack: sent.ack }
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lost_message_is_never_confirmed() {
    let (ada, bea) = pair(Config::default(), Config::default()).await.unwrap();
    let ada_radio = connect(&ada).await;
    let bea_radio = connect(&bea).await;
    let mut ada_events = ada_radio.events();
    let mut bea_events = bea_radio.events();

    ada.lose_next_messages(1);
    ada_radio.send_text(&key(&bea), "Lost").await.unwrap();
    let sent = ada_radio.send_text(&key(&bea), "Found").await.unwrap();
    match next_event(&mut bea_events).await {
        RadioEvent::TextReceived { text, .. } => assert_eq!(text, "Found"),
        other => panic!("expected a message, got {other:?}"),
    }
    // Only the second one is confirmed.
    assert_eq!(
        next_event(&mut ada_events).await,
        RadioEvent::Delivered { ack: sent.ack }
    );
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(ada_events.try_recv().is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_adapter_adds_renames_and_removes_contacts() {
    let ada = fake("Ada's radio").await;
    let bea = fake("Bea's radio").await;
    let radio = connect(&ada).await;
    let bea_key = key(&bea);

    // A name too long for the radio is cut between two characters.
    let long = "Bea's radio in the cabin by thø lake";
    radio.set_contact(&bea_key, long).await.unwrap();
    assert_eq!(
        listed(&ada),
        [(bea_key.clone(), "Bea's radio in the cabin by th".to_owned())]
    );
    let held = radio.contacts().await.unwrap();
    // A person's radio, never heard, so that any advert of theirs counts as new; no route yet: the first message floods.
    assert_eq!(held[0].kind, ContactKind::Chat);
    assert_eq!(held[0].hops, None);
    assert_eq!(radio.hops(&bea_key), None);
    assert_eq!(held[0].last_heard, None);
    assert_eq!(ada.route(&bea.public_key()).unwrap().path_len, 0xff);

    // The same contact under a new name keeps the route the radio learned.
    drop(radio);
    learn_route(&ada, &bea, 1, &[0xa3]).await;
    let radio = connect(&ada).await;
    radio
        .set_contact(&bea_key, "Bea in the cabin")
        .await
        .unwrap();
    assert_eq!(
        listed(&ada),
        [(bea_key.clone(), "Bea in the cabin".to_owned())]
    );
    let route = ada.route(&bea.public_key()).unwrap();
    assert_eq!((route.path_len, route.path[0]), (1, 0xa3));

    // A route that meshcore-rs can't read whole (it stops at a zero byte) isn't written back.
    drop(radio);
    learn_route(&ada, &bea, 3, &[0xa3, 0x00, 0xb4]).await;
    let radio = connect(&ada).await;
    radio.set_contact(&bea_key, "Bea").await.unwrap();
    assert_eq!(ada.route(&bea.public_key()).unwrap().path_len, 0xff);
    // The flags stay.
    assert_eq!(ada.route(&bea.public_key()).unwrap().flags, 1);

    radio.remove_contact(&bea_key).await.unwrap();
    assert!(ada.contacts().is_empty());
    // Taking off one it doesn't hold is nothing, not an error.
    radio.remove_contact(&bea_key).await.unwrap();
    assert!(matches!(
        radio.set_contact("not a key", "Bea").await.unwrap_err(),
        RadioError::UnknownContact(_)
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_contact_the_adapter_wrote_can_be_written_to_at_once() {
    let ada = fake("Ada's radio").await;
    let bea = fake("Bea's radio").await;
    // In range, but neither holds the other: only the contacts the app writes count.
    put_in_range(&ada, &bea);
    let ada_radio = connect(&ada).await;
    let bea_radio = connect(&bea).await;
    let mut bea_events = bea_radio.events();
    assert!(matches!(
        ada_radio.send_text(&key(&bea), "Too early").await,
        Err(RadioError::UnknownContact(_))
    ));

    ada_radio.set_contact(&key(&bea), "Bea").await.unwrap();
    bea_radio.set_contact(&key(&ada), "Ada").await.unwrap();
    ada_radio
        .send_text(&key(&bea), "Storm tonight")
        .await
        .unwrap();
    match next_event(&mut bea_events).await {
        RadioEvent::TextReceived { text, from, .. } => {
            assert_eq!(text, "Storm tonight");
            assert_eq!(from, Some(key(&ada)));
        }
        other => panic!("expected a message, got {other:?}"),
    }
}

/// A full radio refuses a new contact. Swapping contacts in and out is out of scope.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_full_radio_refuses_a_new_contact() {
    let full = FakeRadio::start(Config {
        max_contacts: 0,
        ..Config::default()
    })
    .await
    .unwrap();
    let radio = connect(&full).await;
    let error = radio
        .set_contact(&"ab".repeat(32), "Bea")
        .await
        .unwrap_err();
    // meshcore-rs reports the radio's refusal as a timeout.
    assert!(matches!(error, RadioError::Timeout), "{error:?}");
    assert!(full.contacts().is_empty());
}

/// Writes a route to `contact` into `radio`'s entry for it, as the radio does when it learns one.
async fn learn_route(radio: &FakeRadio, contact: &FakeRadio, path_len: i8, path: &[u8]) {
    let addr = radio.addr();
    let app = MeshCore::tcp(&addr.ip().to_string(), addr.port())
        .await
        .unwrap();
    let commands = app.commands().lock().await;
    commands.send_appstart().await.unwrap();
    commands
        .add_contact(&Contact {
            public_key: contact.public_key(),
            contact_type: 1,
            flags: 1,
            path_len,
            out_path: path.to_vec(),
            adv_name: "Bea's radio".to_owned(),
            last_advert: 0,
            adv_lat: 0,
            adv_lon: 0,
            last_modification_timestamp: 0,
        })
        .await
        .unwrap();
    drop(commands);
    app.disconnect().await.unwrap();
}

/// How often the tests check a link. `connect_tcp` checks every 10 seconds.
const WATCH_EVERY: Duration = Duration::from_millis(100);

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_link_that_goes_quiet_is_reported_as_lost() {
    let fake = FakeRadio::start(Config::default()).await.unwrap();
    let (_link, radio) = over_link(&fake, Some(Duration::from_millis(300))).await;
    radio.watch_link(WATCH_EVERY);
    let mut events = radio.events();

    // While the radio answers, the checks say nothing but its battery level, once: it stays the same. The fake radio
    // has 4.1 V, more than full.
    assert_eq!(
        next_event(&mut events).await,
        RadioEvent::Battery {
            millivolts: 4_100,
            percent: 100
        }
    );
    tokio::time::sleep(WATCH_EVERY * 5).await;
    assert!(events.try_recv().is_err());
    radio.info().await.unwrap();

    // Nothing closes; the radio just stops answering.
    fake.go_quiet();
    assert_eq!(next_event(&mut events).await, RadioEvent::Disconnected);
    assert!(matches!(
        radio.info().await.unwrap_err(),
        RadioError::NotConnected
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn radios_that_announce_themselves_become_contacts_and_keep_them_on_a_new_link() {
    let ada = FakeRadio::start(Config::default()).await.unwrap();
    let bea = FakeRadio::start(Config::default()).await.unwrap();
    put_in_range(&ada, &bea);
    let (_ada_link, ada_radio) = over_link(&ada, Some(Duration::from_millis(300))).await;
    let (_bea_link, bea_radio) = over_link(&bea, Some(Duration::from_millis(300))).await;
    bea_radio.watch_link(WATCH_EVERY);
    assert!(ada_radio.contacts().await.unwrap().is_empty());

    ada_radio.advertise().await.unwrap();
    bea_radio.advertise().await.unwrap();
    let held = |contacts: Vec<RadioContact>| -> Vec<String> {
        contacts.into_iter().map(|c| c.public_key).collect()
    };
    assert_eq!(held(ada_radio.contacts().await.unwrap()), [key(&bea)]);
    assert_eq!(held(bea_radio.contacts().await.unwrap()), [key(&ada)]);

    // The link is lost without closing; the checks notice.
    let mut events = bea_radio.events();
    bea.go_quiet();
    let mut event = next_event(&mut events).await;
    // The battery level may come first, if no check had read it yet.
    if matches!(event, RadioEvent::Battery { .. }) {
        event = next_event(&mut events).await;
    }
    assert_eq!(event, RadioEvent::Disconnected);

    // A new link works, and the radio kept its contacts.
    let bea_again = connect(&bea).await;
    let mut events = bea_again.events();
    ada_radio
        .send_text(&key(&bea), "Still there?")
        .await
        .unwrap();
    match next_event(&mut events).await {
        RadioEvent::TextReceived { text, .. } => assert_eq!(text, "Still there?"),
        other => panic!("expected a message, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_radio_that_does_not_answer_is_not_connected() {
    // Something listens on the port, but never answers as a radio.
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let _silent = tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = listener.accept().await {
            held.push(stream);
        }
    });
    let error = MeshCoreRadio::connect_tcp("127.0.0.1", port)
        .await
        .err()
        .expect("no radio there");
    assert!(matches!(error, RadioError::Timeout), "{error:?}");
}

// Setting the radio's settings (#486).

/// MeshCore's EU/UK (Deprecated) preset at 14 dBm: the fake starts on EU/UK (Narrow) at 22.
const WIDE_AT_14: RadioSettings = RadioSettings {
    frequency_mhz: 869.525,
    bandwidth_khz: 250.0,
    spreading_factor: 11,
    coding_rate: 5,
    tx_power_dbm: 14,
};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_adapter_sets_the_radio_s_settings_and_reads_them_back() {
    let radio = fake("Ada").await;
    let adapter = connect(&radio).await;
    let before = adapter.info().await.unwrap().settings;
    assert_eq!(before.frequency_mhz, 869.618);
    assert_eq!(before.tx_power_dbm, 22);

    adapter.set_settings(&WIDE_AT_14).await.unwrap();
    assert_eq!(adapter.info().await.unwrap().settings, WIDE_AT_14);
    assert_eq!(
        radio.settings(),
        Settings {
            frequency_khz: 869_525,
            bandwidth_hz: 250_000,
            spreading_factor: 11,
            coding_rate: 5,
            tx_power_dbm: 14,
        }
    );
    // The two companion commands, as MeshCore lays them out: 11 with the frequency in kHz and the bandwidth in Hz as
    // little-endian u32s, SF and CR; then 12 with the power in dBm.
    let sent: Vec<Vec<u8>> = radio
        .commands()
        .into_iter()
        .filter(|command| matches!(command.first(), Some(11 | 12)))
        .collect();
    let mut params = vec![11];
    params.extend_from_slice(&869_525u32.to_le_bytes());
    params.extend_from_slice(&250_000u32.to_le_bytes());
    params.extend_from_slice(&[11, 5]);
    assert_eq!(sent, vec![params, vec![12, 14]]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_radio_that_refuses_settings_is_reported_at_once_and_keeps_its_own() {
    let radio = fake("Ada").await;
    let adapter = connect(&radio).await;
    let before = adapter.info().await.unwrap().settings;
    radio.on_settings(SettingsAnswer::Refuse);
    let started = std::time::Instant::now();
    let error = adapter.set_settings(&WIDE_AT_14).await.unwrap_err();
    assert!(matches!(error, RadioError::Refused(_)), "{error:?}");
    // An error answer, not a timeout.
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(adapter.info().await.unwrap().settings, before);

    // More power than the radio can: refused too.
    radio.on_settings(SettingsAnswer::Take);
    let too_strong = RadioSettings {
        tx_power_dbm: 30,
        ..WIDE_AT_14
    };
    assert!(matches!(
        adapter.set_settings(&too_strong).await,
        Err(RadioError::Refused(_))
    ));

    // One that says yes and keeps its own: reading back tells.
    radio.on_settings(SettingsAnswer::Ignore);
    let now = adapter.info().await.unwrap().settings;
    adapter.set_settings(&WIDE_AT_14).await.unwrap();
    assert_eq!(adapter.info().await.unwrap().settings, now);
}

/// The radio log (#498): each settings command the app sends, and the radio's answer, OK or ERROR.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_radio_log_tells_each_settings_command_and_its_answer() {
    use peoples_chat_lib::radio::radio_log;

    if !crate::alone("meshcore::the_radio_log_tells_each_settings_command_and_its_answer").await {
        return;
    }
    radio_log::install(&[]);
    let folder = tempfile::tempdir().unwrap();
    let log = radio_log::use_folder(folder.path());
    let radio = fake("Ada").await;
    let adapter = connect(&radio).await;
    adapter.set_settings(&WIDE_AT_14).await.unwrap();
    radio.on_settings(SettingsAnswer::Refuse);
    adapter.set_settings(&WIDE_AT_14).await.unwrap_err();

    let mut lines = log.lines();
    lines.reverse();
    let texts: Vec<&str> = lines
        .iter()
        .filter_map(|line| line.splitn(3, ' ').nth(2))
        .filter(|text| text.starts_with("SET_RADIO"))
        .collect();
    assert_eq!(
        texts,
        [
            "SET_RADIO_PARAMS: OK",
            "SET_RADIO_TX_POWER: OK",
            "SET_RADIO_PARAMS: ERROR"
        ]
    );
    assert!(
        lines
            .iter()
            .any(|line| line.ends_with("APP_START: SELF_INFO")),
        "{lines:?}"
    );
}
