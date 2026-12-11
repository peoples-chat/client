// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043). White Noise has no radio. The service and its two characteristics, and one frame per
// characteristic value, are meshcore-rs 0.2.0's (`src/meshcore/ble.rs`), which follows MeshCore's companion firmware.
//! MeshCore companion radios over Bluetooth Low Energy, on phones and Macs (#1045, beside USB: `ComputerPorts`).
//!
//! The phone's own Bluetooth stack (`plugins/radio`; a Mac runs the iPhone's) only scans, bonds, connects and moves bytes: [`BleCentral`]. Everything
//! else stays here, as for a radio over USB: [`BluetoothPorts`] lists the radios a scan finds as ports, and opens one as a
//! [`MeshCoreRadio`] over the link (`MeshCoreRadio::over_link`), watched for a silent drop (`watch_link`). Pairing,
//! opening the paired radio again and forgetting it are the radio path's, as over USB (pairing.rs).
//!
//! **Framing.** Over USB a frame is `<` or `>`, its length and the payload. Over Bluetooth there is none: the app writes
//! each frame as one value of the RX characteristic, and the radio sends each frame as one notification of the TX
//! characteristic. The phone asks for a large MTU so that every frame fits (the longest the firmware sends is 176 bytes).
//! Should a phone get a smaller one, a notification as long as the MTU allows is taken as the first piece of a longer frame,
//! and joined with what follows until a shorter piece comes or the link stays quiet for [`JOIN_WAIT`].

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use meshcore_rs::commands::CommandHandler;
use meshcore_rs::events::{EventDispatcher, EventPayload};
use meshcore_rs::reader::MessageReader;
use meshcore_rs::{EventType, MeshCoreEvent};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use super::{MeshCoreRadio, OwnedLink, Port, PortLink, Radio, RadioError, RadioPorts};

/// MeshCore's companion service: the Nordic UART service.
pub const SERVICE_UUID: &str = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
/// The characteristic the app writes frames to (meshcore-rs calls it TX: the app's sending side).
pub const RX_UUID: &str = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
/// The characteristic the radio notifies frames on.
pub const TX_UUID: &str = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
/// What a radio's port path starts with, before its Bluetooth address: `ble:AA:BB:CC:DD:EE:FF` on Android, and on iOS,
/// which hides addresses, the identifier the system gives the radio for this app: `ble:6F1C2A40-…`.
pub const PORT_PREFIX: &str = "ble:";
/// The MTU the phone asks for: Android's largest (iOS settles it by itself, commonly at 185). Radios answer with
/// what they can, at least [`MIN_MTU`] here.
pub const WANTED_MTU: u16 = 512;
/// The longest frame a companion radio sends (firmware v1.18.0), and so the longest a joined frame grows.
pub const LONGEST_FRAME: usize = 176;
/// The MTU at which every frame fits one notification: the frame and the three bytes of the ATT header.
pub const MIN_MTU: u16 = LONGEST_FRAME as u16 + 3;
/// How long a scan for radios lasts.
pub const SCAN_FOR: Duration = Duration::from_secs(5);
/// How long connecting may take, the first bond with its PIN dialog included.
pub const CONNECT_WITHIN: Duration = Duration::from_secs(120);
/// How often the link is checked ([`MeshCoreRadio::watch_link`]): a Bluetooth link can end without a word.
pub const WATCH_EVERY: Duration = Duration::from_secs(10);
/// How long a piece of a frame waits for the rest.
pub const JOIN_WAIT: Duration = Duration::from_millis(200);

/// Why Bluetooth refused, as the front end tells it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum BluetoothProblem {
    #[error("Bluetooth is off")]
    Off,
    #[error("the app may not use Bluetooth")]
    NoPermission,
    #[error("the phone didn't pair with the radio")]
    NotBonded,
}

/// A radio the phone found, or is paired with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Nearby {
    /// Its Bluetooth address, such as `C8:2B:96:0A:11:4F`.
    pub address: String,
    /// The name it announces, such as `MeshCore-R3`.
    pub name: Option<String>,
    /// How strongly the scan heard it, in dBm.
    pub signal_dbm: Option<i16>,
}

/// What the link to a radio brings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkEvent {
    /// A notification of the TX characteristic: a frame, or a piece of one.
    Notified(Vec<u8>),
    /// The link ended: out of range, the radio restarted, Bluetooth turned off, or the app closed it.
    Closed,
}

/// The phone's Bluetooth, as the plugin gives it. Every method may fail with [`RadioError::Bluetooth`].
#[async_trait]
pub trait BleCentral: Send + Sync {
    /// The radios with MeshCore's service that a scan of `duration` hears, each once, asking for the permission first.
    async fn scan(&self, duration: Duration) -> Result<Vec<Nearby>, RadioError>;

    /// The devices the phone is paired (bonded) with, without a scan. iOS keeps no such list for apps: there, the radios
    /// this app was linked to before, and those connected now.
    async fn bonded(&self) -> Result<Vec<Nearby>, RadioError>;

    /// Bonds with the radio at `address` if the phone isn't yet (the system asks for its PIN), connects, asks for
    /// [`WANTED_MTU`], and turns on the TX characteristic's notifications. What the link brings goes to `events` from
    /// then on. Returns the MTU the radio agreed to.
    async fn connect(
        &self,
        address: &str,
        events: mpsc::UnboundedSender<LinkEvent>,
    ) -> Result<u16, RadioError>;

    /// Writes `value` to the RX characteristic of the radio at `address`, and returns once it is written.
    async fn write(&self, address: &str, value: Vec<u8>) -> Result<(), RadioError>;

    /// Ends the link to the radio at `address`, if there is one.
    async fn disconnect(&self, address: &str);

    /// Keeps the process, and with it the link, running while the phone is locked: on Android a foreground service of
    /// type `connectedDevice` with its notification; on iOS the system connects the radios linked now again by itself,
    /// wakes or relaunches the app for them (the `bluetooth-central` background mode and state restoration), and lets
    /// go of any other. On while a radio is paired over Bluetooth, from the first link on.
    async fn keep_links(&self, keep: bool);
}

/// The radios a phone reaches over Bluetooth, as ports to pair on.
pub struct BluetoothPorts {
    central: Arc<dyn BleCentral>,
    /// What the last scan found, by path, for the pairing that follows it.
    found: Mutex<BTreeMap<String, Port>>,
    /// How long the radio may take to answer a command, when not meshcore-rs's five seconds: for tests.
    reply_timeout: Option<Duration>,
    /// How often the link is checked.
    watch_every: Duration,
    /// How long connecting may take.
    connect_within: Duration,
}

impl BluetoothPorts {
    pub fn new(central: Arc<dyn BleCentral>) -> Self {
        Self {
            central,
            found: Mutex::default(),
            reply_timeout: None,
            watch_every: WATCH_EVERY,
            connect_within: CONNECT_WITHIN,
        }
    }

    /// Waits `reply` for each answer, checks the link every `watch`, and gives up connecting after `connect`: for tests.
    pub fn with_timing(mut self, reply: Duration, watch: Duration, connect: Duration) -> Self {
        self.reply_timeout = Some(reply);
        self.watch_every = watch;
        self.connect_within = connect;
        self
    }

    fn found(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Port>> {
        self.found.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[async_trait]
impl RadioPorts for BluetoothPorts {
    /// The radios a scan finds, the strongest first.
    async fn list(&self) -> Result<Vec<Port>, RadioError> {
        log::info!("scan started, for {} s", SCAN_FOR.as_secs());
        let found = self.central.scan(SCAN_FOR).await.map_err(|error| {
            log::info!("scan failed: {error}");
            error
        })?;
        log::info!("scan found {}", describe_found(&found));
        let mut ports: Vec<Port> = found.into_iter().map(port).collect();
        ports.sort_by(|a, b| {
            b.signal_dbm
                .unwrap_or(i16::MIN)
                .cmp(&a.signal_dbm.unwrap_or(i16::MIN))
                .then_with(|| a.path.cmp(&b.path))
        });
        *self.found() = ports
            .iter()
            .map(|port| (port.path.clone(), port.clone()))
            .collect();
        Ok(ports)
    }

    async fn open(&self, path: &str) -> Result<Arc<dyn Radio>, RadioError> {
        let address = address_of(path)?;
        log::info!("connecting to {address}, asking for an MTU of {WANTED_MTU}");
        let (events, notified) = mpsc::unbounded_channel();
        let connected =
            tokio::time::timeout(self.connect_within, self.central.connect(&address, events)).await;
        let mtu = match connected {
            Ok(Ok(mtu)) => mtu,
            Ok(Err(error)) => {
                log::info!("connecting to {address} failed: {error}");
                self.central.disconnect(&address).await;
                return Err(error);
            }
            Err(_) => {
                log::info!(
                    "connecting to {address} failed: no link within {} s",
                    self.connect_within.as_secs()
                );
                self.central.disconnect(&address).await;
                return Err(RadioError::Timeout);
            }
        };
        log::info!("connected to {address}: MTU {mtu} granted");
        if mtu < MIN_MTU {
            log::warn!("the radio agreed to an MTU of {mtu}: longer frames go in pieces");
        }
        let link = BleLink::start(
            Arc::clone(&self.central),
            address,
            notified,
            mtu,
            self.reply_timeout,
        );
        let commands = Arc::clone(&link.commands);
        let dispatcher = Arc::clone(&link.dispatcher);
        // A radio that doesn't answer its greeting closes the link (`over_link`).
        let radio = MeshCoreRadio::over_link(commands, &dispatcher, Box::new(link)).await?;
        radio.watch_link(self.watch_every);
        self.central.keep_links(true).await;
        Ok(Arc::new(radio))
    }

    fn links(&self) -> Vec<PortLink> {
        vec![PortLink::Bluetooth]
    }

    /// One the last scan found, or one the phone is paired with: no second scan.
    async fn find(&self, path: &str) -> Result<Option<Port>, RadioError> {
        if let Some(port) = self.found().get(path).cloned() {
            return Ok(Some(port));
        }
        Ok(self
            .reachable(path)
            .await?
            .into_iter()
            .find(|port| port.path == path))
    }

    /// The radios the phone is paired with. A scan every few seconds would drain the battery, and Android refuses more
    /// than five scans in 30 seconds; connecting to a known address needs none.
    async fn reachable(&self, _paired: &str) -> Result<Vec<Port>, RadioError> {
        Ok(self.central.bonded().await?.into_iter().map(port).collect())
    }

    async fn forgotten(&self) {
        self.central.keep_links(false).await;
    }
}

/// The port of a radio the phone found.
fn port(nearby: Nearby) -> Port {
    Port {
        path: format!("{PORT_PREFIX}{}", nearby.address),
        description: nearby.name.filter(|name| !name.trim().is_empty()),
        // The address goes with the radio, as a USB serial number does.
        serial_number: Some(nearby.address),
        signal_dbm: nearby.signal_dbm,
    }
}

/// What a scan found, for the radio log: each radio's name, address and signal, or that it found none.
fn describe_found(found: &[Nearby]) -> String {
    if found.is_empty() {
        return "no radio".to_owned();
    }
    let radios: Vec<String> = found
        .iter()
        .map(|radio| {
            let name = radio.name.as_deref().unwrap_or("a radio without a name");
            match radio.signal_dbm {
                Some(signal) => format!("{name} ({}, {signal} dBm)", radio.address),
                None => format!("{name} ({})", radio.address),
            }
        })
        .collect();
    format!("{}: {}", radios.len(), radios.join(", "))
}

/// The Bluetooth address in a port's path.
fn address_of(path: &str) -> Result<String, RadioError> {
    path.strip_prefix(PORT_PREFIX)
        .filter(|address| !address.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| RadioError::Link(format!("{path} is not a Bluetooth radio")))
}

/// An open link to a radio over Bluetooth: meshcore-rs's command handler and event dispatcher on one side, the phone's
/// Bluetooth on the other. Closing or dropping it ends the link.
///
/// The phone ends links by the radio's address, and a new link to the radio takes the address over. So a link ends the
/// phone's link only once, and only while it is its own: not after the phone said it ended, nor after it was closed.
/// Before #488 a radio let go of later (an Arc held by a send in flight) ended the link that replaced it, and the path
/// connected again, and again.
pub struct BleLink {
    pub commands: Arc<tokio::sync::Mutex<CommandHandler>>,
    pub dispatcher: Arc<EventDispatcher>,
    central: Arc<dyn BleCentral>,
    address: String,
    tasks: Vec<JoinHandle<()>>,
    /// The phone said that the link ended, or this side ended it.
    ended: Arc<AtomicBool>,
}

impl BleLink {
    /// Starts moving frames between meshcore-rs and the radio at `address`, connected with `mtu`.
    pub fn start(
        central: Arc<dyn BleCentral>,
        address: String,
        notified: mpsc::UnboundedReceiver<LinkEvent>,
        mtu: u16,
        reply_timeout: Option<Duration>,
    ) -> Self {
        let (to_radio, frames) = mpsc::channel::<Vec<u8>>(64);
        let dispatcher = Arc::new(EventDispatcher::new());
        let reader = Arc::new(MessageReader::new(Arc::clone(&dispatcher)));
        let mut handler =
            CommandHandler::new(to_radio, Arc::clone(&dispatcher), Arc::clone(&reader));
        if let Some(timeout) = reply_timeout {
            handler.set_default_timeout(timeout);
        }
        let payload = usize::from(mtu.saturating_sub(3)).max(1);
        let ended = Arc::new(AtomicBool::new(false));
        let tasks = vec![
            tokio::spawn(write_frames(
                Arc::clone(&central),
                address.clone(),
                frames,
                payload,
                Arc::clone(&dispatcher),
            )),
            tokio::spawn(read_frames(
                notified,
                payload,
                reader,
                Arc::clone(&dispatcher),
                Arc::clone(&ended),
            )),
        ];
        Self {
            commands: Arc::new(tokio::sync::Mutex::new(handler)),
            dispatcher,
            central,
            address,
            tasks,
            ended,
        }
    }
}

#[async_trait]
impl OwnedLink for BleLink {
    async fn close(&self) {
        for task in &self.tasks {
            task.abort();
        }
        if !self.ended.swap(true, Ordering::SeqCst) {
            self.central.disconnect(&self.address).await;
        }
    }
}

impl Drop for BleLink {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        let central = Arc::clone(&self.central);
        let address = self.address.clone();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move { central.disconnect(&address).await });
        }
    }
}

/// Writes each frame meshcore-rs sends as one value, or in pieces of `payload` bytes when the MTU is too small for it.
async fn write_frames(
    central: Arc<dyn BleCentral>,
    address: String,
    mut frames: mpsc::Receiver<Vec<u8>>,
    payload: usize,
    dispatcher: Arc<EventDispatcher>,
) {
    while let Some(frame) = frames.recv().await {
        for piece in frame.chunks(payload) {
            if let Err(error) = central.write(&address, piece.to_vec()).await {
                log::info!("could not write to the radio: {error}");
                disconnected(&dispatcher).await;
                return;
            }
        }
    }
}

/// Passes each frame the radio notifies to meshcore-rs, joining pieces ([`Joiner`]), until the link ends.
async fn read_frames(
    mut notified: mpsc::UnboundedReceiver<LinkEvent>,
    payload: usize,
    reader: Arc<MessageReader>,
    dispatcher: Arc<EventDispatcher>,
    ended: Arc<AtomicBool>,
) {
    let mut joiner = Joiner::new(payload);
    loop {
        let next = if joiner.waiting() {
            match tokio::time::timeout(JOIN_WAIT, notified.recv()).await {
                Ok(next) => next,
                Err(_) => {
                    if let Some(frame) = joiner.flush() {
                        handle(&reader, frame).await;
                    }
                    continue;
                }
            }
        } else {
            notified.recv().await
        };
        match next {
            Some(LinkEvent::Notified(piece)) => {
                for frame in joiner.push(&piece) {
                    handle(&reader, frame).await;
                }
            }
            Some(LinkEvent::Closed) | None => break,
        }
    }
    // The phone let go of the link: the address may soon be a new link's.
    ended.store(true, Ordering::SeqCst);
    log::info!("link lost: the phone says the radio's Bluetooth link ended");
    disconnected(&dispatcher).await;
}

pub(super) async fn handle(reader: &MessageReader, frame: Vec<u8>) {
    if let Err(error) = reader.handle_rx(frame).await {
        log::info!("could not read a frame from the radio: {error}");
    }
}

pub(super) async fn disconnected(dispatcher: &EventDispatcher) {
    dispatcher
        .emit(MeshCoreEvent::new(
            EventType::Disconnected,
            EventPayload::None,
        ))
        .await;
}

/// The codes of the frames that bring a received text (MeshCore's `CONTACT_MSG_RECV`, `CHANNEL_MSG_RECV` and their V3
/// forms): the text runs to the frame's end.
const TEXT_FRAMES: [u8; 4] = [7, 8, 16, 17];
/// The codes of the frames the radio pushes without being asked (`0x80` to `0x8F`): that a message waits, a confirmation,
/// an advert and the like.
const PUSH_CODES: std::ops::RangeInclusive<u8> = 0x80..=0x8f;

/// Puts frames together from notifications. With an MTU that holds every frame, each notification is a frame. With a
/// smaller one, a notification of the full `payload` is the start of a longer frame, which ends with a shorter piece, at
/// [`LONGEST_FRAME`], or when nothing more comes ([`Joiner::flush`]).
///
/// A text whose frame is a whole number of pieces long waits for the rest that doesn't come, and the radio's next push,
/// such as that another message waits, can come meanwhile (#488: at an MTU of 23 one was taken as the text's last byte).
/// So while a text's frame waits, a notification that starts with a push code starts a frame of its own: the app's texts
/// are base64, which never holds such a byte.
#[derive(Debug)]
pub struct Joiner {
    payload: usize,
    pending: Vec<u8>,
}

impl Joiner {
    pub fn new(payload: usize) -> Self {
        Self {
            payload,
            pending: Vec::new(),
        }
    }

    /// Takes a notification; the frames it completes come back, in order.
    pub fn push(&mut self, piece: &[u8]) -> Vec<Vec<u8>> {
        let Some(first) = piece.first() else {
            return Vec::new();
        };
        let mut frames = Vec::new();
        let text_waits = self
            .pending
            .first()
            .is_some_and(|code| TEXT_FRAMES.contains(code));
        if text_waits && PUSH_CODES.contains(first) {
            frames.push(std::mem::take(&mut self.pending));
        }
        self.pending.extend_from_slice(piece);
        let more_may_follow = self.payload < LONGEST_FRAME
            && piece.len() == self.payload
            && self.pending.len() < LONGEST_FRAME;
        if !more_may_follow {
            frames.push(std::mem::take(&mut self.pending));
        }
        frames
    }

    /// Whether a piece waits for the rest.
    pub fn waiting(&self) -> bool {
        !self.pending.is_empty()
    }

    /// What waits, as a whole frame: nothing more came.
    pub fn flush(&mut self) -> Option<Vec<u8>> {
        self.waiting().then(|| std::mem::take(&mut self.pending))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_notification_is_a_frame_when_the_mtu_holds_every_frame() {
        let mut joiner = Joiner::new(usize::from(WANTED_MTU) - 3);
        assert_eq!(joiner.push(&[5, 1, 2]), [vec![5, 1, 2]]);
        assert_eq!(joiner.push(&[7; 176]), [vec![7; 176]]);
        assert!(!joiner.waiting());
        // An empty notification is nothing.
        assert!(joiner.push(&[]).is_empty());
    }

    #[test]
    fn pieces_of_the_full_size_are_joined_until_a_shorter_one() {
        // Android's default MTU of 23: 20 bytes a notification.
        let mut joiner = Joiner::new(20);
        assert!(joiner.push(&[1; 20]).is_empty());
        assert!(joiner.push(&[2; 20]).is_empty());
        assert_eq!(
            joiner.push(&[3; 7]),
            [[vec![1; 20], vec![2; 20], vec![3; 7]].concat()]
        );
        // A short frame on its own.
        assert_eq!(joiner.push(&[4; 3]), [vec![4; 3]]);
    }

    #[test]
    fn a_frame_of_exactly_the_full_size_comes_out_when_nothing_follows() {
        let mut joiner = Joiner::new(20);
        assert!(joiner.push(&[9; 20]).is_empty());
        assert!(joiner.waiting());
        assert_eq!(joiner.flush(), Some(vec![9; 20]));
        assert_eq!(joiner.flush(), None);
    }

    #[test]
    fn a_push_ends_a_text_frame_that_waits_for_more() {
        // #488: a text whose frame is exactly three notifications long, then the radio's push that a message waits.
        let mut joiner = Joiner::new(20);
        let text = [vec![16], vec![b'A'; 59]].concat();
        for piece in text.chunks(20) {
            assert!(joiner.push(piece).is_empty());
        }
        assert_eq!(joiner.push(&[0x83]), [text.clone(), vec![0x83]]);
        assert!(!joiner.waiting());
        // A confirmation, then an advert in two pieces, after such a text.
        for piece in text.chunks(20) {
            joiner.push(piece);
        }
        assert_eq!(joiner.push(&[0x82; 9]), [text.clone(), vec![0x82; 9]]);
        let advert = [vec![0x80], vec![7; 32]].concat();
        for piece in text.chunks(20) {
            joiner.push(piece);
        }
        assert_eq!(joiner.push(&advert[..20]), std::slice::from_ref(&text));
        assert_eq!(joiner.push(&advert[20..]), std::slice::from_ref(&advert));
        // A text goes on with text; other frames, such as a contact, go on with any byte.
        assert!(joiner.push(&text[..20]).is_empty());
        assert!(joiner.push(&[b'B'; 20]).is_empty());
        let contact = [vec![3], vec![0x83; 19]].concat();
        let mut joiner = Joiner::new(20);
        assert!(joiner.push(&contact).is_empty());
        assert!(joiner.push(&[0x83; 20]).is_empty());
        assert_eq!(joiner.flush().map(|frame| frame.len()), Some(40));
    }

    #[test]
    fn a_frame_stops_growing_at_the_longest_the_firmware_sends() {
        let mut joiner = Joiner::new(20);
        for _ in 0..8 {
            assert!(joiner.push(&[1; 20]).is_empty());
        }
        // 180 bytes: past the longest frame, so it ends here.
        let frames = joiner.push(&[1; 20]);
        assert_eq!(frames.iter().map(Vec::len).collect::<Vec<_>>(), [180]);
    }

    #[test]
    fn ports_carry_the_address_name_and_signal() {
        let port = port(Nearby {
            address: "C8:2B:96:0A:11:4F".to_owned(),
            name: Some("MeshCore-R3".to_owned()),
            signal_dbm: Some(-61),
        });
        assert_eq!(port.path, "ble:C8:2B:96:0A:11:4F");
        assert_eq!(port.description.as_deref(), Some("MeshCore-R3"));
        assert_eq!(port.serial_number.as_deref(), Some("C8:2B:96:0A:11:4F"));
        assert_eq!(port.signal_dbm, Some(-61));
        assert_eq!(PortLink::of(&port.path), PortLink::Bluetooth);
        assert_eq!(PortLink::of("/dev/cu.usbmodem1101"), PortLink::Usb);
        assert_eq!(address_of(&port.path).unwrap(), "C8:2B:96:0A:11:4F");
        assert!(address_of("/dev/ttyACM0").is_err());
        assert!(address_of("ble:").is_err());
        // A blank name is no name.
        let unnamed = super::port(Nearby {
            address: "AA".to_owned(),
            name: Some("  ".to_owned()),
            signal_dbm: None,
        });
        assert_eq!(unnamed.description, None);
        // On an iPhone the address is iOS's identifier for the radio (#1044).
        let iphone = super::port(Nearby {
            address: "6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A01".to_owned(),
            name: Some("MeshCore-R3".to_owned()),
            signal_dbm: Some(-70),
        });
        assert_eq!(iphone.path, "ble:6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A01");
        assert_eq!(PortLink::of(&iphone.path), PortLink::Bluetooth);
        assert_eq!(
            address_of(&iphone.path).unwrap(),
            "6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A01"
        );
    }

    #[test]
    fn the_uuids_are_meshcores_nordic_uart_service() {
        for uuid in [SERVICE_UUID, RX_UUID, TX_UUID] {
            assert!(uuid.ends_with("-b5a3-f393-e0a9-e50e24dcca9e"), "{uuid}");
        }
        assert!(SERVICE_UUID.starts_with("6e400001"));
        assert!(RX_UUID.starts_with("6e400002"));
        assert!(TX_UUID.starts_with("6e400003"));
        assert_eq!(MIN_MTU, 179);
    }
}
