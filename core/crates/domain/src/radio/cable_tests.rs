// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1072). White Noise has no radio.
//! A MeshCore radio on an Android phone's USB port, used as a radio over Bluetooth or a computer's serial port is: radio
//! paths pair fake companion radios (`fake-radio`) through [`CablePorts`], over a fake USB host. The fake host does what
//! the plugin does for the app (`UsbSerial.kt`): it lists the plugged-in devices with a serial interface, shows the
//! system's USB dialog when the app may not use one yet (once for each time it is plugged in, unless the user chose it),
//! and moves bytes. Behind it each radio's bytes travel over TCP to the fake radio, as over a serial line, and come back
//! in USB's packets of 64 bytes.

use std::collections::BTreeMap;
use std::net::SocketAddr;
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

use super::ble::LinkEvent;
use super::cable::{CablePorts, UsbDevice, UsbHost};
use super::fake_state::{FakeState, SharedWorld, World, direct};
use super::{
    Connection, DOWN_AFTER, PortLink, RadioError, RadioPairingProblem, RadioPath, RadioPorts,
    RadioRecords, RadioStore, SendPath, format,
};

const ADA: &str = "aaaa000000000000000000000000000000000000000000000000000000000000";
const BEA: &str = "bbbb000000000000000000000000000000000000000000000000000000000000";
const CHAT: &str = "c1c1";
const DEADLINE: Duration = Duration::from_secs(15);
const REPLY: Duration = Duration::from_millis(400);
const OPEN: Duration = Duration::from_secs(3);
/// A USB full-speed bulk packet.
const PACKET: usize = 64;

/// MeshCore companion commands (meshcore-rs 0.2.0, `commands/base.rs`).
const APP_START: u8 = 1;
const SEND_TXT_MSG: u8 = 2;

/// Seeed's T1000-E, a MeshCore radio with a native USB serial port.
const VENDOR: u16 = 0x2886;
const PRODUCT: u16 = 0x0057;

struct Plugged {
    device: UsbDevice,
    /// The fake radio behind it; none for a device that never answers.
    radio: Option<SocketAddr>,
    /// The user let the app use it, while it stays plugged in.
    permitted: bool,
    /// The dialog was shown for it, while it stays plugged in.
    asked: bool,
}

struct OpenLink {
    write: Option<Arc<tokio::sync::Mutex<OwnedWriteHalf>>>,
    events: mpsc::UnboundedSender<LinkEvent>,
    reader: Option<JoinHandle<()>>,
}

/// The phone's USB port, in memory.
#[derive(Default)]
struct FakeUsb {
    plugged: Mutex<BTreeMap<String, Plugged>>,
    links: Mutex<BTreeMap<String, OpenLink>>,
    /// What the user answers the USB dialog.
    deny: AtomicBool,
    dialogs: AtomicUsize,
    closes: Mutex<Vec<String>>,
    kept: Mutex<Vec<bool>>,
}

impl FakeUsb {
    fn plug(&self, name: &str, product: &str, radio: Option<&FakeRadio>) {
        self.plugged.lock().unwrap().insert(
            name.to_owned(),
            Plugged {
                device: UsbDevice {
                    name: name.to_owned(),
                    product: Some(product.to_owned()),
                    manufacturer: Some("Seeed".to_owned()),
                    vendor_id: VENDOR,
                    product_id: if radio.is_some() { PRODUCT } else { 0x0001 },
                },
                radio: radio.map(FakeRadio::addr),
                permitted: false,
                asked: false,
            },
        );
    }

    /// The cable comes out: the link ends, as the plugin reports a detached device.
    fn unplug(&self, name: &str) {
        self.plugged.lock().unwrap().remove(name);
        if let Some(link) = self.links.lock().unwrap().remove(name) {
            if let Some(reader) = &link.reader {
                reader.abort();
            }
            let _ = link.events.send(LinkEvent::Closed);
        }
    }

    fn connected(&self, name: &str) -> bool {
        self.links.lock().unwrap().contains_key(name)
    }

    fn dialogs(&self) -> usize {
        self.dialogs.load(Ordering::SeqCst)
    }

    fn kept(&self) -> Vec<bool> {
        self.kept.lock().unwrap().clone()
    }
}

#[async_trait]
impl UsbHost for FakeUsb {
    async fn devices(&self) -> Result<Vec<UsbDevice>, RadioError> {
        Ok(self
            .plugged
            .lock()
            .unwrap()
            .values()
            .map(|plugged| plugged.device.clone())
            .collect())
    }

    async fn open(
        &self,
        name: &str,
        ask: bool,
        events: mpsc::UnboundedSender<LinkEvent>,
    ) -> Result<(), RadioError> {
        let radio = {
            let mut plugged = self.plugged.lock().unwrap();
            let device = plugged
                .get_mut(name)
                .ok_or_else(|| RadioError::Link("the device is gone".to_owned()))?;
            if !device.permitted {
                if !ask && device.asked {
                    return Err(RadioError::UsbRefused);
                }
                device.asked = true;
                self.dialogs.fetch_add(1, Ordering::SeqCst);
                if self.deny.load(Ordering::SeqCst) {
                    return Err(RadioError::UsbRefused);
                }
                device.permitted = true;
            }
            device.radio
        };
        let link = match radio {
            Some(addr) => {
                let stream = TcpStream::connect(addr)
                    .await
                    .map_err(|error| RadioError::Link(error.to_string()))?;
                let (mut read, write) = stream.into_split();
                let received = events.clone();
                let reader = tokio::spawn(async move {
                    // The serial line's bytes, as they come, in USB's packets.
                    let mut buffer = [0; PACKET];
                    while let Ok(count) = read.read(&mut buffer).await {
                        if count == 0 {
                            break;
                        }
                        let _ = received.send(LinkEvent::Notified(buffer[..count].to_vec()));
                    }
                    let _ = received.send(LinkEvent::Closed);
                });
                OpenLink {
                    write: Some(Arc::new(tokio::sync::Mutex::new(write))),
                    events,
                    reader: Some(reader),
                }
            }
            None => OpenLink {
                write: None,
                events,
                reader: None,
            },
        };
        self.links.lock().unwrap().insert(name.to_owned(), link);
        Ok(())
    }

    async fn write(&self, name: &str, bytes: Vec<u8>) -> Result<(), RadioError> {
        let write = {
            let links = self.links.lock().unwrap();
            let link = links.get(name).ok_or(RadioError::NotConnected)?;
            link.write.clone()
        };
        // Nothing behind it: the bytes go nowhere.
        let Some(write) = write else { return Ok(()) };
        write
            .lock()
            .await
            .write_all(&bytes)
            .await
            .map_err(|error| RadioError::Link(error.to_string()))
    }

    async fn close(&self, name: &str) {
        self.closes.lock().unwrap().push(name.to_owned());
        if let Some(link) = self.links.lock().unwrap().remove(name)
            && let Some(reader) = &link.reader
        {
            reader.abort();
        }
    }

    async fn keep_links(&self, keep: bool) {
        self.kept.lock().unwrap().push(keep);
    }
}

/// An account with its radio path, its phone's USB port, and the fake radio on the cable.
struct Side {
    _folder: tempfile::TempDir,
    account: &'static str,
    path: Arc<RadioPath>,
    fake: FakeRadio,
    usb: Arc<FakeUsb>,
}

const FIRST: &str = "/dev/bus/usb/001/002";
const AGAIN: &str = "/dev/bus/usb/001/003";

impl Side {
    async fn new(account: &'static str, world: &SharedWorld, name: &str) -> Self {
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
        let fake = FakeRadio::start(Config {
            name: name.to_owned(),
            ..Config::default()
        })
        .await
        .unwrap();
        let usb = Arc::new(FakeUsb::default());
        usb.plug(FIRST, "T1000-E", Some(&fake));
        path.use_ports(Arc::new(
            CablePorts::new(usb.clone() as Arc<dyn UsbHost>).with_timing(REPLY, OPEN),
        ));
        Self {
            _folder: folder,
            account,
            path,
            fake,
            usb,
        }
    }

    /// Pairs the radio on the cable as the user does: Connect with a USB cable instead, then Pair.
    async fn pair(&self) -> Result<(), RadioPairingProblem> {
        let ports = self.path.radio_ports(Some(PortLink::Usb)).await.unwrap();
        let port = ports
            .iter()
            .find(|port| port.description.as_deref() == Some("T1000-E"))
            .expect("the radio is plugged in");
        self.path.pair_radio(&port.path).await
    }

    fn connection(&self) -> Option<Connection> {
        self.path.status().radio.map(|radio| radio.connection)
    }

    fn count(&self, code: u8) -> usize {
        self.fake
            .commands()
            .iter()
            .filter(|command| command[0] == code)
            .count()
    }
}

fn world() -> SharedWorld {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    Arc::new(Mutex::new(world))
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

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_on_the_cable_is_used_as_a_radio_over_bluetooth() {
    let world = world();
    let ada = Side::new(ADA, &world, "MeshCore-Ada").await;
    let bea = Side::new(BEA, &world, "MeshCore-Bea").await;
    put_in_range(&ada.fake, &bea.fake);
    ada.pair().await.unwrap();
    bea.pair().await.unwrap();
    for _ in 0..2 {
        ada.path.records().refresh().await;
        bea.path.records().refresh().await;
    }
    // No relay is reachable.
    for side in [&ada, &bea] {
        let then = Instant::now()
            .checked_sub(DOWN_AFTER + Duration::from_secs(1))
            .unwrap();
        let relay = "wss://relay.example".to_owned();
        side.path.relays_changed(&[(relay.clone(), true)], then);
        side.path.relays_changed(&[(relay, false)], then);
    }
    for (from, to, text) in [(&ada, &bea, "By cable"), (&bea, &ada, "And back")] {
        let at = u32::try_from(now_ms() / 1000).unwrap();
        let id = format::message_id(from.account, at, text);
        let went = from
            .path
            .after_submit(CHAT, &id, text, u64::from(at)..=u64::from(at))
            .await;
        assert_eq!(went, SendPath::Radio);
        until("confirmed", || {
            from.path
                .store()
                .message(&id)
                .is_some_and(|message| message.confirmed)
        })
        .await;
        until("received", || to.path.store().message(&id).is_some()).await;
        assert_eq!(from.count(SEND_TXT_MSG), 1);
    }
    assert_eq!(ada.fake.on_air(), vec![OnAir::Text, OnAir::Ack]);
    for side in [&ada, &bea] {
        assert_eq!(side.connection(), Some(Connection::Connected));
        assert_eq!(side.path.port_links(), vec![PortLink::Usb]);
        let radio = side.path.status().radio.unwrap();
        assert_eq!(radio.port.as_deref(), Some("usb:/dev/bus/usb/001/002"));
        // One USB dialog, and the foreground service while paired.
        assert_eq!(side.usb.dialogs(), 1);
        assert_eq!(side.usb.kept(), vec![true]);
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn pairing_asks_and_forgetting_lets_go() {
    let ada = Side::new(ADA, &world(), "MeshCore-Ada").await;
    // A serial adapter that is no radio is listed too: only opening it tells.
    ada.usb
        .plug("/dev/bus/usb/002/001", "CP2102 USB to UART", None);
    let listed = ada.path.radio_ports(Some(PortLink::Usb)).await.unwrap();
    let seen: Vec<(&str, Option<&str>)> = listed
        .iter()
        .map(|port| (port.path.as_str(), port.description.as_deref()))
        .collect();
    assert_eq!(
        seen,
        vec![
            ("usb:/dev/bus/usb/001/002", Some("T1000-E")),
            ("usb:/dev/bus/usb/002/001", Some("CP2102 USB to UART")),
        ]
    );
    // Bluetooth isn't asked for.
    assert!(
        ada.path
            .radio_ports(Some(PortLink::Bluetooth))
            .await
            .unwrap()
            .is_empty()
    );
    assert_eq!(ada.usb.dialogs(), 0, "listing asks nothing");

    // The device that is no radio: the user allows it, it never answers, and it is let go of.
    let problem = ada.path.pair_radio("usb:/dev/bus/usb/002/001").await;
    assert_eq!(problem, Err(RadioPairingProblem::NoAnswer));
    assert!(!ada.usb.connected("/dev/bus/usb/002/001"));
    assert_eq!(ada.path.status().radio, None);

    // The user taps Deny: nothing is paired, and Pair again asks again.
    ada.usb.deny.store(true, Ordering::SeqCst);
    assert_eq!(ada.pair().await, Err(RadioPairingProblem::UsbRefused));
    assert_eq!(ada.path.status().radio, None);
    assert_eq!(ada.usb.kept(), Vec::<bool>::new());
    ada.usb.deny.store(false, Ordering::SeqCst);
    ada.pair().await.unwrap();
    assert_eq!(ada.usb.dialogs(), 3);
    assert_eq!(ada.connection(), Some(Connection::Connected));
    assert_eq!(ada.path.radio().unwrap().0.name, "MeshCore-Ada");
    assert!(ada.count(APP_START) >= 1);
    assert_eq!(ada.usb.kept(), vec![true]);

    ada.path.forget_radio().await.unwrap();
    assert!(!ada.usb.connected(FIRST));
    assert_eq!(ada.usb.kept(), vec![true, false]);
    assert_eq!(ada.path.status().radio, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_cable_plugged_in_again_asks_once_and_the_radio_is_back() {
    let ada = Side::new(ADA, &world(), "MeshCore-Ada").await;
    ada.pair().await.unwrap();
    let greetings = ada.count(APP_START);

    // The cable comes out: the app looks for the radio.
    ada.usb.unplug(FIRST);
    until("the link is lost", || {
        ada.connection() == Some(Connection::Connecting)
    })
    .await;

    // Plugged in again, under another name. The user taps Deny: the app doesn't ask again while it stays plugged in.
    ada.usb.deny.store(true, Ordering::SeqCst);
    ada.usb.plug(AGAIN, "T1000-E", Some(&ada.fake));
    until("asked once", || ada.usb.dialogs() == 2).await;
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(ada.usb.dialogs(), 2, "no second dialog for the same cable");
    assert_eq!(ada.connection(), Some(Connection::Connecting));

    // Out and in again; this time the user allows it, and the radio is back on its new name.
    ada.usb.unplug(AGAIN);
    ada.usb.deny.store(false, Ordering::SeqCst);
    ada.usb.plug(AGAIN, "T1000-E", Some(&ada.fake));
    until("the radio is back", || {
        ada.connection() == Some(Connection::Connected)
    })
    .await;
    assert_eq!(ada.usb.dialogs(), 3);
    assert!(ada.count(APP_START) > greetings, "greeted again");
    let radio = ada.path.status().radio.unwrap();
    assert_eq!(radio.port.as_deref(), Some("usb:/dev/bus/usb/001/003"));
    assert!(ada.usb.kept().iter().all(|kept| *kept));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_that_never_answers_is_let_go_of() {
    let usb = Arc::new(FakeUsb::default());
    usb.plug(FIRST, "Not a companion", None);
    let ports = CablePorts::new(usb.clone() as Arc<dyn UsbHost>).with_timing(REPLY, OPEN);
    let listed = ports
        .find("usb:/dev/bus/usb/001/002")
        .await
        .unwrap()
        .unwrap();
    let opened = ports.open(&listed.path).await;
    assert!(matches!(opened, Err(RadioError::Timeout)), "no answer");
    assert!(!usb.connected(FIRST), "the link is closed");
    assert!(usb.closes.lock().unwrap().contains(&FIRST.to_owned()));
    assert_eq!(usb.kept(), Vec::<bool>::new());
}
