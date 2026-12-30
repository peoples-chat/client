// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio/meshcore.rs. White Noise has no radio.
//! MeshCore through meshcore-rs: a companion radio, reached over USB serial on desktops, or
//! over TCP, as the radio lab reaches a Bluetooth radio through a bridge.
//!
//! meshcore-rs speaks the MeshCore companion protocol. This adapter turns its commands and
//! events into [`Radio`]. On phones the crate is built without a link of its own, and a link the
//! app runs itself, such as Bluetooth, uses [`MeshCoreRadio::over`].
//!
//! A Bluetooth link can end without anyone saying so: nothing arrives any more, and what is
//! written goes nowhere. [`MeshCoreRadio::watch_link`] notices that.
//!
//! Notes on meshcore-rs 0.2.0 that this code works around are in `docs/radio.md`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use async_trait::async_trait;
use meshcore_rs::commands::{CommandHandler, Destination};
use meshcore_rs::events::{Contact, EventDispatcher, EventPayload, EventType, MeshCoreEvent};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;

use super::{
    ContactKind, EVENT_BUFFER, Mesh, Radio, RadioChannel, RadioContact, RadioError, RadioEvent,
    RadioInfo, RadioSettings, Sent, check_text, contact_name, key_prefix,
};

/// The most text one MeshCore message holds, in bytes of UTF-8 (firmware v1.18.0).
pub const MAX_TEXT_BYTES: usize = 160;
/// MeshCore companion radios talk at this rate over USB serial.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const BAUD_RATE: u32 = 115_200;
/// MeshCore's text type for plain messages. CLI replies from repeaters and signed room posts use
/// others.
const TXT_PLAIN: u8 = 0;
/// How often a TCP link is checked, as long as nothing else says that it ended.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
const TCP_WATCH_EVERY: Duration = Duration::from_secs(10);
/// How long a radio may take to answer a link check, at most.
const LINK_CHECK_REPLY: Duration = Duration::from_secs(5);
/// How many link checks in a row a radio may leave unanswered before its link counts as lost.
/// A busy radio can lose one answer.
const MISSED_CHECKS: u32 = 2;
/// MeshCore's command for the battery level and storage: what a link check asks for. It changes
/// nothing on the radio and puts nothing on the air.
const CMD_GET_BATT_AND_STORAGE: u8 = 20;
/// MeshCore's command that sets the frequency, bandwidth, spreading factor and coding rate (`CMD_SET_RADIO_PARAMS`;
/// meshcore-rs 0.2.0 names it and sends nothing with it).
const CMD_SET_RADIO_PARAMS: u8 = 11;
/// MeshCore's command that sets the transmit power (`CMD_SET_RADIO_TX_POWER`).
const CMD_SET_RADIO_TX_POWER: u8 = 12;
/// How long a radio may take to answer a change of its settings, at most: meshcore-rs's own wait for a command.
const SETTINGS_REPLY: Duration = Duration::from_secs(5);
/// MeshCore's command that reads one channel's slot (`CMD_GET_CHANNEL`): its name and key. It changes nothing.
const CMD_GET_CHANNEL: u8 = 31;
/// MeshCore's command that sends a text to a channel (`CMD_SEND_CHANNEL_TXT_MSG`).
const CMD_SEND_CHANNEL_TXT_MSG: u8 = 3;
/// How many channel slots to read when the radio doesn't say how many it has (firmware before DEVICE_INFO v3).
const DEFAULT_CHANNEL_SLOTS: u8 = 8;
/// How long a radio may take to answer a channel command, at most: meshcore-rs's own wait for a command.
const CHANNEL_REPLY: Duration = Duration::from_secs(5);
/// MeshCore's error code for something the radio doesn't have (`ERR_CODE_NOT_FOUND`).
const ERR_NOT_FOUND: u8 = 2;
/// The battery level before a link check has read one: no per cent is this.
const BATTERY_UNKNOWN: u16 = u16::MAX;
/// MeshCore's contact type for a person's radio.
const CONTACT_CHAT: u8 = 1;
/// The route length of a contact whose route the radio doesn't know (0xFF on the wire): text to
/// it floods the mesh.
const PATH_UNKNOWN: i8 = -1;

/// A MeshCore companion radio.
pub struct MeshCoreRadio {
    commands: Arc<tokio::sync::Mutex<CommandHandler>>,
    state: Arc<Shared>,
    /// The link, when this radio opened it. Its tasks read and write the serial port.
    link: Option<meshcore_rs::MeshCore>,
    /// A link the app runs itself and gave this radio to hold ([`MeshCoreRadio::over_link`]), such as Bluetooth.
    owned: Option<Box<dyn OwnedLink>>,
    /// Turns meshcore-rs's events into [`RadioEvent`]s.
    pump: JoinHandle<()>,
    /// Checks the link, when someone asked for that ([`MeshCoreRadio::watch_link`]).
    watch: Mutex<Option<JoinHandle<()>>>,
}

struct Shared {
    events: broadcast::Sender<RadioEvent>,
    connected: AtomicBool,
    /// Messages may wait on the radio: it said so, or a collection didn't finish. Collecting them takes them off the
    /// radio, so it waits for a listener.
    uncollected: AtomicBool,
    /// A collection runs ([`collect_waiting`]): there is one at a time.
    collecting: AtomicBool,
    /// The last link check went unanswered: the link may be going, and a message taken off the radio now could be lost
    /// with it. Collecting waits for an answer.
    doubtful: AtomicBool,
    /// The waits between tries of a collection that failed ([`COLLECT_RETRY`]); tests shorten them.
    collect_retry: Mutex<[Duration; 4]>,
    /// The battery level the link checks last passed on, in per cent; [`BATTERY_UNKNOWN`] before the first.
    battery_percent: AtomicU16,
    /// The contacts the radio holds, by the prefix messages name them with.
    contacts: Mutex<HashMap<String, String>>,
    /// The hops of the route to each contact the radio holds, by public key: [`RadioContact::hops`].
    routes: Mutex<HashMap<String, Option<u8>>>,
}

impl Shared {
    fn contacts(&self) -> MutexGuard<'_, HashMap<String, String>> {
        self.contacts.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn routes(&self) -> MutexGuard<'_, HashMap<String, Option<u8>>> {
        self.routes.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps `contact`, which the radio holds, by its prefix and with its route.
    fn hold(&self, contact: &Contact) {
        // The same order as `refresh_contacts`: contacts, then routes.
        let mut contacts = self.contacts();
        let public_key = contact.public_key_hex();
        self.routes().insert(public_key.clone(), hops(contact));
        contacts.insert(contact.prefix_hex(), public_key);
    }

    fn disconnected(&self) {
        if self.connected.swap(false, Ordering::SeqCst) {
            let _ = self.events.send(RadioEvent::Disconnected);
        }
    }

    /// The wait before try `after_failures + 1` of a collection: the first waits, then the last one again and again.
    fn collect_wait(&self, after_failures: usize) -> Duration {
        let waits = *self
            .collect_retry
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        waits[after_failures.clamp(1, waits.len()) - 1]
    }
}

/// The waits between tries of a collection that failed: the first three, then the last one until the radio says that
/// none wait. The radio says again that messages wait only when a new one arrives, so a collection that gave up would
/// leave the rest on the radio until then (#488).
pub const COLLECT_RETRY: [Duration; 4] = [
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(10),
];

/// Starts collecting the messages waiting on the radio ([`collect_waiting`]), unless a collection runs already, or
/// nobody listens: then they wait for the listener ([`Radio::events`]).
fn start_collecting(commands: &Arc<tokio::sync::Mutex<CommandHandler>>, state: &Arc<Shared>) {
    state.uncollected.store(true, Ordering::SeqCst);
    if state.events.receiver_count() == 0 || !state.connected.load(Ordering::SeqCst) {
        return;
    }
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    if state.collecting.swap(true, Ordering::SeqCst) {
        // The one running sees `uncollected` and asks once more.
        return;
    }
    runtime.spawn(collect_waiting(commands.clone(), state.clone()));
}

impl MeshCoreRadio {
    /// Connects to a companion radio on a USB serial port, such as `/dev/cu.usbmodem1101` on a
    /// Mac or `/dev/ttyACM0` on Linux. Desktop only: phones reach radios over Bluetooth.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub async fn connect_serial(port: &str) -> Result<Self, RadioError> {
        let link = meshcore_rs::MeshCore::serial(port, BAUD_RATE)
            .await
            .map_err(|error| RadioError::Link(error.to_string()))?;
        let commands = link.commands().clone();
        let dispatcher = link.dispatcher().clone();
        Self::start(commands, &dispatcher, Some(link), None).await
    }

    /// Connects to a companion radio over TCP, such as the Bluetooth bridge of the radio lab on
    /// `127.0.0.1`. The link is watched from the start ([`MeshCoreRadio::watch_link`]):
    /// whatever is behind the TCP connection can be lost without the connection ending.
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub async fn connect_tcp(host: &str, port: u16) -> Result<Self, RadioError> {
        let link = meshcore_rs::MeshCore::tcp(host, port)
            .await
            .map_err(|error| RadioError::Link(error.to_string()))?;
        let commands = link.commands().clone();
        let dispatcher = link.dispatcher().clone();
        let radio = Self::start(commands, &dispatcher, Some(link), None).await?;
        radio.watch_link(TCP_WATCH_EVERY);
        Ok(radio)
    }

    /// A radio over meshcore-rs's command handler and event dispatcher, for a link the app runs
    /// itself: it writes the handler's frames to the radio and passes the radio's frames to the
    /// dispatcher's reader. Tests use it with a fake radio.
    pub async fn over(
        commands: Arc<tokio::sync::Mutex<CommandHandler>>,
        dispatcher: &Arc<EventDispatcher>,
    ) -> Result<Self, RadioError> {
        Self::start(commands, dispatcher, None, None).await
    }

    /// As [`MeshCoreRadio::over`], for a link the radio holds from now on: [`Radio::disconnect`] closes it, and so does a
    /// greeting the radio doesn't answer.
    pub async fn over_link(
        commands: Arc<tokio::sync::Mutex<CommandHandler>>,
        dispatcher: &Arc<EventDispatcher>,
        link: Box<dyn OwnedLink>,
    ) -> Result<Self, RadioError> {
        Self::start(commands, dispatcher, None, Some(link)).await
    }

    /// Starts following the radio's events, then greets it the way companion apps do. Messages
    /// that waited on the radio go to the first listener of [`Radio::events`].
    async fn start(
        commands: Arc<tokio::sync::Mutex<CommandHandler>>,
        dispatcher: &Arc<EventDispatcher>,
        link: Option<meshcore_rs::MeshCore>,
        owned: Option<Box<dyn OwnedLink>>,
    ) -> Result<Self, RadioError> {
        let (events, _) = broadcast::channel(EVENT_BUFFER);
        let state = Arc::new(Shared {
            events,
            connected: AtomicBool::new(true),
            uncollected: AtomicBool::new(true),
            collecting: AtomicBool::new(false),
            doubtful: AtomicBool::new(false),
            collect_retry: Mutex::new(COLLECT_RETRY),
            battery_percent: AtomicU16::new(BATTERY_UNKNOWN),
            contacts: Mutex::new(HashMap::new()),
            routes: Mutex::new(HashMap::new()),
        });
        let pump = tokio::spawn(pump(dispatcher.receiver(), commands.clone(), state.clone()));
        let radio = Self {
            commands,
            state,
            link,
            owned,
            pump,
            watch: Mutex::new(None),
        };
        if let Err(error) = radio.greet().await {
            // Lets go of the port, so that it can be opened again.
            let _ = radio.disconnect().await;
            return Err(error);
        }
        Ok(radio)
    }

    /// Introduces the app to the radio, and reads its contacts.
    async fn greet(&self) -> Result<(), RadioError> {
        {
            let commands = self.commands.lock().await;
            // The radio expects an app to introduce itself before it pushes anything.
            match commands.send_appstart().await {
                Ok(_) => log::info!("APP_START: SELF_INFO"),
                Err(error) => {
                    log::info!("APP_START failed: {error}");
                    return Err(command_error(error));
                }
            }
            // Asking for the device information also makes the radio send messages with their
            // signal strength. Older firmware may not answer.
            match commands.send_device_query().await {
                Ok(_) => log::info!("DEVICE_QUERY: DEVICE_INFO"),
                Err(error) => log::info!("the radio didn't describe itself: {error}"),
            }
        }
        refresh_contacts(&self.commands, &self.state).await?;
        Ok(())
    }

    /// Checks the link every `every` from now on, for links that can end silently, as Bluetooth
    /// does. A check asks the radio for its battery level. When the radio leaves two
    /// checks in a row unanswered, the link counts as lost: [`RadioEvent::Disconnected`] follows,
    /// and whoever holds the radio opens it again as after any lost link. An answer of any kind
    /// counts, also a refusal.
    pub fn watch_link(&self, every: Duration) {
        let Ok(runtime) = tokio::runtime::Handle::try_current() else {
            return;
        };
        let watch = runtime.spawn(watch(every, self.commands.clone(), self.state.clone()));
        let previous = self
            .watch
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .replace(watch);
        if let Some(previous) = previous {
            previous.abort();
        }
    }

    /// Waits `waits` between the tries of a collection that failed, in place of [`COLLECT_RETRY`]: for tests.
    pub fn set_collect_retry(&self, waits: [Duration; 4]) {
        *self
            .state
            .collect_retry
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = waits;
    }

    /// Has the radio announce itself to the radios in direct range, which is how MeshCore radios
    /// that add contacts by themselves come to hold each other. It changes none of the radio's
    /// settings.
    pub async fn advertise(&self) -> Result<(), RadioError> {
        self.ensure_connected()?;
        let commands = self.commands.lock().await;
        commands.send_advert(false).await.map_err(command_error)?;
        Ok(())
    }

    fn ensure_connected(&self) -> Result<(), RadioError> {
        if self.state.connected.load(Ordering::SeqCst) {
            Ok(())
        } else {
            Err(RadioError::NotConnected)
        }
    }
}

impl Drop for MeshCoreRadio {
    fn drop(&mut self) {
        self.pump.abort();
        let watch = self.watch.get_mut().unwrap_or_else(PoisonError::into_inner);
        if let Some(watch) = watch.take() {
            watch.abort();
        }
        // A link this radio opened holds the serial port until it ends.
        if let Some(link) = self.link.take()
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            runtime.spawn(async move {
                let _ = link.disconnect().await;
            });
        }
    }
}

#[async_trait]
impl Radio for MeshCoreRadio {
    fn mesh(&self) -> Mesh {
        Mesh::MeshCore
    }

    async fn info(&self) -> Result<RadioInfo, RadioError> {
        self.ensure_connected()?;
        let commands = self.commands.lock().await;
        let me = commands.send_appstart().await.map_err(|error| {
            log::info!("APP_START failed: {error}");
            command_error(error)
        })?;
        // Older firmware may not answer; the rest is still worth having.
        let device = commands.send_device_query().await.ok();
        log::info!(
            "APP_START: SELF_INFO of {}, {:.3} MHz, {} kHz, SF {}, CR {}, {} dBm; firmware {}, {}",
            me.name,
            f64::from(me.radio_freq) / 1000.0,
            f64::from(me.radio_bw) / 1000.0,
            me.sf,
            me.cr,
            me.tx_power,
            device
                .as_ref()
                .and_then(|device| device.version.as_deref())
                .unwrap_or("not told"),
            device
                .as_ref()
                .and_then(|device| device.model.as_deref())
                .unwrap_or("no model told")
        );
        Ok(RadioInfo {
            mesh: Mesh::MeshCore,
            public_key: hex::encode(me.public_key),
            name: me.name,
            settings: RadioSettings {
                // The radio reports the frequency in kHz and the bandwidth in Hz.
                frequency_mhz: f64::from(me.radio_freq) / 1000.0,
                bandwidth_khz: f64::from(me.radio_bw) / 1000.0,
                spreading_factor: me.sf,
                coding_rate: me.cr,
                tx_power_dbm: me.tx_power,
            },
            firmware: device.as_ref().and_then(|device| device.version.clone()),
            model: device.and_then(|device| device.model),
            meshtastic: None,
        })
    }

    async fn contacts(&self) -> Result<Vec<RadioContact>, RadioError> {
        self.ensure_connected()?;
        let contacts = refresh_contacts(&self.commands, &self.state).await?;
        Ok(contacts.iter().map(contact_view).collect())
    }

    fn hops(&self, public_key: &str) -> Option<u8> {
        self.state
            .routes()
            .get(&public_key.to_ascii_lowercase())
            .copied()
            .flatten()
    }

    async fn set_contact(&self, public_key: &str, name: &str) -> Result<(), RadioError> {
        self.ensure_connected()?;
        let key = full_key(public_key)?;
        // The whole entry is written, so one the radio holds is read first, to keep the rest.
        let held = refresh_contacts(&self.commands, &self.state)
            .await?
            .into_iter()
            .find(|contact| contact.public_key == key);
        let mut contact = held.unwrap_or(Contact {
            public_key: key,
            contact_type: CONTACT_CHAT,
            flags: 0,
            path_len: PATH_UNKNOWN,
            out_path: Vec::new(),
            adv_name: String::new(),
            // A radio ignores an advert that isn't stamped later than this. The contact's clock
            // may be anywhere, so any advert of theirs counts as later.
            last_advert: 0,
            adv_lat: 0,
            adv_lon: 0,
            last_modification_timestamp: 0,
        });
        contact.adv_name = contact_name(name);
        // meshcore-rs reads a route only up to its first zero byte. Writing a cut route back
        // would send messages astray, so it is forgotten, and the next message floods.
        if !route_is_whole(&contact) {
            contact.path_len = PATH_UNKNOWN;
            contact.out_path.clear();
        }
        self.commands
            .lock()
            .await
            .add_contact(&contact)
            .await
            .map_err(command_error)?;
        self.state.hold(&contact);
        Ok(())
    }

    async fn remove_contact(&self, public_key: &str) -> Result<(), RadioError> {
        self.ensure_connected()?;
        let key = full_key(public_key)?;
        // The radio answers a contact it doesn't hold with an error that meshcore-rs reports
        // only as a timeout, so check first.
        let held = refresh_contacts(&self.commands, &self.state)
            .await?
            .iter()
            .any(|contact| contact.public_key == key);
        if !held {
            return Ok(());
        }
        self.commands
            .lock()
            .await
            .remove_contact(Destination::Bytes(key.to_vec()))
            .await
            .map_err(command_error)?;
        let public_key = hex::encode(key);
        self.state.contacts().remove(&key_prefix(&public_key));
        self.state.routes().remove(&public_key);
        Ok(())
    }

    async fn send_text(&self, to: &str, text: &str) -> Result<Sent, RadioError> {
        self.ensure_connected()?;
        // The radio answers both of these with an error that meshcore-rs reports only as a
        // timeout, so check first: the text must fit, and the radio must hold the contact.
        check_text(text)?;
        let key = full_key(to)?.to_vec();
        let known = |state: &Shared| state.contacts().values().any(|known| known == to);
        if !known(&self.state) {
            refresh_contacts(&self.commands, &self.state).await?;
            if !known(&self.state) {
                return Err(RadioError::UnknownContact(to.to_owned()));
            }
        }
        let sent = self
            .commands
            .lock()
            .await
            .send_msg(Destination::Bytes(key), text, None)
            .await
            .map_err(|error| {
                log::info!("SEND_TXT_MSG to {} failed: {error}", key_prefix(to));
                command_error(error)
            })?;
        log::info!(
            "SEND_TXT_MSG to {}: SENT ({} bytes, ack {}, confirmation within {} ms)",
            key_prefix(to),
            text.len(),
            hex::encode(sent.expected_ack),
            sent.suggested_timeout
        );
        Ok(Sent {
            ack: hex::encode(sent.expected_ack),
            timeout: Duration::from_millis(u64::from(sent.suggested_timeout)),
        })
    }

    fn events(&self) -> broadcast::Receiver<RadioEvent> {
        let events = self.state.events.subscribe();
        // Someone listens now: collect what waited for a listener.
        if self.state.uncollected.load(Ordering::SeqCst) {
            start_collecting(&self.commands, &self.state);
        }
        events
    }

    /// MeshCore's companion commands `SET_RADIO_PARAMS` (11), then `SET_RADIO_TX_POWER` (12). meshcore-rs 0.2.0 has a
    /// call for the second only (`set_tx_power`), which waits for OK alone, so a refusal would read as a timeout: both
    /// frames are written here, and an error answer counts as a refusal. The first is laid out as the radio reports its
    /// settings in `SELF_INFO`, which meshcore-rs reads: the frequency in kHz and the bandwidth in Hz, each a
    /// little-endian u32, then the spreading factor and the coding rate, a byte each. The power is one byte, in dBm.
    async fn set_settings(&self, settings: &RadioSettings) -> Result<(), RadioError> {
        self.ensure_connected()?;
        let frequency_khz = (settings.frequency_mhz * 1000.0).round() as u32;
        let bandwidth_hz = (settings.bandwidth_khz * 1000.0).round() as u32;
        let mut params = vec![CMD_SET_RADIO_PARAMS];
        params.extend_from_slice(&frequency_khz.to_le_bytes());
        params.extend_from_slice(&bandwidth_hz.to_le_bytes());
        params.extend_from_slice(&[settings.spreading_factor, settings.coding_rate]);
        let commands = self.commands.lock().await;
        for frame in [params, vec![CMD_SET_RADIO_TX_POWER, settings.tx_power_dbm]] {
            let name = if frame[0] == CMD_SET_RADIO_PARAMS {
                "SET_RADIO_PARAMS"
            } else {
                "SET_RADIO_TX_POWER"
            };
            let answer = commands
                .send_multi(&frame, &[EventType::Ok, EventType::Error], SETTINGS_REPLY)
                .await
                .map_err(|error| {
                    log::info!("{name} failed: {error}");
                    command_error(error)
                })?;
            log::info!(
                "{name}: {}",
                if answer.event_type == EventType::Error {
                    "ERROR"
                } else {
                    "OK"
                }
            );
            if answer.event_type == EventType::Error {
                return Err(RadioError::Refused(format!(
                    "command {}: {:?}",
                    frame[0], answer.payload
                )));
            }
        }
        Ok(())
    }

    /// MeshCore's `GET_CHANNEL` (31) for each slot the radio says it has (`DEVICE_INFO`'s `max_channels`), until it answers
    /// one with an error, as firmware does past its last. A slot without a name is empty. meshcore-rs's `get_channel` waits
    /// for the channel alone, so an error would read as a timeout: the frame is written here. Nothing on the radio changes:
    /// `SET_CHANNEL` (32) is never sent.
    async fn channels(&self) -> Result<Vec<RadioChannel>, RadioError> {
        self.ensure_connected()?;
        let commands = self.commands.lock().await;
        let slots = commands
            .send_device_query()
            .await
            .ok()
            .and_then(|device| device.max_channels)
            .unwrap_or(DEFAULT_CHANNEL_SLOTS);
        let mut channels = Vec::new();
        for index in 0..slots {
            let answer = commands
                .send_multi(
                    &[CMD_GET_CHANNEL, index],
                    &[EventType::ChannelInfo, EventType::Error],
                    CHANNEL_REPLY,
                )
                .await
                .map_err(|error| {
                    log::info!("GET_CHANNEL {index} failed: {error}");
                    command_error(error)
                })?;
            match answer.payload {
                EventPayload::ChannelInfo(info) if !info.name.is_empty() => {
                    channels.push(RadioChannel {
                        index,
                        name: info.name,
                    });
                }
                EventPayload::ChannelInfo(_) => {}
                // Past the radio's last slot.
                _ => break,
            }
        }
        log::info!("GET_CHANNEL: {} channels in {slots} slots", channels.len());
        Ok(channels)
    }

    /// MeshCore's `SEND_CHANNEL_TXT_MSG` (3): plain text, the channel's index, the time in seconds as a little-endian u32,
    /// the text. meshcore-rs's `send_channel_msg` waits for OK alone, so a refusal would read as a timeout: the frame is
    /// written here, and an error answer counts, `NOT_FOUND` (2) as a channel the radio doesn't have.
    async fn send_channel_text(&self, channel: u8, text: &str) -> Result<(), RadioError> {
        self.ensure_connected()?;
        check_text(text)?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| {
                u32::try_from(since.as_secs()).unwrap_or(u32::MAX)
            });
        let mut frame = vec![CMD_SEND_CHANNEL_TXT_MSG, TXT_PLAIN, channel];
        frame.extend_from_slice(&now.to_le_bytes());
        frame.extend_from_slice(text.as_bytes());
        let answer = self
            .commands
            .lock()
            .await
            .send_multi(&frame, &[EventType::Ok, EventType::Error], CHANNEL_REPLY)
            .await
            .map_err(|error| {
                log::info!("SEND_CHANNEL_TXT_MSG to channel {channel} failed: {error}");
                command_error(error)
            })?;
        if answer.event_type == EventType::Error {
            log::info!("SEND_CHANNEL_TXT_MSG to channel {channel}: ERROR");
            return Err(match answer.payload {
                EventPayload::String(code) if code.as_bytes().first() == Some(&ERR_NOT_FOUND) => {
                    RadioError::UnknownChannel(channel)
                }
                other => {
                    RadioError::Refused(format!("command {CMD_SEND_CHANNEL_TXT_MSG}: {other:?}"))
                }
            });
        }
        log::info!(
            "SEND_CHANNEL_TXT_MSG to channel {channel}: OK ({} bytes)",
            text.len()
        );
        Ok(())
    }

    async fn disconnect(&self) -> Result<(), RadioError> {
        if let Some(link) = &self.link {
            link.disconnect()
                .await
                .map_err(|error| RadioError::Link(error.to_string()))?;
        }
        if let Some(owned) = &self.owned {
            owned.close().await;
        }
        self.state.disconnected();
        Ok(())
    }
}

/// A link the app runs itself, held by the radio over it ([`MeshCoreRadio::over_link`]). Dropping it lets go of the link
/// too, without waiting.
#[async_trait]
pub trait OwnedLink: Send + Sync {
    /// Ends the link, and returns once it has ended.
    async fn close(&self);
}

/// Passes meshcore-rs's events on as [`RadioEvent`]s, and collects messages when the radio says
/// some are waiting.
async fn pump(
    mut events: broadcast::Receiver<MeshCoreEvent>,
    commands: Arc<tokio::sync::Mutex<CommandHandler>>,
    state: Arc<Shared>,
) {
    loop {
        let event = match events.recv().await {
            Ok(event) => event,
            Err(broadcast::error::RecvError::Lagged(missed)) => {
                log::warn!("missed {missed} radio events");
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => {
                state.disconnected();
                return;
            }
        };
        match (event.event_type, event.payload) {
            (EventType::ContactMsgRecv, EventPayload::ContactMessage(message))
                if message.txt_type == TXT_PLAIN =>
            {
                let from_prefix = hex::encode(message.sender_prefix);
                let from = state.contacts().get(&from_prefix).cloned();
                // What came and how, never what it says.
                log::info!(
                    "fetched a message from {from_prefix}{}: {} bytes, SNR {}, {}",
                    if from.is_some() { "" } else { " (no contact)" },
                    message.text.len(),
                    message
                        .snr
                        .map_or_else(|| "not told".to_owned(), |snr| format!("{snr} dB")),
                    received_hops(message.path_len).map_or_else(
                        || "by a known route".to_owned(),
                        |hops| format!("{hops} hops")
                    )
                );
                let _ = state.events.send(RadioEvent::TextReceived {
                    from_prefix,
                    from,
                    text: message.text,
                    sent_at: u64::from(message.sender_timestamp) * 1000,
                    snr: message.snr,
                    hops: received_hops(message.path_len),
                });
            }
            // A channel's group text (#509): the radio opened it with the channel's key.
            (EventType::ChannelMsgRecv, EventPayload::ChannelMessage(message))
                if message.txt_type == TXT_PLAIN =>
            {
                // What came and how, never what it says.
                log::info!(
                    "fetched a message on channel {}: {} bytes, SNR {}, {}",
                    message.channel_idx,
                    message.text.len(),
                    message
                        .snr
                        .map_or_else(|| "not told".to_owned(), |snr| format!("{snr} dB")),
                    received_hops(message.path_len).map_or_else(
                        || "by a known route".to_owned(),
                        |hops| format!("{hops} hops")
                    )
                );
                let _ = state.events.send(RadioEvent::ChannelTextReceived {
                    channel: message.channel_idx,
                    text: message.text,
                    sent_at: u64::from(message.sender_timestamp) * 1000,
                    snr: message.snr,
                    hops: received_hops(message.path_len),
                });
            }
            (EventType::Ack, EventPayload::Ack { tag }) => {
                log::info!("ACK: confirmation {}", hex::encode(tag));
                let _ = state.events.send(RadioEvent::Delivered {
                    ack: hex::encode(tag),
                });
            }
            // Collected beside this loop, which passes on the messages collected meanwhile.
            (EventType::MessagesWaiting, _) => {
                log::info!("MSG_WAITING: messages wait on the radio");
                start_collecting(&commands, &state);
            }
            (EventType::NewContact, EventPayload::Contact(contact)) => {
                state.hold(&contact);
                let public_key = contact.public_key_hex();
                let _ = state.events.send(RadioEvent::ContactHeard { public_key });
            }
            // The firmware sends the contact's whole key here, without the route: meshcore-rs reads the key's first six
            // bytes as the prefix, and the rest as a route. The contacts are read again for the route.
            (EventType::PathUpdate, EventPayload::PathUpdate(update)) => {
                let prefix = hex::encode(update.prefix);
                if refresh_contacts(&commands, &state).await.is_ok()
                    && let Some(public_key) = state.contacts().get(&prefix).cloned()
                {
                    let _ = state.events.send(RadioEvent::RouteChanged { public_key });
                }
            }
            // The firmware sends the whole key here, but meshcore-rs keeps only its prefix. A
            // contact the radio has just added isn't known yet: read the contacts again.
            (EventType::Advertisement, EventPayload::Advertisement(advert)) => {
                let prefix = hex::encode(advert.prefix);
                let mut known = state.contacts().get(&prefix).cloned();
                if known.is_none() && refresh_contacts(&commands, &state).await.is_ok() {
                    known = state.contacts().get(&prefix).cloned();
                }
                if let Some(public_key) = known {
                    let _ = state.events.send(RadioEvent::ContactHeard { public_key });
                }
            }
            (EventType::Disconnected, _) => state.disconnected(),
            _ => {}
        }
    }
}

/// Checks the link every `every` until it is lost or ended ([`MeshCoreRadio::watch_link`]).
async fn watch(
    every: Duration,
    commands: Arc<tokio::sync::Mutex<CommandHandler>>,
    state: Arc<Shared>,
) {
    let mut missed = 0;
    loop {
        tokio::time::sleep(every).await;
        if !state.connected.load(Ordering::SeqCst) {
            return;
        }
        // meshcore-rs's own battery query waits for the battery level only, so a radio that
        // refuses would look like one that is gone.
        let answer = commands
            .lock()
            .await
            .send_multi(
                &[CMD_GET_BATT_AND_STORAGE],
                &[EventType::Battery, EventType::Error],
                every.min(LINK_CHECK_REPLY),
            )
            .await;
        match answer {
            Ok(answer) => {
                missed = 0;
                state.doubtful.store(false, Ordering::SeqCst);
                if let EventPayload::Battery(battery) = answer.payload {
                    battery_read(&state, battery.battery_mv, battery.percentage());
                }
                // A collection that didn't finish, or that waited for this answer, goes on.
                if state.uncollected.load(Ordering::SeqCst) {
                    start_collecting(&commands, &state);
                }
            }
            Err(error) => {
                missed += 1;
                state.doubtful.store(true, Ordering::SeqCst);
                log::info!(
                    "link check (GET_BATT_AND_STORAGE) unanswered, {missed} in a row: {error}"
                );
                if missed >= MISSED_CHECKS {
                    log::warn!("link lost: the radio stopped answering its link checks");
                    state.disconnected();
                    return;
                }
            }
        }
    }
}

/// Passes on the battery level a link check read, when it is the first or moved by a whole per cent.
fn battery_read(state: &Shared, millivolts: u16, percent: u8) {
    let before = state
        .battery_percent
        .swap(u16::from(percent), Ordering::SeqCst);
    if before != u16::from(percent) {
        let _ = state.events.send(RadioEvent::Battery {
            millivolts,
            percent,
        });
    }
}

/// Reads the radio's contacts, and remembers them by the prefix messages name senders with.
async fn refresh_contacts(
    commands: &Arc<tokio::sync::Mutex<CommandHandler>>,
    state: &Shared,
) -> Result<Vec<Contact>, RadioError> {
    let contacts = commands
        .lock()
        .await
        .get_contacts(0)
        .await
        .map_err(command_error)?;
    let (mut known, mut routes) = (state.contacts(), state.routes());
    known.clear();
    routes.clear();
    for contact in &contacts {
        known.insert(contact.prefix_hex(), contact.public_key_hex());
        routes.insert(contact.public_key_hex(), hops(contact));
    }
    Ok(contacts)
}

/// Collects the messages waiting on the radio, one at a time ([`Shared::collecting`]). Each arrives as its own event,
/// which [`pump`] passes on: also an answer that comes after its wait ran out. The radio keeps only 16, so this runs as
/// soon as it says some are waiting and someone listens.
///
/// It ends when the radio says that none wait. A try that fails is tried again after [`COLLECT_RETRY`], as the radio
/// doesn't say again that messages wait until a new one arrives (#488). It stops early, leaving [`Shared::uncollected`]
/// set, when nobody listens any more ([`Radio::events`] goes on), when the link ends (the next link starts with a
/// collection), or while a link check is unanswered (the next answered one goes on).
async fn collect_waiting(commands: Arc<tokio::sync::Mutex<CommandHandler>>, state: Arc<Shared>) {
    loop {
        collect(&commands, &state).await;
        state.collecting.store(false, Ordering::SeqCst);
        // The radio said that messages wait as this collection ended.
        let again = state.uncollected.load(Ordering::SeqCst)
            && state.events.receiver_count() > 0
            && state.connected.load(Ordering::SeqCst)
            && !state.doubtful.load(Ordering::SeqCst);
        if !again || state.collecting.swap(true, Ordering::SeqCst) {
            return;
        }
    }
}

/// One collection of [`collect_waiting`].
async fn collect(commands: &Arc<tokio::sync::Mutex<CommandHandler>>, state: &Shared) {
    let mut failures = 0;
    loop {
        if failures > 0 {
            tokio::time::sleep(state.collect_wait(failures)).await;
        }
        // A collection that stops early leaves `uncollected` set, so the next listener or answered link check goes on
        // with what may still wait (it was cleared before the last try).
        if !state.connected.load(Ordering::SeqCst) || state.events.receiver_count() == 0 {
            state.uncollected.store(true, Ordering::SeqCst);
            return;
        }
        if state.doubtful.load(Ordering::SeqCst) {
            state.uncollected.store(true, Ordering::SeqCst);
            log::info!(
                "radio messages wait for the link to answer a check before they are collected"
            );
            return;
        }
        state.uncollected.store(false, Ordering::SeqCst);
        match commands.lock().await.get_msg().await {
            Ok(Some(_)) => {
                log::info!("SYNC_NEXT_MESSAGE: a message");
                failures = 0;
            }
            // Unless the radio said again that messages wait meanwhile.
            Ok(None) if !state.uncollected.load(Ordering::SeqCst) => {
                log::info!("SYNC_NEXT_MESSAGE: NO_MORE_MESSAGES");
                return;
            }
            Ok(None) => {
                log::info!("SYNC_NEXT_MESSAGE: NO_MORE_MESSAGES, and more wait");
                failures = 0;
            }
            Err(error) => {
                state.uncollected.store(true, Ordering::SeqCst);
                failures += 1;
                // The cause only: the message itself never gets here.
                log::warn!(
                    "SYNC_NEXT_MESSAGE failed: could not collect a waiting radio message (try {failures}), trying again in {:?}: {error}",
                    state.collect_wait(failures)
                );
            }
        }
    }
}

/// A contact's whole public key, from hex.
fn full_key(public_key: &str) -> Result<[u8; 32], RadioError> {
    let mut key = [0; 32];
    hex::decode_to_slice(public_key, &mut key)
        .map_err(|_| RadioError::UnknownContact(public_key.to_owned()))?;
    Ok(key)
}

/// Whether the contact's route is all there. The route's length byte holds the size of each
/// hop's hash, less one, in its top two bits, and the number of hops in the rest.
fn route_is_whole(contact: &Contact) -> bool {
    if contact.path_len == PATH_UNKNOWN {
        return true;
    }
    let length = contact.path_len as u8;
    let bytes = (usize::from(length >> 6) + 1) * usize::from(length & 0x3f);
    contact.out_path.len() >= bytes
}

/// How many hops the contact's route has: the route's length byte holds them in its low six bits, and the size of each
/// hop's hash in its top two. None for a contact without a route.
fn hops(contact: &Contact) -> Option<u8> {
    (contact.path_len != PATH_UNKNOWN).then_some(contact.path_len as u8 & 0x3f)
}

/// How many hops a received message took, from the path length the radio gives with it: 0xFF for one that came along a
/// known route (the companion firmware doesn't tell its length then), else the hops in the low six bits, as in a route's
/// length byte.
fn received_hops(path_len: u8) -> Option<u8> {
    (path_len != 0xff).then_some(path_len & 0x3f)
}

fn contact_view(contact: &Contact) -> RadioContact {
    RadioContact {
        public_key: contact.public_key_hex(),
        name: contact.adv_name.clone(),
        kind: match contact.contact_type {
            1 => ContactKind::Chat,
            2 => ContactKind::Repeater,
            3 => ContactKind::Room,
            4 => ContactKind::Sensor,
            other => ContactKind::Other(other),
        },
        last_heard: (contact.last_advert > 0).then(|| u64::from(contact.last_advert)),
        hops: hops(contact),
    }
}

fn command_error(error: meshcore_rs::Error) -> RadioError {
    match error {
        meshcore_rs::Error::Timeout(_) => RadioError::Timeout,
        meshcore_rs::Error::Device(reason) | meshcore_rs::Error::Disabled(reason) => {
            RadioError::Refused(reason)
        }
        // The link's writer is gone.
        meshcore_rs::Error::NotConnected | meshcore_rs::Error::Channel(_) => {
            RadioError::NotConnected
        }
        other => RadioError::Link(other.to_string()),
    }
}
