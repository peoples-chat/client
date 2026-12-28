// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1072). White Noise has no radio. The framing is meshcore-rs 0.2.0's for a serial link
// (`src/meshcore/mod.rs`: `frame_packet` and `read_task`), which follows MeshCore's companion firmware.
//! MeshCore companion radios on an Android phone's USB port, by cable (USB host, CDC-ACM), beside Bluetooth (ble.rs).
//!
//! Android gives apps no serial ports: the plugin (`plugins/radio`, `UsbSerial.kt`) lists the USB devices that have a
//! CDC-ACM serial interface, asks the user whether the app may use one (the system's USB dialog), sets the line to
//! 115200 baud 8N1, and moves bytes both ways: [`UsbHost`]. Everything else is here, as for Bluetooth: [`CablePorts`]
//! lists those devices as ports, and opens one as a [`MeshCoreRadio`] over the link (`MeshCoreRadio::over_link`).
//! Pairing, opening the paired radio again and forgetting it are the radio path's (pairing.rs).
//!
//! **Framing.** As on a computer's serial port: the app writes `<`, the length as a little-endian u16, and the payload;
//! the radio answers with `>` in place of `<`. The bytes come in pieces of any size ([`Unframer`]).
//!
//! **The USB dialog.** Android asks again each time the cable is plugged in. Pairing asks; looking for the paired radio
//! again after the cable came out asks once for each time it is plugged in, so that a "Deny" is not asked again every few
//! seconds (`UsbSerial.kt`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use meshcore_rs::commands::CommandHandler;
use meshcore_rs::events::EventDispatcher;
use meshcore_rs::reader::MessageReader;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use super::ble::{LinkEvent, disconnected, handle};
use super::{MeshCoreRadio, OwnedLink, Port, PortLink, Radio, RadioError, RadioPorts};

/// What a radio's port path starts with, before the name Android gives the USB device: `usb:/dev/bus/usb/001/002`.
pub const PORT_PREFIX: &str = "usb:";
/// How long opening may take, the system's USB dialog included.
pub const OPEN_WITHIN: Duration = Duration::from_secs(120);
/// What starts a frame to the radio.
const TO_RADIO: u8 = b'<';
/// What starts a frame from the radio. meshcore-rs takes either.
const FROM_RADIO: u8 = b'>';

/// A USB device on the phone's port with a CDC-ACM serial interface.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UsbDevice {
    /// The name Android gives it while it is plugged in, such as `/dev/bus/usb/001/002`. It changes when it is plugged in
    /// again.
    pub name: String,
    /// Its USB product name, such as `T1000-E`, and its maker.
    pub product: Option<String>,
    pub manufacturer: Option<String>,
    pub vendor_id: u16,
    pub product_id: u16,
}

/// The phone's USB port, as the plugin gives it.
#[async_trait]
pub trait UsbHost: Send + Sync {
    /// The USB devices plugged in now that have a CDC-ACM serial interface.
    async fn devices(&self) -> Result<Vec<UsbDevice>, RadioError>;

    /// Opens the device `name`: asks the user first if the app may not use it yet (`ask`: also when the user refused it
    /// already while it stayed plugged in), claims its serial interface, and sets the line. What it sends goes to
    /// `events` from then on. Fails with [`RadioError::UsbRefused`] when the user refused.
    async fn open(
        &self,
        name: &str,
        ask: bool,
        events: mpsc::UnboundedSender<LinkEvent>,
    ) -> Result<(), RadioError>;

    /// Writes `bytes` to the device `name`, and returns once they are written.
    async fn write(&self, name: &str, bytes: Vec<u8>) -> Result<(), RadioError>;

    /// Ends the link to the device `name`, if there is one.
    async fn close(&self, name: &str);

    /// Keeps the process, and with it the link, running while the phone is locked: Android's foreground service, as for
    /// Bluetooth ([`super::ble::BleCentral::keep_links`]).
    async fn keep_links(&self, keep: bool);
}

/// The radios plugged into a phone's USB port, as ports to pair on.
pub struct CablePorts {
    host: Arc<dyn UsbHost>,
    /// The port the user chose last ([`RadioPorts::find`] before pairing): opening it asks even after a "Deny".
    chosen: Mutex<Option<String>>,
    /// How long the radio may take to answer a command, when not meshcore-rs's five seconds: for tests.
    reply_timeout: Option<Duration>,
    open_within: Duration,
}

impl CablePorts {
    pub fn new(host: Arc<dyn UsbHost>) -> Self {
        Self {
            host,
            chosen: Mutex::default(),
            reply_timeout: None,
            open_within: OPEN_WITHIN,
        }
    }

    /// Waits `reply` for each answer, and gives up opening after `open`: for tests.
    pub fn with_timing(mut self, reply: Duration, open: Duration) -> Self {
        self.reply_timeout = Some(reply);
        self.open_within = open;
        self
    }

    fn chosen(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.chosen.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[async_trait]
impl RadioPorts for CablePorts {
    /// The devices with a serial interface, by name.
    async fn list(&self) -> Result<Vec<Port>, RadioError> {
        let mut ports: Vec<Port> = self.host.devices().await?.into_iter().map(port).collect();
        ports.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(ports)
    }

    async fn open(&self, path: &str) -> Result<Arc<dyn Radio>, RadioError> {
        let name = name_of(path)?;
        let ask = self.chosen().take().as_deref() == Some(path);
        let (events, received) = mpsc::unbounded_channel();
        let opened =
            tokio::time::timeout(self.open_within, self.host.open(&name, ask, events)).await;
        match opened {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                self.host.close(&name).await;
                return Err(error);
            }
            Err(_) => {
                self.host.close(&name).await;
                return Err(RadioError::Timeout);
            }
        }
        let link = CableLink::start(Arc::clone(&self.host), name, received, self.reply_timeout);
        let commands = Arc::clone(&link.commands);
        let dispatcher = Arc::clone(&link.dispatcher);
        // A device that doesn't answer the greeting closes the link (`over_link`).
        let radio = MeshCoreRadio::over_link(commands, &dispatcher, Box::new(link)).await?;
        self.host.keep_links(true).await;
        Ok(Arc::new(radio))
    }

    fn links(&self) -> Vec<PortLink> {
        vec![PortLink::Usb]
    }

    /// As listed; the user chose it, so opening it may ask again.
    async fn find(&self, path: &str) -> Result<Option<Port>, RadioError> {
        let found = self
            .list()
            .await?
            .into_iter()
            .find(|port| port.path == path);
        *self.chosen() = found.as_ref().map(|port| port.path.clone());
        Ok(found)
    }

    async fn forgotten(&self) {
        self.host.keep_links(false).await;
    }
}

/// The port of a device on the USB port.
fn port(device: UsbDevice) -> Port {
    let named = |text: Option<String>| {
        text.map(|text| text.trim().to_owned())
            .filter(|text| !text.is_empty())
    };
    let id = format!("{:04x}:{:04x}", device.vendor_id, device.product_id);
    Port {
        path: format!("{PORT_PREFIX}{}", device.name),
        description: Some(
            named(device.product)
                .or_else(|| named(device.manufacturer))
                .unwrap_or_else(|| format!("USB {id}")),
        ),
        // Android shows a device's serial number only once the app may use it, and the name changes when the cable is
        // plugged in again: the vendor and product go with the radio. Opening checks that it is the paired radio.
        serial_number: Some(format!("{PORT_PREFIX}{id}")),
        signal_dbm: None,
    }
}

/// The USB device's name in a port's path.
fn name_of(path: &str) -> Result<String, RadioError> {
    path.strip_prefix(PORT_PREFIX)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| RadioError::Link(format!("{path} is not a USB device")))
}

/// An open link to a radio on the USB port: meshcore-rs's command handler and event dispatcher on one side, the plugin on
/// the other. Closing or dropping it ends the link, once, and not after the plugin said it ended: the plugin closes devices
/// by name, and a link opened again takes the name over (as `BleLink`, #488).
pub struct CableLink {
    pub commands: Arc<tokio::sync::Mutex<CommandHandler>>,
    pub dispatcher: Arc<EventDispatcher>,
    host: Arc<dyn UsbHost>,
    name: String,
    tasks: Vec<JoinHandle<()>>,
    /// The plugin said that the link ended, or this side ended it.
    ended: Arc<AtomicBool>,
}

impl CableLink {
    /// Starts moving frames between meshcore-rs and the device `name`, opened already.
    pub fn start(
        host: Arc<dyn UsbHost>,
        name: String,
        received: mpsc::UnboundedReceiver<LinkEvent>,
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
        let ended = Arc::new(AtomicBool::new(false));
        let tasks = vec![
            tokio::spawn(write_frames(
                Arc::clone(&host),
                name.clone(),
                frames,
                Arc::clone(&dispatcher),
            )),
            tokio::spawn(read_frames(
                received,
                reader,
                Arc::clone(&dispatcher),
                Arc::clone(&ended),
            )),
        ];
        Self {
            commands: Arc::new(tokio::sync::Mutex::new(handler)),
            dispatcher,
            host,
            name,
            tasks,
            ended,
        }
    }
}

#[async_trait]
impl OwnedLink for CableLink {
    async fn close(&self) {
        for task in &self.tasks {
            task.abort();
        }
        if !self.ended.swap(true, Ordering::SeqCst) {
            self.host.close(&self.name).await;
        }
    }
}

impl Drop for CableLink {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
        if self.ended.swap(true, Ordering::SeqCst) {
            return;
        }
        let host = Arc::clone(&self.host);
        let name = self.name.clone();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn(async move { host.close(&name).await });
        }
    }
}

/// A frame to the radio: `<`, its length, and the payload.
pub fn frame(payload: &[u8]) -> Vec<u8> {
    let length = u16::try_from(payload.len()).unwrap_or(u16::MAX);
    let mut framed = Vec::with_capacity(payload.len() + 3);
    framed.push(TO_RADIO);
    framed.extend_from_slice(&length.to_le_bytes());
    framed.extend_from_slice(&payload[..usize::from(length)]);
    framed
}

/// Writes each frame meshcore-rs sends, framed, until a write fails.
async fn write_frames(
    host: Arc<dyn UsbHost>,
    name: String,
    mut frames: mpsc::Receiver<Vec<u8>>,
    dispatcher: Arc<EventDispatcher>,
) {
    while let Some(payload) = frames.recv().await {
        if let Err(error) = host.write(&name, frame(&payload)).await {
            log::info!("could not write to the radio: {error}");
            disconnected(&dispatcher).await;
            return;
        }
    }
}

/// Passes each frame the radio sends to meshcore-rs, until the link ends.
async fn read_frames(
    mut received: mpsc::UnboundedReceiver<LinkEvent>,
    reader: Arc<MessageReader>,
    dispatcher: Arc<EventDispatcher>,
    ended: Arc<AtomicBool>,
) {
    let mut unframer = Unframer::default();
    while let Some(LinkEvent::Notified(bytes)) = received.recv().await {
        for frame in unframer.push(&bytes) {
            handle(&reader, frame).await;
        }
    }
    ended.store(true, Ordering::SeqCst);
    disconnected(&dispatcher).await;
}

/// Takes the frames out of the bytes a serial link brings, as meshcore-rs's `read_task` does: anything before a start
/// byte is skipped, and a frame waits for the rest of its payload.
#[derive(Debug, Default)]
pub struct Unframer {
    pending: Vec<u8>,
}

impl Unframer {
    /// Takes `bytes`; the frames they complete come back, in order.
    pub fn push(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        self.pending.extend_from_slice(bytes);
        let mut frames = Vec::new();
        loop {
            let start = self
                .pending
                .iter()
                .position(|byte| *byte == FROM_RADIO || *byte == TO_RADIO);
            let Some(start) = start else {
                self.pending.clear();
                break;
            };
            self.pending.drain(..start);
            let [_, low, high, ..] = self.pending[..] else {
                break;
            };
            let length = usize::from(u16::from_le_bytes([low, high]));
            if self.pending.len() < 3 + length {
                break;
            }
            frames.push(self.pending[3..3 + length].to_vec());
            self.pending.drain(..3 + length);
        }
        frames
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_to_the_radio_are_framed_as_meshcore_rs_frames_them() {
        assert_eq!(frame(&[1, 2, 3]), vec![b'<', 3, 0, 1, 2, 3]);
        assert_eq!(frame(&[]), vec![b'<', 0, 0]);
        let long = frame(&[0xAA; 256]);
        assert_eq!(&long[..3], &[b'<', 0, 1]);
        assert_eq!(long.len(), 259);
    }

    #[test]
    fn frames_from_the_radio_are_taken_out_of_pieces_of_any_size() {
        let mut stream = Vec::new();
        for payload in [&[5u8, 1, 2][..], &[7; 176][..], &[][..], &[9][..]] {
            stream.push(b'>');
            stream.extend_from_slice(&u16::try_from(payload.len()).unwrap().to_le_bytes());
            stream.extend_from_slice(payload);
        }
        let expected = vec![vec![5, 1, 2], vec![7; 176], vec![], vec![9]];
        // At once, a byte at a time, and in USB's packets of 64.
        for size in [stream.len(), 1, 64] {
            let mut unframer = Unframer::default();
            let frames: Vec<Vec<u8>> = stream
                .chunks(size)
                .flat_map(|piece| unframer.push(piece))
                .collect();
            assert_eq!(frames, expected, "in pieces of {size}");
            assert!(unframer.pending.is_empty());
        }
    }

    #[test]
    fn noise_before_a_frame_is_skipped() {
        let mut unframer = Unframer::default();
        // A boot message on the console, then a frame.
        assert_eq!(unframer.push(b"booting\r\n"), Vec::<Vec<u8>>::new());
        assert!(unframer.pending.is_empty());
        assert_eq!(unframer.push(&[0x00, b'>', 2, 0, 4]), Vec::<Vec<u8>>::new());
        assert_eq!(unframer.push(&[2]), vec![vec![4, 2]]);
    }

    #[test]
    fn ports_carry_the_device_name_and_what_it_says_it_is() {
        let device = UsbDevice {
            name: "/dev/bus/usb/001/002".to_owned(),
            product: Some("T1000-E".to_owned()),
            manufacturer: Some("Seeed".to_owned()),
            vendor_id: 0x2886,
            product_id: 0x0057,
        };
        let port = port(device.clone());
        assert_eq!(port.path, "usb:/dev/bus/usb/001/002");
        assert_eq!(port.description.as_deref(), Some("T1000-E"));
        assert_eq!(port.serial_number.as_deref(), Some("usb:2886:0057"));
        assert_eq!(port.signal_dbm, None);
        assert_eq!(PortLink::of(&port.path), PortLink::Usb);
        assert_eq!(name_of(&port.path).unwrap(), "/dev/bus/usb/001/002");
        assert!(name_of("ble:C8:2B:96:0A:11:4F").is_err());
        assert!(name_of("usb:").is_err());
        // No product name: the maker's; neither: the ids.
        let maker = super::port(UsbDevice {
            product: Some(" ".to_owned()),
            ..device.clone()
        });
        assert_eq!(maker.description.as_deref(), Some("Seeed"));
        let bare = super::port(UsbDevice {
            product: None,
            manufacturer: None,
            ..device
        });
        assert_eq!(bare.description.as_deref(), Some("USB 2886:0057"));
    }
}
