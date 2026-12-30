// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): fake-radio/src/lib.rs. Brian allowed taking the radio code
// from main (2026-12-03). White Noise has no radio.
//! A fake MeshCore companion radio over TCP, so that radio code can be tested without
//! hardware. meshcore-rs connects to it as to any radio: `MeshCore::tcp`.
//!
//! [`pair`] starts two radios that hear each other. What each one sends over their pretend air
//! can be delayed, lost or duplicated ([`Config`]). [`FakeRadio::replay`] instead answers with
//! the frames of a [`Fixture`]; [`FIXTURES`] holds the ones that come with the crate.
//!
//! Notes: `docs/radio.md`.

mod fixture;
mod frames;

/// The folder of the captured frames that come with this crate: `receive-and-send.frames`, built by hand, and
/// `lab-r1.frames` and `lab-r2.frames`, captured from the earlier client's lab run on two real radios.
pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/fixtures");

use std::collections::{HashMap, VecDeque};
use std::io;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rand::rngs::StdRng;
use rand::{Rng, SeedableRng};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::Instant;

pub use fixture::{Fixture, Frame, Sender};

/// The most text one message holds, in bytes.
const MAX_TEXT_BYTES: usize = 160;
/// How many messages a radio keeps for its app. When full, new ones are dropped.
const QUEUE_SIZE: usize = 16;

/// How one fake radio behaves. Set what a test needs and take the rest from `default()`.
#[derive(Debug, Clone)]
pub struct Config {
    /// The TCP port on 127.0.0.1. 0, the default, takes a free one, so tests can run in
    /// parallel.
    pub port: u16,
    pub name: String,
    /// The chance, from 0 to 1, that a packet this radio puts on the air is lost. Packets are
    /// its messages and its confirmations of the messages it received.
    pub loss: f64,
    /// The chance, from 0 to 1, that a packet this radio puts on the air arrives twice.
    pub duplication: f64,
    /// How long a packet this radio puts on the air takes to arrive.
    pub delay: Duration,
    /// How many contacts the radio can hold. It reports this halved, as firmware does, so an
    /// odd size reads one smaller.
    pub max_contacts: usize,
    /// Seeds the choice of what is lost or duplicated, so a run can be repeated.
    pub seed: u64,
    /// How long the radio takes to answer its app. meshcore-rs listens for an answer only
    /// after it has written the command, so an instant answer can be missed.
    pub reply_latency: Duration,
    /// The frequency the radio says it is on, in kHz. The rest of its preset is fixed: 62.5 kHz,
    /// SF 8, CR 8.
    pub frequency_khz: u32,
    /// The Bluetooth PIN the radio tells in its DEVICE_INFO, as firmware does; 0 for none.
    pub ble_pin: u32,
    /// How many channel slots the radio has, as it tells in its DEVICE_INFO. A radio starts with MeshCore's "Public" in
    /// slot 0 ([`PUBLIC_CHANNEL_KEY`]) and the others empty.
    pub max_channels: u8,
}

/// The key of MeshCore's "Public" channel, which every MeshCore radio starts with and anyone may read: well known.
pub const PUBLIC_CHANNEL_KEY: [u8; 16] = [
    0x8b, 0x33, 0x87, 0xe9, 0xc5, 0xcd, 0xea, 0x6a, 0xc9, 0xe5, 0xed, 0xba, 0xa1, 0x15, 0xcd, 0x72,
];

/// A channel set up in one of a radio's slots: a name and the key everyone on it shares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Channel {
    pub name: String,
    pub secret: [u8; 16],
}

impl Default for Config {
    fn default() -> Self {
        Self {
            port: 0,
            name: "Fake radio".to_owned(),
            loss: 0.0,
            duplication: 0.0,
            delay: Duration::ZERO,
            max_contacts: 350,
            seed: 0,
            reply_latency: Duration::from_millis(20),
            frequency_khz: 869_618,
            ble_pin: 0,
            max_channels: 40,
        }
    }
}

/// A contact in a radio's table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Contact {
    pub public_key: [u8; 32],
    pub name: String,
    /// MeshCore's contact type: 1 a chat node, 2 a repeater, 3 a room, 4 a sensor.
    pub kind: u8,
    /// When the contact was last heard, in seconds since 1970.
    pub last_advert: u32,
}

/// What a radio keeps of a contact besides [`Contact`]: its flags and its route, as the app
/// wrote them. The fake sends nothing along a route.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    pub flags: u8,
    /// The route's length byte: 0 for a contact in direct range, 0xFF for an unknown route.
    pub path_len: u8,
    pub path: [u8; 64],
}

impl Default for Route {
    /// A contact in direct range, as one the radio heard here.
    fn default() -> Self {
        Self {
            flags: 0,
            path_len: 0,
            path: [0; 64],
        }
    }
}

/// The most transmit power a fake radio can, in dBm, as an SX1262's 22: it refuses more.
pub const MAX_TX_POWER_DBM: u8 = 22;

/// A radio's LoRa settings and transmit power, in the units of `SELF_INFO`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settings {
    pub frequency_khz: u32,
    pub bandwidth_hz: u32,
    pub spreading_factor: u8,
    pub coding_rate: u8,
    pub tx_power_dbm: u8,
}

/// What a radio does with `SET_RADIO_PARAMS` and `SET_RADIO_TX_POWER` ([`FakeRadio::on_settings`]).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SettingsAnswer {
    /// Takes settings in range and answers OK; refuses others with an error.
    #[default]
    Take,
    /// Refuses every change with an error, as a radio does with settings it doesn't support.
    Refuse,
    /// Answers OK and keeps its own, so that reading back finds the old ones.
    Ignore,
}

/// The contact table has no room.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TableFull;

impl std::fmt::Display for TableFull {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the radio's contact table is full")
    }
}

impl std::error::Error for TableFull {}

/// A running fake radio. Dropping it closes its port and its link to the app.
pub struct FakeRadio {
    addr: SocketAddr,
    shared: Arc<Shared>,
    server: JoinHandle<()>,
}

struct Shared {
    config: Config,
    public_key: [u8; 32],
    state: Mutex<State>,
}

struct State {
    /// Frames for the app that is connected, if one is, with the number of its link.
    app: Option<(u64, mpsc::UnboundedSender<Vec<u8>>)>,
    /// Counts the links. A link with an older number has gone quiet: the radio neither reads
    /// nor writes it any more, and doesn't close it either.
    link: u64,
    contacts: Vec<(Contact, u32)>,
    /// The routes the app wrote, by contact. Other contacts have the default one.
    routes: HashMap<[u8; 32], Route>,
    /// Message frames waiting for the app to collect them.
    waiting: VecDeque<Waiting>,
    /// Confirmations still due, by their code, with when the message went.
    unconfirmed: HashMap<[u8; 4], Instant>,
    /// The radios in range.
    peers: Vec<Weak<Shared>>,
    rng: StdRng,
    replay: Option<Replay>,
    /// How many of the next messages are lost on the air.
    lose_texts: usize,
    /// How far the radio's clock is from the computer's, in seconds.
    clock_offset: i64,
    /// The time on the last advert this radio sent.
    last_advert_sent: u32,
    /// Every command the app wrote that the radio read, in order.
    commands: Vec<Vec<u8>>,
    /// Every packet this radio put on the air, in order, also those then lost.
    on_air: Vec<OnAir>,
    /// Its settings: [`Config::frequency_khz`] with the rest of MeshCore's EU/UK (Narrow) preset at the start.
    settings: Settings,
    on_settings: SettingsAnswer,
    /// The channels in its slots, by index; other slots are empty.
    channels: HashMap<u8, Channel>,
}

/// A packet a fake radio put on the air.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OnAir {
    /// A text message, sent by the app's `SEND_TXT_MSG`.
    Text,
    /// The radio's own confirmation of a text it received. The app doesn't ask for it.
    Ack,
    /// An advert, sent by the app's `SEND_SELF_ADVERT`.
    Advert,
    /// A channel message, sent by the app's `SEND_CHANNEL_TXT_MSG`. Nobody confirms it.
    Channel,
}

struct Waiting {
    from: [u8; 32],
    sent_at: u32,
    text: Vec<u8>,
    /// The index of the channel it came on, here; None for a direct message.
    channel: Option<u8>,
}

/// A fixture being replayed.
struct Replay {
    left: VecDeque<Frame>,
    mismatches: Vec<Vec<u8>>,
}

impl Replay {
    /// The radio's frames up to the app's next one.
    fn radio_frames(&mut self) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        while self
            .left
            .front()
            .is_some_and(|frame| frame.sender == Sender::Radio)
        {
            frames.extend(self.left.pop_front().map(|frame| frame.payload));
        }
        frames
    }

    /// The captured answer to a command. Commands are compared by their code only, because the
    /// rest holds things like the time.
    fn answer(&mut self, command: &[u8]) -> Vec<Vec<u8>> {
        let expected = self.left.front().map(|frame| frame.payload.first());
        if expected == Some(command.first()) {
            self.left.pop_front();
            self.radio_frames()
        } else {
            self.mismatches.push(command.to_vec());
            vec![frames::error(frames::ERR_UNSUPPORTED)]
        }
    }
}

/// What a radio puts on the air.
#[derive(Clone)]
enum Packet {
    Text {
        from: [u8; 32],
        to_prefix: [u8; 6],
        sent_at: u32,
        text: Vec<u8>,
        ack: [u8; 4],
    },
    Ack {
        to: [u8; 32],
        ack: [u8; 4],
    },
    Advert {
        from: [u8; 32],
        name: String,
        /// The sender's clock when it sent it.
        at: u32,
    },
    /// Group text on a channel: every radio with the channel's key reads it.
    Channel {
        from: [u8; 32],
        secret: [u8; 16],
        sent_at: u32,
        /// `Name: text`, as the firmware puts it together.
        text: Vec<u8>,
    },
}

impl FakeRadio {
    /// Starts a fake radio with a new random key. It is in range of no other until [`link`].
    pub async fn start(config: Config) -> io::Result<Self> {
        Self::serve(config, None).await
    }

    /// Starts a radio that answers with a fixture's frames instead of its own. It sends the
    /// radio's frames that come first when the app connects, then those that follow each of
    /// the app's. Only `port` and `reply_latency` of the config apply.
    pub async fn replay(config: Config, fixture: Fixture) -> io::Result<Self> {
        let replay = Replay {
            left: fixture.frames.into(),
            mismatches: Vec::new(),
        };
        Self::serve(config, Some(replay)).await
    }

    async fn serve(config: Config, replay: Option<Replay>) -> io::Result<Self> {
        for chance in [config.loss, config.duplication] {
            if !(0.0..=1.0).contains(&chance) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "loss and duplication are chances from 0 to 1",
                ));
            }
        }
        let listener = TcpListener::bind(("127.0.0.1", config.port)).await?;
        let addr = listener.local_addr()?;
        let state = State {
            app: None,
            link: 0,
            contacts: Vec::new(),
            routes: HashMap::new(),
            waiting: VecDeque::new(),
            unconfirmed: HashMap::new(),
            peers: Vec::new(),
            rng: StdRng::seed_from_u64(config.seed),
            replay,
            lose_texts: 0,
            clock_offset: 0,
            last_advert_sent: 0,
            commands: Vec::new(),
            on_air: Vec::new(),
            settings: Settings {
                frequency_khz: config.frequency_khz,
                bandwidth_hz: 62_500,
                spreading_factor: 8,
                coding_rate: 8,
                tx_power_dbm: MAX_TX_POWER_DBM,
            },
            on_settings: SettingsAnswer::Take,
            channels: HashMap::from([(
                0,
                Channel {
                    name: "Public".to_owned(),
                    secret: PUBLIC_CHANNEL_KEY,
                },
            )]),
        };
        let shared = Arc::new(Shared {
            config,
            public_key: rand::random(),
            state: Mutex::new(state),
        });
        let server = tokio::spawn(accept(listener, shared.clone()));
        Ok(Self {
            addr,
            shared,
            server,
        })
    }

    /// Where the radio listens.
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn public_key(&self) -> [u8; 32] {
        self.shared.public_key
    }

    /// Adds a contact, or updates the one with its key.
    pub fn add_contact(&self, contact: Contact) -> Result<(), TableFull> {
        self.shared.add_contact(contact)
    }

    /// The contacts the radio holds, in the order they came.
    pub fn contacts(&self) -> Vec<Contact> {
        let state = self.shared.state();
        state
            .contacts
            .iter()
            .map(|(contact, _)| contact.clone())
            .collect()
    }

    /// The route of the contact with `public_key`, if the radio holds it.
    pub fn route(&self, public_key: &[u8; 32]) -> Option<Route> {
        let state = self.shared.state();
        state
            .contacts
            .iter()
            .any(|(contact, _)| contact.public_key == *public_key)
            .then(|| state.routes.get(public_key).cloned().unwrap_or_default())
    }

    /// The link to the app goes quiet, the way a Bluetooth link is lost: nothing comes from the
    /// radio any more, what the app writes goes nowhere, and nobody closes anything. An app
    /// that connects again is served as usual.
    pub fn go_quiet(&self) {
        self.shared.state().link += 1;
    }

    /// Loses the next `count` messages this radio puts on the air, whatever
    /// [`Config::loss`] says: for tests that need a certain loss.
    pub fn lose_next_messages(&self, count: usize) {
        self.shared.state().lose_texts = count;
    }

    /// Sets the radio's clock, to any time: for tests of a radio whose clock is off. It runs
    /// on from there.
    pub fn set_clock(&self, seconds: u32) {
        self.shared.state().set_clock(seconds);
    }

    /// The radio's clock, in seconds since 1970. It starts at the computer's time.
    pub fn clock(&self) -> u32 {
        self.shared.state().clock()
    }

    /// Every command the app wrote that the radio read, in order: each frame's payload, its command code first.
    pub fn commands(&self) -> Vec<Vec<u8>> {
        self.shared.state().commands.clone()
    }

    /// The radio's settings now.
    pub fn settings(&self) -> Settings {
        self.shared.state().settings
    }

    /// What the radio does from now on when the app sets its settings.
    pub fn on_settings(&self, answer: SettingsAnswer) {
        self.shared.state().on_settings = answer;
    }

    /// Sets up the slot `index` with `channel`, or empties it with None: as someone does with another app.
    pub fn set_channel(&self, index: u8, channel: Option<Channel>) {
        let mut state = self.shared.state();
        match channel {
            Some(channel) => state.channels.insert(index, channel),
            None => state.channels.remove(&index),
        };
    }

    /// The channels in the radio's slots, by index.
    pub fn channels(&self) -> Vec<(u8, Channel)> {
        let mut channels: Vec<_> = self
            .shared
            .state()
            .channels
            .iter()
            .map(|(index, channel)| (*index, channel.clone()))
            .collect();
        channels.sort_by_key(|(index, _)| *index);
        channels
    }

    /// Every packet the radio put on the air, in order, also those then lost.
    pub fn on_air(&self) -> Vec<OnAir> {
        self.shared.state().on_air.clone()
    }

    /// The app's commands that didn't follow the fixture being replayed.
    pub fn replay_mismatches(&self) -> Vec<Vec<u8>> {
        let state = self.shared.state();
        state
            .replay
            .as_ref()
            .map_or_else(Vec::new, |replay| replay.mismatches.clone())
    }

    /// How many of the fixture's frames haven't passed yet.
    pub fn replay_remaining(&self) -> usize {
        let state = self.shared.state();
        state.replay.as_ref().map_or(0, |replay| replay.left.len())
    }
}

impl Drop for FakeRadio {
    fn drop(&mut self) {
        // Ends the listener and, with it, the connection it serves.
        self.server.abort();
    }
}

/// Puts two radios in range of each other, and adds each to the other's contacts. A radio
/// whose table is full still hears the other, but doesn't hold it: it can't send to it, and
/// drops its messages, which it couldn't decrypt.
pub fn link(a: &FakeRadio, b: &FakeRadio) -> Result<(), TableFull> {
    put_in_range(a, b);
    let mut result = Ok(());
    for (one, other) in [(a, b), (b, a)] {
        let added = one.add_contact(Contact {
            public_key: other.public_key(),
            name: other.shared.config.name.clone(),
            kind: 1,
            // Before any advert the other sends from now on.
            last_advert: now().saturating_sub(1),
        });
        result = result.and(added);
    }
    result
}

/// Puts two radios in range of each other without making them contacts: each adds the other
/// when it hears it announce itself (`SEND_SELF_ADVERT`), as radios that add contacts by
/// themselves do.
pub fn put_in_range(a: &FakeRadio, b: &FakeRadio) {
    for (one, other) in [(a, b), (b, a)] {
        one.shared.state().peers.push(Arc::downgrade(&other.shared));
    }
}

/// Starts two linked radios. Fails if either has no room for the other; start them and
/// [`link`] them yourself to test that.
pub async fn pair(a: Config, b: Config) -> io::Result<(FakeRadio, FakeRadio)> {
    let a = FakeRadio::start(a).await?;
    let b = FakeRadio::start(b).await?;
    link(&a, &b).map_err(io::Error::other)?;
    Ok((a, b))
}

impl State {
    fn clock(&self) -> u32 {
        u32::try_from(i64::from(now()) + self.clock_offset).unwrap_or(0)
    }

    fn set_clock(&mut self, seconds: u32) {
        self.clock_offset = i64::from(seconds) - i64::from(now());
    }
}

fn now() -> u32 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs() as u32)
}

/// Serves one app at a time, as a radio's link does: a new connection replaces the old one.
async fn accept(listener: TcpListener, shared: Arc<Shared>) {
    // Dropped with this task, which ends the connection.
    let mut connection = JoinSet::new();
    while let Ok((stream, _)) = listener.accept().await {
        connection.shutdown().await;
        connection.spawn(converse(stream, shared.clone()));
    }
}

async fn converse(stream: TcpStream, shared: Arc<Shared>) {
    let (mut from_app, mut to_app) = stream.into_split();
    let (sender, mut outgoing) = mpsc::unbounded_channel::<Vec<u8>>();
    let (link, greeting) = {
        let mut state = shared.state();
        state.link += 1;
        state.app = Some((state.link, sender));
        (state.link, state.replay.as_mut().map(Replay::radio_frames))
    };
    let write = async {
        while let Some(frame) = outgoing.recv().await {
            if frames::write(&mut to_app, &frame).await.is_err() {
                break;
            }
        }
        let _ = to_app.shutdown().await;
    };
    let read = async {
        if let Some(greeting) = greeting {
            tokio::time::sleep(shared.config.reply_latency).await;
            shared.to_app(greeting);
        }
        while let Ok(command) = frames::read(&mut from_app).await {
            tokio::time::sleep(shared.config.reply_latency).await;
            if !shared.hears(link) {
                continue;
            }
            shared.state().commands.push(command.clone());
            let (answer, packet) = shared.answer(&command);
            // The answer goes first, so a confirmation can't overtake its SENT.
            shared.to_app(answer);
            if let Some(packet) = packet {
                shared.transmit(packet);
            }
        }
    };
    tokio::select! {
        () = write => {}
        () = read => {}
    }
}

impl Shared {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn to_app(&self, frames: Vec<Vec<u8>>) {
        let state = self.state();
        if let Some((link, app)) = &state.app
            && *link == state.link
        {
            for frame in frames {
                let _ = app.send(frame);
            }
        }
    }

    /// Whether the radio reads what arrives on the link with this number: not on one that went
    /// quiet.
    fn hears(&self, link: u64) -> bool {
        link == self.state().link
    }

    fn add_contact(&self, contact: Contact) -> Result<(), TableFull> {
        let mut state = self.state();
        let modified = now();
        let held = state
            .contacts
            .iter()
            .position(|(held, _)| held.public_key == contact.public_key);
        match held {
            Some(index) => state.contacts[index] = (contact, modified),
            None if state.contacts.len() < self.config.max_contacts => {
                state.contacts.push((contact, modified));
            }
            None => return Err(TableFull),
        }
        Ok(())
    }

    /// The answer to one command, and what it puts on the air.
    fn answer(&self, command: &[u8]) -> (Vec<Vec<u8>>, Option<Packet>) {
        if let Some(replay) = &mut self.state().replay {
            return (replay.answer(command), None);
        }
        let Some((&code, body)) = command.split_first() else {
            return (vec![frames::error(frames::ERR_ILLEGAL_ARG)], None);
        };
        let answer = match code {
            frames::CMD_APP_START => {
                let settings = self.state().settings;
                frames::self_info(&self.public_key, &self.config.name, &settings)
            }
            frames::CMD_SET_RADIO_PARAMS => self.set_radio_params(body),
            frames::CMD_SET_RADIO_TX_POWER => self.set_tx_power(body),
            frames::CMD_DEVICE_QUERY => frames::device_info(
                self.config.max_contacts,
                self.config.max_channels,
                self.config.ble_pin,
            ),
            frames::CMD_GET_CHANNEL => self.channel_info(body),
            // The app must leave a radio's channels as they are (#509): tests look for this command.
            frames::CMD_SET_CHANNEL => frames::error(frames::ERR_UNSUPPORTED),
            frames::CMD_SEND_CHANNEL_TXT_MSG => {
                let (answer, packet) = self.send_channel_text(body);
                return (vec![answer], packet);
            }
            frames::CMD_GET_CONTACTS => return (self.contacts(body), None),
            frames::CMD_SEND_TXT_MSG => {
                let (answer, packet) = self.send_text(body);
                return (vec![answer], packet);
            }
            frames::CMD_GET_DEVICE_TIME => frames::current_time(self.state().clock()),
            frames::CMD_SET_DEVICE_TIME => self.set_time(body),
            frames::CMD_SEND_SELF_ADVERT => {
                let advert = self.advert();
                return (vec![frames::ok()], Some(advert));
            }
            frames::CMD_SYNC_NEXT_MESSAGE => {
                self.state()
                    .waiting
                    .pop_front()
                    .map_or_else(frames::no_more_messages, |m| match m.channel {
                        Some(channel) => frames::channel_message(channel, m.sent_at, &m.text),
                        None => frames::message(&m.from, m.sent_at, &m.text),
                    })
            }
            frames::CMD_GET_BATT_AND_STORAGE => frames::battery(),
            frames::CMD_ADD_UPDATE_CONTACT => self.add_update_contact(body),
            frames::CMD_REMOVE_CONTACT => self.remove_contact(body),
            _ => frames::error(frames::ERR_UNSUPPORTED),
        };
        (vec![answer], None)
    }

    /// ADD_UPDATE_CONTACT: key, type, flags, route length, 64 bytes of route, 32 of name, and
    /// the time of the last advert. A position may follow.
    fn add_update_contact(&self, body: &[u8]) -> Vec<u8> {
        let refuse = || frames::error(frames::ERR_ILLEGAL_ARG);
        let Some((public_key, rest)) = body.split_first_chunk::<32>() else {
            return refuse();
        };
        let Some((&[kind, flags, path_len], rest)) = rest.split_first_chunk::<3>() else {
            return refuse();
        };
        let Some((path, rest)) = rest.split_first_chunk::<64>() else {
            return refuse();
        };
        let Some((name, rest)) = rest.split_first_chunk::<32>() else {
            return refuse();
        };
        let Some(last_advert) = rest.first_chunk::<4>() else {
            return refuse();
        };
        let name = name.split(|&byte| byte == 0).next().unwrap_or_default();
        let contact = Contact {
            public_key: *public_key,
            name: String::from_utf8_lossy(name).into_owned(),
            kind,
            last_advert: u32::from_le_bytes(*last_advert),
        };
        if self.add_contact(contact).is_err() {
            return frames::error(frames::ERR_TABLE_FULL);
        }
        let route = Route {
            flags,
            path_len,
            path: *path,
        };
        self.state().routes.insert(*public_key, route);
        frames::ok()
    }

    /// REMOVE_CONTACT: the contact's key.
    fn remove_contact(&self, body: &[u8]) -> Vec<u8> {
        let Some(public_key) = body.first_chunk::<32>() else {
            return frames::error(frames::ERR_ILLEGAL_ARG);
        };
        let mut state = self.state();
        let Some(index) = state
            .contacts
            .iter()
            .position(|(held, _)| held.public_key == *public_key)
        else {
            return frames::error(frames::ERR_NOT_FOUND);
        };
        state.contacts.remove(index);
        state.routes.remove(public_key);
        frames::ok()
    }

    /// SET_RADIO_PARAMS: the frequency in kHz and the bandwidth in Hz, little-endian u32s, then SF and CR. Values out
    /// of range (137–1020 MHz, 7.8–500 kHz, SF 5–12, CR 5–8) are refused with ILLEGAL_ARG.
    fn set_radio_params(&self, body: &[u8]) -> Vec<u8> {
        let refuse = || frames::error(frames::ERR_ILLEGAL_ARG);
        let Some((frequency, rest)) = body.split_first_chunk::<4>() else {
            return refuse();
        };
        let Some((bandwidth, rest)) = rest.split_first_chunk::<4>() else {
            return refuse();
        };
        let Some(&[spreading_factor, coding_rate]) = rest.first_chunk::<2>() else {
            return refuse();
        };
        let (frequency_khz, bandwidth_hz) = (
            u32::from_le_bytes(*frequency),
            u32::from_le_bytes(*bandwidth),
        );
        let in_range = (137_000..=1_020_000).contains(&frequency_khz)
            && (7_800..=500_000).contains(&bandwidth_hz)
            && (5..=12).contains(&spreading_factor)
            && (5..=8).contains(&coding_rate);
        let mut state = self.state();
        match state.on_settings {
            SettingsAnswer::Refuse => return refuse(),
            SettingsAnswer::Ignore => return frames::ok(),
            SettingsAnswer::Take if !in_range => return refuse(),
            SettingsAnswer::Take => {}
        }
        state.settings = Settings {
            frequency_khz,
            bandwidth_hz,
            spreading_factor,
            coding_rate,
            ..state.settings
        };
        frames::ok()
    }

    /// SET_RADIO_TX_POWER: one byte, in dBm. More than [`MAX_TX_POWER_DBM`] is refused with ILLEGAL_ARG.
    fn set_tx_power(&self, body: &[u8]) -> Vec<u8> {
        let Some(&power) = body.first() else {
            return frames::error(frames::ERR_ILLEGAL_ARG);
        };
        let mut state = self.state();
        match state.on_settings {
            SettingsAnswer::Refuse => frames::error(frames::ERR_ILLEGAL_ARG),
            SettingsAnswer::Ignore => frames::ok(),
            SettingsAnswer::Take if power > MAX_TX_POWER_DBM => {
                frames::error(frames::ERR_ILLEGAL_ARG)
            }
            SettingsAnswer::Take => {
                state.settings.tx_power_dbm = power;
                frames::ok()
            }
        }
    }

    /// SET_DEVICE_TIME. As the firmware, it refuses to move the clock back.
    fn set_time(&self, body: &[u8]) -> Vec<u8> {
        let Some(seconds) = body.first_chunk::<4>() else {
            return frames::error(frames::ERR_ILLEGAL_ARG);
        };
        let seconds = u32::from_le_bytes(*seconds);
        let mut state = self.state();
        if seconds < state.clock() {
            return frames::error(frames::ERR_ILLEGAL_ARG);
        }
        state.set_clock(seconds);
        frames::ok()
    }

    /// An advert stamped with the radio's clock, and always later than its last one.
    fn advert(&self) -> Packet {
        let mut state = self.state();
        let at = state.clock().max(state.last_advert_sent.saturating_add(1));
        state.last_advert_sent = at;
        Packet::Advert {
            from: self.public_key,
            name: self.config.name.clone(),
            at,
        }
    }

    /// GET_CONTACTS, with an optional time: only contacts changed since then.
    fn contacts(&self, body: &[u8]) -> Vec<Vec<u8>> {
        let since = body
            .first_chunk::<4>()
            .map_or(0, |since| u32::from_le_bytes(*since));
        let state = self.state();
        let mut answer = vec![frames::contacts_start(state.contacts.len())];
        let changed = state.contacts.iter().filter(|(_, at)| *at > since);
        answer.extend(changed.map(|(contact, at)| {
            let route = state.routes.get(&contact.public_key).cloned();
            frames::contact(contact, &route.unwrap_or_default(), *at)
        }));
        let latest = state.contacts.iter().map(|(_, at)| *at).max();
        answer.push(frames::contacts_end(latest.unwrap_or(0)));
        answer
    }

    /// SEND_TXT_MSG: text type, attempt, time, 6 bytes of the recipient's key, text.
    fn send_text(&self, body: &[u8]) -> (Vec<u8>, Option<Packet>) {
        let refuse = |code| (frames::error(code), None);
        let Some((header, text)) = body.split_first_chunk::<12>() else {
            return refuse(frames::ERR_ILLEGAL_ARG);
        };
        let [kind, attempt, t0, t1, t2, t3, to_prefix @ ..] = *header;
        // Only plain text.
        if kind != 0 || text.len() > MAX_TEXT_BYTES {
            return refuse(frames::ERR_ILLEGAL_ARG);
        }
        let mut state = self.state();
        if !state
            .contacts
            .iter()
            .any(|(contact, _)| contact.public_key[..6] == to_prefix)
        {
            return refuse(frames::ERR_NOT_FOUND);
        }
        // As the firmware computes it: over the time, the attempt, the text and the sender.
        let digest = Sha256::new()
            .chain_update([t0, t1, t2, t3, attempt & 3])
            .chain_update(text)
            .chain_update(self.public_key)
            .finalize();
        let ack = [digest[0], digest[1], digest[2], digest[3]];
        state.unconfirmed.insert(ack, Instant::now());
        let packet = Packet::Text {
            from: self.public_key,
            to_prefix,
            sent_at: u32::from_le_bytes([t0, t1, t2, t3]),
            text: text.to_vec(),
            ack,
        };
        // Time for the message and its confirmation, and some to spare.
        let timeout = Duration::from_secs(3) + self.config.delay * 2;
        let timeout = u32::try_from(timeout.as_millis()).unwrap_or(u32::MAX);
        (frames::sent(ack, timeout), Some(packet))
    }

    /// GET_CHANNEL: the slot's index. Past the last slot NOT_FOUND, as firmware answers; an empty slot has no name or key.
    fn channel_info(&self, body: &[u8]) -> Vec<u8> {
        let Some(&index) = body.first() else {
            return frames::error(frames::ERR_ILLEGAL_ARG);
        };
        if index >= self.config.max_channels {
            return frames::error(frames::ERR_NOT_FOUND);
        }
        match self.state().channels.get(&index) {
            Some(channel) => frames::channel_info(index, &channel.name, &channel.secret),
            None => frames::channel_info(index, "", &[0; 16]),
        }
    }

    /// SEND_CHANNEL_TXT_MSG: text type, the channel's index, time, text. As the firmware, it puts the radio's name in
    /// front (`Name: text`) and cuts the whole to [`MAX_TEXT_BYTES`]; nobody confirms it.
    fn send_channel_text(&self, body: &[u8]) -> (Vec<u8>, Option<Packet>) {
        let refuse = |code| (frames::error(code), None);
        let Some((&[kind, index, t0, t1, t2, t3], text)) = body.split_first_chunk::<6>() else {
            return refuse(frames::ERR_ILLEGAL_ARG);
        };
        if kind != 0 {
            return refuse(frames::ERR_UNSUPPORTED);
        }
        let Some(channel) = self.state().channels.get(&index).cloned() else {
            return refuse(frames::ERR_NOT_FOUND);
        };
        let mut on_air = format!("{}: ", self.config.name).into_bytes();
        on_air.extend_from_slice(text);
        on_air.truncate(MAX_TEXT_BYTES);
        let packet = Packet::Channel {
            from: self.public_key,
            secret: channel.secret,
            sent_at: u32::from_le_bytes([t0, t1, t2, t3]),
            text: on_air,
        };
        (frames::ok(), Some(packet))
    }

    /// Puts a packet on the air, where it may be delayed, lost or duplicated.
    fn transmit(&self, packet: Packet) {
        let (copies, peers) = {
            let mut state = self.state();
            state.on_air.push(match packet {
                Packet::Text { .. } => OnAir::Text,
                Packet::Ack { .. } => OnAir::Ack,
                Packet::Advert { .. } => OnAir::Advert,
                Packet::Channel { .. } => OnAir::Channel,
            });
            let mut lost = state.rng.gen_bool(self.config.loss);
            if matches!(packet, Packet::Text { .. }) && state.lose_texts > 0 {
                state.lose_texts -= 1;
                lost = true;
            }
            let twice = state.rng.gen_bool(self.config.duplication);
            let copies = if lost { 0 } else { 1 + usize::from(twice) };
            (copies, state.peers.clone())
        };
        if copies == 0 {
            return;
        }
        let delay = self.config.delay;
        tokio::spawn(async move {
            tokio::time::sleep(delay).await;
            for _ in 0..copies {
                for peer in peers.iter().filter_map(Weak::upgrade) {
                    peer.receive(packet.clone());
                }
            }
        });
    }

    fn receive(&self, packet: Packet) {
        match packet {
            Packet::Text {
                from,
                to_prefix,
                sent_at,
                text,
                ack,
            } => {
                {
                    let mut state = self.state();
                    // Only the addressee, and only from a contact: others can't decrypt it.
                    let known = state.contacts.iter().any(|(c, _)| c.public_key == from);
                    if self.public_key[..6] != to_prefix
                        || !known
                        || state.waiting.len() >= QUEUE_SIZE
                    {
                        return;
                    }
                    state.waiting.push_back(Waiting {
                        from,
                        sent_at,
                        text,
                        channel: None,
                    });
                }
                self.to_app(vec![frames::message_waiting()]);
                self.transmit(Packet::Ack { to: from, ack });
            }
            Packet::Channel {
                from,
                secret,
                sent_at,
                text,
            } => {
                {
                    let mut state = self.state();
                    // Only a radio with the channel's key reads it, on its own slot for it.
                    let index = state
                        .channels
                        .iter()
                        .filter(|(_, channel)| channel.secret == secret)
                        .map(|(index, _)| *index)
                        .min();
                    let Some(index) = index else { return };
                    if state.waiting.len() >= QUEUE_SIZE {
                        return;
                    }
                    state.waiting.push_back(Waiting {
                        from,
                        sent_at,
                        text,
                        channel: Some(index),
                    });
                }
                self.to_app(vec![frames::message_waiting()]);
            }
            Packet::Advert { from, name, at } => {
                // A contact's advert counts only if stamped later than the last one taken from
                // it, and the app is told. A sender that isn't a contact is added, if there is
                // room, as radios that add contacts by themselves do.
                let (held, newer) = {
                    let mut state = self.state();
                    match state
                        .contacts
                        .iter_mut()
                        .find(|(c, _)| c.public_key == from)
                    {
                        Some((contact, modified)) if at > contact.last_advert => {
                            contact.last_advert = at;
                            *modified = now();
                            (true, true)
                        }
                        Some(_) => (true, false),
                        None => (false, false),
                    }
                };
                if newer {
                    self.to_app(vec![frames::advert(&from)]);
                } else if !held {
                    let _ = self.add_contact(Contact {
                        public_key: from,
                        name,
                        kind: 1,
                        last_advert: at,
                    });
                }
            }
            Packet::Ack { to, ack } => {
                if to != self.public_key {
                    return;
                }
                // A confirmation counts once.
                let sent = self.state().unconfirmed.remove(&ack);
                if let Some(sent) = sent {
                    let round_trip = u32::try_from(sent.elapsed().as_millis()).unwrap_or(u32::MAX);
                    self.to_app(vec![frames::send_confirmed(ack, round_trip)]);
                }
            }
        }
    }
}
