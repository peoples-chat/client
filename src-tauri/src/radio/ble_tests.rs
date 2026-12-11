// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043, #1044, #1045). White Noise has no radio.
//! A MeshCore radio over Bluetooth, used as a radio over USB is: two accounts' radio paths pair fake companion radios
//! (`fake-radio`) through [`BluetoothPorts`], over a fake phone Bluetooth stack. The fake central does what Android's and
//! iOS's do for the app (plugins/radio): it scans, bonds (the PIN dialog), connects with an MTU, lists the radios it knows
//! without a scan, and moves values. The tests run with Android's addresses and MTUs, and with iOS's identifiers and
//! MTU, as the same Rust serves both phones. Behind the central, each radio's frames
//! travel over TCP to the fake radio, and come back split into notifications of the MTU's size. Its switches drop a link,
//! take a radio out of range, refuse the PIN, and put a device that never answers in the radio's place.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use marmot_account::AccountSummary;
use peoples_chat_fake_radio::{Config, FakeRadio, OnAir, put_in_range};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::net::tcp::OwnedWriteHalf;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio::time::Instant;
use zeroize::Zeroizing;

use super::ble::{BleCentral, BluetoothPorts, BluetoothProblem, LinkEvent, Nearby, WANTED_MTU};
use super::fake_state::{FakeState, SharedWorld, World, direct};
use super::{
    ComputerPorts, Connection, DOWN_AFTER, MockMesh, MockPorts, Port, PortLink, RadioError,
    RadioPairingProblem, RadioPath, RadioPorts, RadioRecords, RadioStore, SendPath, format,
};

const ADA: &str = "aaaa000000000000000000000000000000000000000000000000000000000000";
const BEA: &str = "bbbb000000000000000000000000000000000000000000000000000000000000";
const CHAT: &str = "c1c1";
const DEADLINE: Duration = Duration::from_secs(15);
/// Short waits, so that a lost link and a radio that never answers are found within a test.
const REPLY: Duration = Duration::from_millis(400);
const WATCH: Duration = Duration::from_millis(150);
const CONNECT: Duration = Duration::from_secs(3);

/// MeshCore companion commands (meshcore-rs 0.2.0, `commands/base.rs`).
const APP_START: u8 = 1;
const SEND_TXT_MSG: u8 = 2;
const ADD_UPDATE_CONTACT: u8 = 9;
const SYNC_NEXT_MESSAGE: u8 = 10;
const GET_BATT_AND_STORAGE: u8 = 20;

/// What a fake radio is to the fake central.
struct Device {
    name: String,
    signal_dbm: i16,
    /// The fake companion radio behind it; none for a device that never answers.
    radio: Option<std::net::SocketAddr>,
    bonded: bool,
    in_range: bool,
}

/// An open link: the TCP stream to the fake radio, and the task that turns its frames into notifications.
struct OpenLink {
    write: Option<tokio::sync::Mutex<OwnedWriteHalf>>,
    events: mpsc::UnboundedSender<LinkEvent>,
    reader: Option<JoinHandle<()>>,
    /// Pieces of a written frame, joined as the app's joiner joins notifications.
    written: Mutex<Vec<u8>>,
}

/// The phone's Bluetooth, in memory.
struct FakeCentral {
    devices: Mutex<BTreeMap<String, Device>>,
    links: Mutex<BTreeMap<String, Arc<OpenLink>>>,
    mtu: u16,
    refuse_pin: AtomicBool,
    bluetooth_off: AtomicBool,
    scans: AtomicUsize,
    bonds: AtomicUsize,
    /// How often the app asked for the radios the system is paired with.
    bonded_asks: AtomicUsize,
    disconnects: Mutex<Vec<String>>,
    /// How many connections were refused because the radio was out of range.
    out_of_range: AtomicUsize,
    /// Each `keep_links` call, in order.
    kept: Mutex<Vec<bool>>,
}

impl FakeCentral {
    fn new(mtu: u16) -> Arc<Self> {
        Arc::new(Self {
            devices: Mutex::default(),
            links: Mutex::default(),
            mtu,
            refuse_pin: AtomicBool::new(false),
            bluetooth_off: AtomicBool::new(false),
            scans: AtomicUsize::new(0),
            bonds: AtomicUsize::new(0),
            bonded_asks: AtomicUsize::new(0),
            disconnects: Mutex::default(),
            out_of_range: AtomicUsize::new(0),
            kept: Mutex::default(),
        })
    }

    fn add(&self, address: &str, name: &str, signal_dbm: i16, radio: Option<&FakeRadio>) {
        self.devices.lock().unwrap().insert(
            address.to_owned(),
            Device {
                name: name.to_owned(),
                signal_dbm,
                radio: radio.map(FakeRadio::addr),
                bonded: false,
                in_range: true,
            },
        );
    }

    /// The radio goes out of range, or comes back. Going drops its link, as Android reports a lost connection.
    fn set_in_range(&self, address: &str, in_range: bool) {
        if let Some(device) = self.devices.lock().unwrap().get_mut(address) {
            device.in_range = in_range;
        }
        if !in_range {
            self.drop_link(address);
        }
    }

    /// The link ends, as when the radio restarts.
    fn drop_link(&self, address: &str) {
        let link = self.links.lock().unwrap().remove(address);
        if let Some(link) = link {
            if let Some(reader) = &link.reader {
                reader.abort();
            }
            let _ = link.events.send(LinkEvent::Closed);
        }
    }

    fn connected(&self, address: &str) -> bool {
        self.links.lock().unwrap().contains_key(address)
    }

    fn kept(&self) -> Vec<bool> {
        self.kept.lock().unwrap().clone()
    }

    fn check_on(&self) -> Result<(), RadioError> {
        if self.bluetooth_off.load(Ordering::SeqCst) {
            Err(RadioError::Bluetooth(BluetoothProblem::Off))
        } else {
            Ok(())
        }
    }
}

#[async_trait]
impl BleCentral for FakeCentral {
    async fn scan(&self, _duration: Duration) -> Result<Vec<Nearby>, RadioError> {
        self.check_on()?;
        self.scans.fetch_add(1, Ordering::SeqCst);
        Ok(self
            .devices
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, device)| device.in_range)
            .map(|(address, device)| Nearby {
                address: address.clone(),
                name: Some(device.name.clone()),
                signal_dbm: Some(device.signal_dbm),
            })
            .collect())
    }

    async fn bonded(&self) -> Result<Vec<Nearby>, RadioError> {
        self.bonded_asks.fetch_add(1, Ordering::SeqCst);
        self.check_on()?;
        Ok(self
            .devices
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, device)| device.bonded)
            .map(|(address, device)| Nearby {
                address: address.clone(),
                name: Some(device.name.clone()),
                signal_dbm: None,
            })
            .collect())
    }

    async fn connect(
        &self,
        address: &str,
        events: mpsc::UnboundedSender<LinkEvent>,
    ) -> Result<u16, RadioError> {
        self.check_on()?;
        let radio = {
            let mut devices = self.devices.lock().unwrap();
            let device = devices
                .get_mut(address)
                .ok_or_else(|| RadioError::Link("no such device".to_owned()))?;
            if !device.in_range {
                self.out_of_range.fetch_add(1, Ordering::SeqCst);
                return Err(RadioError::Link("out of range".to_owned()));
            }
            if !device.bonded {
                if self.refuse_pin.load(Ordering::SeqCst) {
                    return Err(RadioError::Bluetooth(BluetoothProblem::NotBonded));
                }
                device.bonded = true;
                self.bonds.fetch_add(1, Ordering::SeqCst);
            }
            device.radio
        };
        let payload = usize::from(self.mtu - 3);
        let link = match radio {
            Some(addr) => {
                let stream = TcpStream::connect(addr)
                    .await
                    .map_err(|error| RadioError::Link(error.to_string()))?;
                let (mut read, write) = stream.into_split();
                let notify = events.clone();
                let reader = tokio::spawn(async move {
                    // The radio's frames over TCP (`>`, length, payload), notified in pieces of the MTU's size.
                    while let Ok(frame) = read_from_radio(&mut read).await {
                        for piece in frame.chunks(payload) {
                            let _ = notify.send(LinkEvent::Notified(piece.to_vec()));
                        }
                    }
                    let _ = notify.send(LinkEvent::Closed);
                });
                OpenLink {
                    write: Some(tokio::sync::Mutex::new(write)),
                    events,
                    reader: Some(reader),
                    written: Mutex::default(),
                }
            }
            // Connected, but nothing behind it ever answers.
            None => OpenLink {
                write: None,
                events,
                reader: None,
                written: Mutex::default(),
            },
        };
        self.links
            .lock()
            .unwrap()
            .insert(address.to_owned(), Arc::new(link));
        Ok(self.mtu)
    }

    async fn write(&self, address: &str, value: Vec<u8>) -> Result<(), RadioError> {
        let link = self.links.lock().unwrap().get(address).cloned();
        let link = link.ok_or(RadioError::NotConnected)?;
        let payload = usize::from(self.mtu - 3);
        let frame = {
            let mut written = link.written.lock().unwrap();
            written.extend_from_slice(&value);
            if value.len() == payload && written.len() < super::ble::LONGEST_FRAME {
                return Ok(());
            }
            std::mem::take(&mut *written)
        };
        let Some(write) = &link.write else {
            return Ok(());
        };
        let mut framed = vec![b'<'];
        framed.extend_from_slice(&u16::try_from(frame.len()).unwrap().to_le_bytes());
        framed.extend_from_slice(&frame);
        write
            .lock()
            .await
            .write_all(&framed)
            .await
            .map_err(|error| RadioError::Link(error.to_string()))
    }

    async fn disconnect(&self, address: &str) {
        self.disconnects.lock().unwrap().push(address.to_owned());
        let link = self.links.lock().unwrap().remove(address);
        if let Some(link) = link
            && let Some(reader) = &link.reader
        {
            reader.abort();
        }
    }

    async fn keep_links(&self, keep: bool) {
        self.kept.lock().unwrap().push(keep);
    }
}

/// Reads one frame the radio sent over TCP: `>`, the length as a little-endian u16, the payload.
async fn read_from_radio(stream: &mut (impl AsyncReadExt + Unpin)) -> std::io::Result<Vec<u8>> {
    while stream.read_u8().await? != b'>' {}
    let len = usize::from(stream.read_u16_le().await?);
    let mut frame = vec![0; len];
    stream.read_exact(&mut frame).await?;
    Ok(frame)
}

/// An account with its radio path, its phone's Bluetooth, and the fake radio near it.
struct Side {
    _folder: tempfile::TempDir,
    account: &'static str,
    path: Arc<RadioPath>,
    fake: FakeRadio,
    central: Arc<FakeCentral>,
    address: &'static str,
}

impl Side {
    async fn new(
        account: &'static str,
        world: &SharedWorld,
        name: &str,
        address: &'static str,
        mtu: u16,
    ) -> Self {
        let config = Config {
            name: name.to_owned(),
            ..Config::default()
        };
        Self::with_config(account, world, config, address, mtu).await
    }

    /// As [`Side::new`], with a fake radio of `config`.
    async fn with_config(
        account: &'static str,
        world: &SharedWorld,
        config: Config,
        address: &'static str,
        mtu: u16,
    ) -> Self {
        let name = config.name.clone();
        let folder = tempfile::tempdir().unwrap();
        let summary = AccountSummary {
            label: account.to_owned(),
            account_id_hex: account.to_owned(),
            local_signing: true,
            external_signing: false,
            signed_out: false,
            unlinked: false,
        };
        let store = RadioStore::open(folder.path(), &summary, &Zeroizing::new([9; 32]));
        let state = Arc::new(FakeState::new(account, world));
        let records = Arc::new(RadioRecords::new(state, Arc::new(store)));
        let path = RadioPath::new(records, Arc::new(|_, _| false));
        path.set_reconnect_wait(Duration::from_millis(100));
        let fake = FakeRadio::start(config).await.unwrap();
        let central = FakeCentral::new(mtu);
        central.add(address, &name, -60, Some(&fake));
        Self {
            _folder: folder,
            account,
            path,
            fake,
            central,
            address,
        }
    }

    fn ports(&self) -> Arc<BluetoothPorts> {
        Arc::new(
            BluetoothPorts::new(self.central.clone() as Arc<dyn BleCentral>)
                .with_timing(REPLY, WATCH, CONNECT),
        )
    }

    /// Scans and pairs its radio as the user does on the phone: Nearby radios, then Pair.
    async fn pair(&self) {
        self.path.use_ports(self.ports());
        let nearby = self.path.radio_ports(None).await.unwrap();
        let port = nearby
            .iter()
            .find(|port| port.serial_number.as_deref() == Some(self.address))
            .expect("the radio is nearby");
        self.path.pair_radio(&port.path).await.unwrap();
    }

    fn connection(&self) -> Option<Connection> {
        self.path.status().radio.map(|radio| radio.connection)
    }

    fn relays_gone(&self) {
        let then = Instant::now()
            .checked_sub(DOWN_AFTER + Duration::from_secs(1))
            .unwrap();
        let relay = "wss://relay.example".to_owned();
        self.path.relays_changed(&[(relay.clone(), true)], then);
        self.path.relays_changed(&[(relay, false)], then);
    }

    async fn send(&self, text: &str) -> (String, SendPath) {
        let at = u32::try_from(now_ms() / 1000).unwrap();
        let id = format::message_id(self.account, at, text);
        let went = self
            .path
            .after_submit(CHAT, &id, text, u64::from(at)..=u64::from(at))
            .await;
        (id, went)
    }

    fn codes(&self) -> Vec<u8> {
        self.fake
            .commands()
            .iter()
            .map(|command| command[0])
            .collect()
    }

    fn count(&self, code: u8) -> usize {
        self.codes().iter().filter(|each| **each == code).count()
    }
}

/// The radios' addresses on an Android phone: their Bluetooth addresses.
const ANDROID: [&str; 2] = ["C8:2B:96:0A:11:01", "C8:2B:96:0A:11:02"];
/// The same radios on an iPhone (#1044): iOS shows no Bluetooth address, only an identifier it gives each radio for the
/// app, which the plugin passes as the address.
const IPHONE: [&str; 2] = [
    "6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A01",
    "6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A02",
];
/// The MTU iOS commonly settles on by itself: the longest write without response (182 bytes) and the ATT header.
const IPHONE_MTU: u16 = 185;

/// Ada and Bea in a direct chat, each with a fake radio paired over Bluetooth, with `mtu`, and the other's radio in its
/// radio's contacts, put there by the app.
async fn bench(mtu: u16) -> (Side, Side) {
    bench_at(mtu, ANDROID).await
}

/// As [`bench`], with the radios at `addresses`.
async fn bench_at(mtu: u16, addresses: [&'static str; 2]) -> (Side, Side) {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", addresses[0], mtu).await;
    let bea = Side::new(BEA, &world, "MeshCore-Bea", addresses[1], mtu).await;
    put_in_range(&ada.fake, &bea.fake);
    ada.pair().await;
    bea.pair().await;
    for _ in 0..2 {
        ada.path.records().refresh().await;
        bea.path.records().refresh().await;
    }
    for (side, other) in [(&ada, &bea), (&bea, &ada)] {
        assert!(
            side.fake
                .contacts()
                .iter()
                .any(|contact| contact.public_key == other.fake.public_key()),
            "the app put the contact's radio into its radio's contacts over Bluetooth"
        );
    }
    (ada, bea)
}

async fn until(stage: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + DEADLINE;
    while !ready() {
        assert!(Instant::now() < deadline, "timed out: {stage}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn now_ms() -> u64 {
    u64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

/// A text each way and its confirmation, over Bluetooth with `mtu`, the radios at `addresses`.
async fn a_text_each_way_is_received_and_confirmed(mtu: u16, addresses: [&'static str; 2]) {
    let (ada, bea) = bench_at(mtu, addresses).await;
    ada.relays_gone();
    bea.relays_gone();
    for (from, to, text) in [
        (&ada, &bea, "Over Bluetooth"),
        (&bea, &ada, "And back again"),
    ] {
        let (id, went) = from.send(text).await;
        assert_eq!(went, SendPath::Radio);
        until("confirmed", || {
            from.path
                .store()
                .message(&id)
                .is_some_and(|message| message.confirmed)
        })
        .await;
        until("received", || to.path.store().message(&id).is_some()).await;
        assert_eq!(from.count(SEND_TXT_MSG), 1, "one text from each");
        assert!(to.codes().contains(&SYNC_NEXT_MESSAGE), "collected");
    }
    assert_eq!(ada.fake.on_air(), vec![OnAir::Text, OnAir::Ack]);
    for side in [&ada, &bea] {
        assert_eq!(side.connection(), Some(Connection::Connected));
        assert_eq!(side.path.port_links(), vec![PortLink::Bluetooth]);
        let radio = side.path.status().radio.unwrap();
        assert_eq!(
            radio.port.as_deref(),
            Some(format!("ble:{}", side.address).as_str())
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_over_bluetooth_is_used_as_a_radio_over_usb() {
    a_text_each_way_is_received_and_confirmed(WANTED_MTU, ANDROID).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn frames_split_across_notifications_are_joined() {
    // Android's default MTU: 20 bytes a notification, so the radio's identity, its contacts and every message come in
    // pieces, and the app's longer commands go in pieces too.
    a_text_each_way_is_received_and_confirmed(23, ANDROID).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_over_bluetooth_on_an_iphone_is_used_as_a_radio_over_usb() {
    // iOS's MTU holds every frame the radio sends (176 bytes at most), so nothing is split; the ports carry iOS's
    // identifiers.
    a_text_each_way_is_received_and_confirmed(IPHONE_MTU, IPHONE).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn frames_split_across_notifications_are_joined_on_an_iphone() {
    // The smallest MTU an iPhone may settle on with a radio that asks for nothing more.
    a_text_each_way_is_received_and_confirmed(23, IPHONE).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn pairing_scans_bonds_once_and_keeps_the_link_while_paired() {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", "C8:2B:96:0A:11:01", WANTED_MTU).await;
    ada.central
        .add("C8:2B:96:0A:11:99", "MeshCore-Far", -90, None);
    ada.path.use_ports(ada.ports());

    // Nearby radios, the strongest first, with their names and signal.
    let nearby = ada.path.radio_ports(None).await.unwrap();
    let seen: Vec<(Option<&str>, Option<i16>)> = nearby
        .iter()
        .map(|port| (port.description.as_deref(), port.signal_dbm))
        .collect();
    assert_eq!(
        seen,
        vec![
            (Some("MeshCore-Ada"), Some(-60)),
            (Some("MeshCore-Far"), Some(-90))
        ]
    );
    assert_eq!(
        ada.central.kept(),
        Vec::<bool>::new(),
        "nothing kept before a radio is paired"
    );

    // Pairing bonds (the PIN dialog), connects, greets the radio and reads it, without a second scan.
    ada.path.pair_radio(&nearby[0].path).await.unwrap();
    assert_eq!(ada.central.scans.load(Ordering::SeqCst), 1);
    assert_eq!(ada.central.bonds.load(Ordering::SeqCst), 1);
    assert_eq!(ada.connection(), Some(Connection::Connected));
    assert_eq!(ada.path.radio().unwrap().0.name, "MeshCore-Ada");
    assert!(ada.codes().contains(&APP_START));
    assert_eq!(
        ada.central.kept(),
        vec![true],
        "the foreground service starts with the link"
    );

    // The link is watched: the battery level, which puts nothing on the air.
    until("the link is checked", || {
        ada.count(GET_BATT_AND_STORAGE) >= 2
    })
    .await;
    assert_eq!(ada.fake.on_air(), Vec::new());

    // Unpairing (Forget this radio) ends the link and the foreground service.
    ada.path.forget_radio().await.unwrap();
    assert!(!ada.central.connected(ada.address));
    assert_eq!(ada.central.kept(), vec![true, false]);
    assert_eq!(ada.path.status().radio, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_link_comes_back_by_itself_without_a_scan() {
    a_dropped_link_comes_back(ANDROID[0], WANTED_MTU).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_dropped_link_comes_back_by_itself_on_an_iphone() {
    // On an iPhone the plugin's `bonded` lists the radios the app was linked to (iOS keeps no list of paired devices for
    // apps): the path finds the paired one there by its identifier, as on Android by its address.
    a_dropped_link_comes_back(IPHONE[0], IPHONE_MTU).await;
}

/// The radio at `address` restarts, then goes out of range and comes back: the path connects again each time, without
/// scanning, bonding again or letting go of the background link.
async fn a_dropped_link_comes_back(address: &'static str, mtu: u16) {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", address, mtu).await;
    ada.pair().await;
    let greetings = ada.count(APP_START);

    // The radio restarts: Android reports the link closed, and the path connects again by address.
    ada.central.drop_link(ada.address);
    until("the link is lost", || {
        ada.connection() != Some(Connection::Connected)
    })
    .await;
    until("the radio is back", || {
        ada.connection() == Some(Connection::Connected)
    })
    .await;
    assert!(ada.count(APP_START) > greetings, "greeted again");

    // Out of range: connecting fails until the radio is back in range.
    let refused = ada.central.out_of_range.load(Ordering::SeqCst);
    ada.central.set_in_range(ada.address, false);
    until("out of range", || {
        ada.connection() == Some(Connection::Connecting)
    })
    .await;
    // The path keeps looking: two more looks, each refused, and it looks still.
    until("two looks refused out of range", || {
        ada.central.out_of_range.load(Ordering::SeqCst) >= refused + 2
    })
    .await;
    assert_eq!(ada.connection(), Some(Connection::Connecting));
    ada.central.set_in_range(ada.address, true);
    until("back in range", || {
        ada.connection() == Some(Connection::Connected)
    })
    .await;

    // One scan for pairing, none to find it again; one bond; the service kept all along.
    assert_eq!(ada.central.scans.load(Ordering::SeqCst), 1);
    assert_eq!(ada.central.bonds.load(Ordering::SeqCst), 1);
    assert!(ada.central.kept().iter().all(|kept| *kept));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_link_that_goes_silent_is_found_lost_and_opened_again() {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", "C8:2B:96:0A:11:01", WANTED_MTU).await;
    ada.pair().await;
    let greetings = ada.count(APP_START);
    // Nothing says the link ended: it stops answering.
    ada.fake.go_quiet();
    until("the link is lost", || {
        ada.connection() != Some(Connection::Connected)
    })
    .await;
    until("the radio is back", || {
        ada.connection() == Some(Connection::Connected)
    })
    .await;
    assert!(ada.count(APP_START) > greetings);
    // The silent link was closed before the new one opened.
    assert!(
        ada.central
            .disconnects
            .lock()
            .unwrap()
            .contains(&ada.address.to_owned()),
        "the silent link was closed"
    );
    assert!(ada.central.connected(ada.address));
}

/// "This radio" (#1071): the model and firmware the radio told when the link opened, and the battery the link checks
/// read, reach `radioState` through the path's status; the path says to read it again; the battery goes with the link.
#[tokio::test(flavor = "multi_thread")]
async fn the_status_carries_the_model_firmware_and_the_battery_the_link_checks_read() {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", "C8:2B:96:0A:11:01", WANTED_MTU).await;
    let mut updates = ada.path.updates();
    ada.pair().await;
    let radio = ada.path.status().radio.unwrap();
    assert_eq!(radio.model.as_deref(), Some("Fake radio"));
    assert_eq!(radio.firmware.as_deref(), Some("v1.18.0"));
    until("a link check read the battery", || {
        ada.path.status().radio.unwrap().battery.is_some()
    })
    .await;
    assert!(ada.count(GET_BATT_AND_STORAGE) > 0);
    // The fake radio has 4.1 V, more than full.
    assert_eq!(
        ada.path.status().radio.unwrap().battery,
        Some(super::Battery {
            millivolts: 4_100,
            percent: 100
        })
    );
    let mut told = 0;
    while let Ok(update) = updates.try_recv() {
        told += usize::from(update == super::RadioUpdate::Radio);
    }
    assert!(told >= 2, "paired, then the battery");

    // The link goes quiet: no battery is shown for a radio the app can't reach.
    ada.fake.go_quiet();
    until("the link is lost", || {
        ada.connection() != Some(Connection::Connected)
    })
    .await;
    assert_eq!(ada.path.status().radio.unwrap().battery, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_that_never_answers_is_let_go_of() {
    let central = FakeCentral::new(WANTED_MTU);
    central.add("C8:2B:96:0A:11:77", "Not a companion", -50, None);
    let ports = BluetoothPorts::new(central.clone() as Arc<dyn BleCentral>)
        .with_timing(REPLY, WATCH, CONNECT);
    let listed = ports.list().await.unwrap();
    let opened = ports.open(&listed[0].path).await;
    assert!(matches!(opened, Err(RadioError::Timeout)), "no answer");
    assert!(
        !central.connected("C8:2B:96:0A:11:77"),
        "the link is closed"
    );
    assert_eq!(central.kept(), Vec::<bool>::new());

    // Through the path: the user is told, and nothing is remembered.
    let world: SharedWorld = Arc::new(Mutex::new(World::default()));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", "C8:2B:96:0A:11:01", WANTED_MTU).await;
    ada.central
        .add("C8:2B:96:0A:11:77", "Not a companion", -50, None);
    ada.path.use_ports(ada.ports());
    ada.path.radio_ports(None).await.unwrap();
    assert_eq!(
        ada.path.pair_radio("ble:C8:2B:96:0A:11:77").await,
        Err(RadioPairingProblem::NoAnswer)
    );
    assert_eq!(ada.path.status().radio, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn bluetooth_refusals_have_their_own_problems() {
    let world: SharedWorld = Arc::new(Mutex::new(World::default()));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", "C8:2B:96:0A:11:01", WANTED_MTU).await;
    ada.path.use_ports(ada.ports());

    // The PIN dialog was cancelled.
    ada.central.refuse_pin.store(true, Ordering::SeqCst);
    ada.path.radio_ports(None).await.unwrap();
    assert_eq!(
        ada.path.pair_radio("ble:C8:2B:96:0A:11:01").await,
        Err(RadioPairingProblem::NotBonded)
    );
    assert!(!ada.central.connected(ada.address));

    // Bluetooth is off.
    ada.central.bluetooth_off.store(true, Ordering::SeqCst);
    assert_eq!(
        ada.path.radio_ports(None).await,
        Err(RadioPairingProblem::BluetoothOff)
    );
    // A radio nobody scanned for and the phone isn't paired with is gone.
    ada.central.bluetooth_off.store(false, Ordering::SeqCst);
    assert_eq!(
        ada.path.pair_radio("ble:00:00:00:00:00:00").await,
        Err(RadioPairingProblem::PortGone)
    );
    let ports = ada.ports();
    assert_eq!(ports.links(), vec![PortLink::Bluetooth]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_contacts_sync_writes_contacts_over_bluetooth() {
    let (ada, bea) = bench(WANTED_MTU).await;
    for side in [&ada, &bea] {
        assert_eq!(side.count(ADD_UPDATE_CONTACT), 1);
        assert_eq!(side.fake.on_air(), Vec::new());
    }
}

/// A Mac (#1045): its USB ports and its Bluetooth, each listed on its own. A radio over Bluetooth pairs and is used as on a
/// phone (the Mac's identifiers and MTU are an iPhone's: the same CoreBluetooth code); a radio on USB takes its place; and
/// a radio paired over USB is looked for again after its link dropped without asking Bluetooth anything, so that a Mac
/// that pairs over USB is never asked to allow Bluetooth.
#[tokio::test(flavor = "multi_thread")]
async fn a_mac_pairs_over_bluetooth_and_over_usb() {
    const USB_PORT: &str = "/dev/cu.usbmodem1101";
    let world: SharedWorld = Arc::new(Mutex::new(World::default()));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", IPHONE[0], IPHONE_MTU).await;
    let mesh = MockMesh::new();
    let cabled = mesh.radio("T1000-E");
    let usb = MockPorts::new();
    usb.plug(USB_PORT, &cabled);
    let both = ComputerPorts::new(Arc::new(usb.clone()), ada.ports());
    ada.path.use_ports(Arc::new(both));
    assert_eq!(
        ada.path.port_links(),
        vec![PortLink::Usb, PortLink::Bluetooth]
    );
    let paths =
        |ports: Vec<Port>| -> Vec<String> { ports.into_iter().map(|port| port.path).collect() };

    // The USB ports come without a scan, and the scan finds the radios nearby alone.
    let cables = ada.path.radio_ports(Some(PortLink::Usb)).await.unwrap();
    assert_eq!(paths(cables), [USB_PORT]);
    assert_eq!(ada.central.scans.load(Ordering::SeqCst), 0);
    let nearby = ada
        .path
        .radio_ports(Some(PortLink::Bluetooth))
        .await
        .unwrap();
    let radio_port = format!("ble:{}", IPHONE[0]);
    assert_eq!(nearby[0].description.as_deref(), Some("MeshCore-Ada"));
    assert_eq!(paths(nearby), std::slice::from_ref(&radio_port));
    assert_eq!(ada.central.scans.load(Ordering::SeqCst), 1);
    // Every link at once, as before: both.
    assert_eq!(
        paths(ada.path.radio_ports(None).await.unwrap()),
        [USB_PORT.to_owned(), radio_port.clone()]
    );

    // Pairing over Bluetooth: the PIN dialog once, the link kept, "Connected by Bluetooth".
    ada.path.pair_radio(&radio_port).await.unwrap();
    assert_eq!(ada.connection(), Some(Connection::Connected));
    assert_eq!(ada.path.radio().unwrap().0.name, "MeshCore-Ada");
    assert_eq!(
        ada.path.status().radio.unwrap().port.as_deref(),
        Some(radio_port.as_str())
    );
    assert_eq!(ada.central.bonds.load(Ordering::SeqCst), 1);
    assert_eq!(ada.central.kept(), vec![true]);

    // The radio on USB takes its place, and the Bluetooth link goes.
    ada.path.pair_radio(USB_PORT).await.unwrap();
    assert_eq!(ada.path.radio().unwrap().0.name, "T1000-E");
    assert_eq!(
        ada.path.status().radio.unwrap().port.as_deref(),
        Some(USB_PORT)
    );
    until("the Bluetooth link is let go of", || {
        !ada.central.connected(ada.address)
    })
    .await;

    // Its cable is pulled and plugged in again: found among the USB ports, with no word to Bluetooth.
    let asked = ada.central.bonded_asks.load(Ordering::SeqCst);
    let scans = ada.central.scans.load(Ordering::SeqCst);
    usb.unplug(USB_PORT);
    until("the cable is out", || {
        ada.connection() != Some(Connection::Connected)
    })
    .await;
    usb.plug(USB_PORT, &cabled);
    until("the radio is back on USB", || {
        ada.connection() == Some(Connection::Connected)
    })
    .await;
    assert_eq!(ada.central.bonded_asks.load(Ordering::SeqCst), asked);
    assert_eq!(ada.central.scans.load(Ordering::SeqCst), scans);

    // Forgetting it lets go of what Bluetooth kept too.
    ada.path.forget_radio().await.unwrap();
    assert_eq!(ada.central.kept().last(), Some(&false));
}

// The radio log (#498): what the phone can show of a link, and nothing private.

/// Set in the process [`alone`] starts: the name of the one test it runs.
const ALONE: &str = "PEOPLES_CHAT_TEST_ALONE";

/// Whether the test `name` (a function of this module) is to run its body here: when no other test shares the process.
///
/// The radio log is the process's (`radio_log::use_folder`: the lines go to the account whose radio path opened last), as
/// the app has one. `cargo nextest` runs each test in a process of its own; plain `cargo test`, which `npm run test:rust`
/// falls back to where nextest is not installed (GitHub's Verify, #501), runs every test of the crate in one process at
/// once, and any of them that opens a radio path takes the log from a test reading it. Then the test runs itself again,
/// alone, in a new process of this test binary, waits for it, and fails with its output when it fails.
async fn alone(name: &str) -> bool {
    let full = format!(
        "{}::{name}",
        module_path!().split_once("::").map_or("", |(_, path)| path)
    );
    if std::env::var(ALONE).is_ok_and(|alone| alone == full)
        || std::env::var("NEXTEST_EXECUTION_MODE").is_ok_and(|mode| mode == "process-per-test")
    {
        return true;
    }
    let exe = std::env::current_exe().unwrap();
    let run = full.clone();
    let output = tokio::task::spawn_blocking(move || {
        std::process::Command::new(exe)
            .args([run.as_str(), "--exact", "--test-threads=1", "--nocapture"])
            .env(ALONE, &run)
            .output()
    })
    .await
    .unwrap()
    .unwrap();
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success() && stdout.contains("1 passed;"),
        "{full}, alone in a process of its own, failed:\n{stdout}\n{stderr}"
    );
    false
}

/// Every line the log files in the sides' folders hold, the oldest first.
fn logged(sides: &[&Side]) -> Vec<String> {
    use super::radio_log::{LOG_FILE, OLD_LOG_FILE};
    let mut lines = Vec::new();
    for side in sides {
        for file in [OLD_LOG_FILE, LOG_FILE] {
            if let Ok(text) = std::fs::read_to_string(side._folder.path().join(file)) {
                lines.extend(text.lines().map(str::to_owned));
            }
        }
    }
    lines
}

/// Whether a line after the first `from` of the sides' logs holds `wanted`.
fn logged_since(sides: &[&Side], from: usize, wanted: &str) -> bool {
    logged(sides)
        .iter()
        .skip(from)
        .any(|line| line.contains(wanted))
}

/// Asserts that `lines` hold a line with each of `wanted`, in that order.
fn assert_in_order(lines: &[String], wanted: &[&str]) {
    let mut from = 0;
    for each in wanted {
        let Some(at) = lines[from..].iter().position(|line| line.contains(each)) else {
            panic!(
                "no line with {each:?} after line {from} of:\n{}",
                lines.join("\n")
            );
        };
        from += at + 1;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_radio_log_tells_the_pairing_and_a_reconnect_in_order() {
    if !alone("the_radio_log_tells_the_pairing_and_a_reconnect_in_order").await {
        return;
    }
    super::radio_log::install();
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", ANDROID[0], WANTED_MTU).await;
    ada.pair().await;
    let paired = logged(&[&ada]);
    assert_in_order(
        &paired,
        &[
            "scan started, for 5 s",
            "scan found 1: MeshCore-Ada (C8:2B:96:0A:11:01, -60 dBm)",
            "connecting to C8:2B:96:0A:11:01, asking for an MTU of 512",
            "connected to C8:2B:96:0A:11:01: MTU 512 granted",
            "APP_START: SELF_INFO",
            "DEVICE_QUERY: DEVICE_INFO",
            "a radio was paired",
        ],
    );
    // Each line starts with its time.
    for line in &paired {
        let (date, rest) = line.split_once(' ').unwrap();
        assert_eq!(date.len(), 10, "{line}");
        assert!(rest.split_once(' ').unwrap().0.ends_with('Z'), "{line}");
    }
    // The page shows the same lines, the newest first.
    let shown = ada.path.log_lines();
    assert_eq!(shown.len(), paired.len());
    assert_eq!(shown.first(), paired.last());

    // The radio restarts: lost, reconnecting with the wait, connected again, back.
    let from = paired.len();
    ada.central.drop_link(ada.address);
    until("the radio is back in the log", || {
        logged_since(&[&ada], from, "reconnected")
    })
    .await;
    assert_in_order(
        &logged(&[&ada])[from..],
        &[
            "link lost: the phone says the radio's Bluetooth link ended",
            "the radio's link ended",
            "the paired radio's link dropped: reconnecting in 100ms",
            "connecting to C8:2B:96:0A:11:01",
            "connected to C8:2B:96:0A:11:01: MTU 512 granted",
            "APP_START: SELF_INFO",
            "reconnected: the paired radio is back",
        ],
    );

    // Out of range: each look that fails, with the wait before the next.
    let from = logged(&[&ada]).len();
    ada.central.set_in_range(ada.address, false);
    until("a look failed", || {
        logged_since(&[&ada], from, "isn't back yet")
    })
    .await;
    ada.central.set_in_range(ada.address, true);
    until("back in range", || {
        logged_since(&[&ada], from, "reconnected")
    })
    .await;
    assert_in_order(
        &logged(&[&ada])[from..],
        &[
            "link lost",
            "reconnecting in 100ms",
            "connecting to C8:2B:96:0A:11:01",
            "connecting to C8:2B:96:0A:11:01 failed: out of range",
            "the paired radio isn't back yet (out of range): reconnecting in 100ms",
            "connected to C8:2B:96:0A:11:01: MTU 512 granted",
            "reconnected: the paired radio is back",
        ],
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_radio_log_tells_failed_link_checks_and_the_lost_link() {
    if !alone("the_radio_log_tells_failed_link_checks_and_the_lost_link").await {
        return;
    }
    super::radio_log::install();
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "MeshCore-Ada", ANDROID[0], WANTED_MTU).await;
    ada.pair().await;
    until("the link is checked", || {
        ada.count(GET_BATT_AND_STORAGE) >= 2
    })
    .await;
    let before = logged(&[&ada]);
    assert!(
        !before.iter().any(|line| line.contains("link check")),
        "answered checks are not logged: {before:?}"
    );
    ada.fake.go_quiet();
    until("the radio is back in the log", || {
        logged_since(&[&ada], before.len(), "reconnected")
    })
    .await;
    assert_in_order(
        &logged(&[&ada])[before.len()..],
        &[
            "link check (GET_BATT_AND_STORAGE) unanswered, 1 in a row",
            "link check (GET_BATT_AND_STORAGE) unanswered, 2 in a row",
            "warning: link lost: the radio stopped answering its link checks",
            "reconnecting in 100ms",
            "reconnected: the paired radio is back",
        ],
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_radio_log_tells_a_messages_way_and_never_its_text_keys_or_pin() {
    use base64::Engine as _;

    if !alone("the_radio_log_tells_a_messages_way_and_never_its_text_keys_or_pin").await {
        return;
    }
    super::radio_log::install();
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let pins: [u32; 2] = [271_828, 314_159];
    // Ada's radio puts every packet on the air twice: Bea's inbox takes the first and refuses the second.
    let ada_radio = Config {
        name: "MeshCore-Ada".to_owned(),
        ble_pin: pins[0],
        duplication: 1.0,
        ..Config::default()
    };
    let bea_radio = Config {
        name: "MeshCore-Bea".to_owned(),
        ble_pin: pins[1],
        ..Config::default()
    };
    let ada = Side::with_config(ADA, &world, ada_radio, ANDROID[0], WANTED_MTU).await;
    let bea = Side::with_config(BEA, &world, bea_radio, ANDROID[1], WANTED_MTU).await;
    put_in_range(&ada.fake, &bea.fake);
    ada.pair().await;
    bea.pair().await;
    for _ in 0..2 {
        ada.path.records().refresh().await;
        bea.path.records().refresh().await;
    }
    ada.relays_gone();
    bea.relays_gone();

    let text = "Meet me at the north gate at noon";
    let (id, went) = ada.send(text).await;
    assert_eq!(went, SendPath::Radio);
    until("received", || bea.path.store().message(&id).is_some()).await;
    until("confirmed", || {
        ada.path
            .store()
            .message(&id)
            .is_some_and(|message| message.confirmed)
    })
    .await;
    until("the duplicate is refused", || {
        logged_since(&[&ada, &bea], 0, "the inbox refused the packet")
    })
    .await;

    let all = logged(&[&ada, &bea]).join("\n");
    // What happened to it is there: sent, waiting, fetched, handed to the inbox, taken, refused again, confirmed.
    for each in [
        "SEND_TXT_MSG to ",
        ": SENT (",
        "MSG_WAITING: messages wait on the radio",
        "SYNC_NEXT_MESSAGE: a message",
        "fetched a message from ",
        "handed a packet to the inbox, from a contact's radio",
        "the inbox took the packet: a new message",
        "the inbox refused the packet: refused: ",
        "SYNC_NEXT_MESSAGE: NO_MORE_MESSAGES",
        "ACK: confirmation ",
    ] {
        assert!(all.contains(each), "no {each:?} in:\n{all}");
    }

    // Never its text, nor a word of it.
    assert!(!all.contains(text), "the text is in the log:\n{all}");
    assert!(!all.contains("north gate"));
    // Never a radio key, in hex or base64, nor the account's secret.
    for side in [&ada, &bea] {
        let own = side
            .path
            .store()
            .own_key(CHAT, super::Mesh::MeshCore)
            .expect("a radio key for the chat");
        for form in [
            hex::encode(own.key.as_slice()),
            hex::encode(own.key.as_slice()).to_uppercase(),
            base64::engine::general_purpose::STANDARD.encode(own.key.as_slice()),
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(own.key.as_slice()),
        ] {
            assert!(!all.contains(&form[..16]), "a key is in the log:\n{all}");
        }
    }
    assert!(
        !all.contains(&hex::encode([9u8; 32])[..16]),
        "the account's secret"
    );
    // Never the PIN the radios tell.
    for pin in pins {
        assert!(
            !all.contains(&pin.to_string()),
            "a PIN is in the log:\n{all}"
        );
        assert!(!all.contains(&hex::encode(pin.to_le_bytes())));
    }
    // A radio's public key only as its first six bytes, what the mesh carries anyway.
    for side in [&ada, &bea] {
        let key = hex::encode(side.fake.public_key());
        assert!(
            !all.contains(&key[..13]),
            "a whole public key is in the log"
        );
    }
}
