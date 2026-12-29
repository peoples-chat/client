// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/examples/verify_radio/messages.rs, on this app's radio
// path over MDK (src/radio/, wired as core/crates/domain/tests/radio_sending.rs and ../core/crates/domain/src/radio/scope.rs wire it). Brian allowed taking the
// radio code from main (2026-12-03). White Noise has no radio.
//! The over-the-air tests: two apps, each with its own MDK runtime and radio path, on the lab's first two USB radios or
//! the pair the command line chose, one of which may be the Bluetooth radio through the Mac's bridge.
//!
//! The apps start a direct chat through a relay inside this process, which also carries their radio records. The relay
//! is then cut off, so that only the radios can carry what follows. Both paths pair their radio as the app does, through
//! ports that open it with the harness's own link: the radio is checked at every open, and every frame is logged.
//!
//! Before the apps start, each radio is taken off the other's contacts, and the apps must put them back from the records.
//! The adverts that follow are only for "heard recently".
//!
//! These tests put on the air: adverts from each radio (zero hop, so no repeater passes them on) and three short
//! messages, plus any retry and the radios' own confirmations. Twice, with the relay and without it, both apps stay idle
//! and must send their radios no command that transmits (#52).

use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use cgka_traits::GroupId;
use marmot_app::{
    AppMessageQuery, DirectConversationOptions, RelayLivenessStatus,
    RuntimeRelayLivenessSubscription,
};
use peoples_chat_lib::radio::{
    Connection, KnownMessage, MdkChatState, Mesh, MeshCoreRadio, Port, Radio, RadioContact,
    RadioError, RadioEvent, RadioInfo, RadioPath, RadioPorts, RadioRecords, RadioStore, Reach,
    SendPath, Sent, TransmissionReason, follow, follow_relays, overlay::RadioOverlay,
};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::config::{Config, HubPort, Pair, RadioEntry, Via};
use crate::lab::{Lab, Timing, Usb, bridge_place};
use crate::link::{FrameLog, Link};
use crate::power::Power;
use pc_testkit::two_clients::{Client, TestRelay};

/// How long each step may take.
#[derive(Clone, Copy, Debug)]
pub struct Waits {
    /// A message to arrive and be confirmed, with its one retry: tens of seconds.
    pub delivery: Duration,
    /// An advert to be heard, before it is sent again.
    pub advert: Duration,
    /// Anything the apps do among themselves: the relay counting as gone, a radio record.
    pub app: Duration,
    /// How long the second radio's port stays closed.
    pub closed: Duration,
    /// The app to find its radio again once the port is back.
    pub reconnect: Duration,
    /// How long the paired apps stay idle, once with the relay and once without it (#52).
    pub idle: Duration,
}

impl Default for Waits {
    fn default() -> Self {
        Self {
            delivery: Duration::from_secs(60),
            advert: Duration::from_secs(15),
            app: Duration::from_secs(60),
            closed: Duration::from_secs(5),
            reconnect: Duration::from_secs(60),
            idle: Duration::from_secs(90),
        }
    }
}

/// How often the link is checked during the run, as `connect_tcp` checks a link that can end silently (Bluetooth): the
/// checks are part of what an idle app sends its radio.
const LINK_CHECK: Duration = Duration::from_secs(10);

/// The MeshCore companion commands (meshcore-rs 0.2.0, `commands/base.rs`) that stay between an app and its radio: the
/// greeting (1), the contacts (4), adding or updating one (9), the next message (10), removing one (15), the battery
/// (20) and the description (22). An idle app sends only these.
const ON_THE_LINK: [u8; 7] = [1, 4, 9, 10, 15, 20, 22];

/// How often an advert is sent before giving up: a single packet on the air can be lost.
const ADVERT_TRIES: usize = 3;

/// What the tests need from the harness.
pub struct Bench {
    pub config: Config,
    pub usb: Arc<dyn Usb>,
    pub log: Arc<FrameLog>,
    pub timing: Timing,
    pub waits: Waits,
    /// The two radios on the air.
    pub pair: Pair,
}

impl Bench {
    pub fn lab(&self) -> Lab<'_> {
        Lab {
            config: &self.config,
            usb: self.usb.clone(),
            power: &NoPower,
            log: self.log.clone(),
            timing: self.timing,
        }
    }
}

/// Ports never touch a radio's power.
pub struct NoPower;

#[async_trait]
impl Power for NoPower {
    async fn cycle(&self, _: &HubPort) -> Result<(), String> {
        Err("the message tests never cycle a radio's power".to_owned())
    }
}

/// A radio an app has open, over the harness's link.
struct LabRadio {
    radio: MeshCoreRadio,
    link: tokio::sync::Mutex<Option<Link>>,
    /// How long the radio said the last message's confirmation may take.
    estimate: Arc<Mutex<Option<Duration>>>,
}

impl LabRadio {
    /// Closes the serial port under the app, and tells it the link ended, as an unplugged radio would.
    async fn cut(&self) {
        if let Some(link) = self.link.lock().await.take() {
            let dispatcher = link.dispatcher.clone();
            link.close().await;
            dispatcher
                .emit(meshcore_rs::MeshCoreEvent::new(
                    meshcore_rs::EventType::Disconnected,
                    meshcore_rs::events::EventPayload::None,
                ))
                .await;
        }
    }

    /// Announces the radio to those in direct range.
    async fn advertise(&self) -> Result<(), String> {
        self.radio
            .advertise()
            .await
            .map_err(|error| error.to_string())
    }

    /// The radio's own clock, in seconds since the Unix epoch. Reading it changes nothing.
    async fn clock(&self) -> Option<u32> {
        let link = self.link.lock().await;
        let commands = link.as_ref()?.commands.lock().await;
        commands.get_time().await.ok()
    }
}

#[async_trait]
impl Radio for LabRadio {
    fn mesh(&self) -> Mesh {
        self.radio.mesh()
    }

    async fn info(&self) -> Result<RadioInfo, RadioError> {
        self.radio.info().await
    }

    async fn contacts(&self) -> Result<Vec<RadioContact>, RadioError> {
        self.radio.contacts().await
    }

    fn hops(&self, public_key: &str) -> Option<u8> {
        self.radio.hops(public_key)
    }

    async fn set_contact(&self, public_key: &str, name: &str) -> Result<(), RadioError> {
        self.radio.set_contact(public_key, name).await
    }

    async fn remove_contact(&self, public_key: &str) -> Result<(), RadioError> {
        self.radio.remove_contact(public_key).await
    }

    async fn send_text(&self, to: &str, text: &str) -> Result<Sent, RadioError> {
        let sent = self.radio.send_text(to, text).await?;
        *self.estimate.lock().unwrap_or_else(PoisonError::into_inner) = Some(sent.timeout);
        Ok(sent)
    }

    fn events(&self) -> broadcast::Receiver<RadioEvent> {
        self.radio.events()
    }

    async fn disconnect(&self) -> Result<(), RadioError> {
        let ended = self.radio.disconnect().await;
        if let Some(link) = self.link.lock().await.take() {
            link.close().await;
        }
        ended
    }
}

/// The one USB port an app sees: its own radio's.
struct LabPorts {
    entry: RadioEntry,
    config: Config,
    usb: Arc<dyn Usb>,
    log: Arc<FrameLog>,
    timing: Timing,
    /// The port is held back, as when the radio is unplugged.
    unplugged: AtomicBool,
    open: Mutex<Weak<LabRadio>>,
    estimate: Arc<Mutex<Option<Duration>>>,
}

impl LabPorts {
    fn new(bench: &Bench, entry: &RadioEntry) -> Arc<Self> {
        Arc::new(Self {
            entry: entry.clone(),
            config: bench.config.clone(),
            usb: bench.usb.clone(),
            log: bench.log.clone(),
            timing: bench.timing,
            unplugged: AtomicBool::new(false),
            open: Mutex::new(Weak::new()),
            estimate: Arc::new(Mutex::new(None)),
        })
    }

    fn radio(&self) -> Result<Arc<LabRadio>, String> {
        self.open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .upgrade()
            .ok_or_else(|| format!("{}: the app doesn't have it open", self.entry.label))
    }

    async fn unplug(&self) -> Result<(), String> {
        self.unplugged.store(true, Ordering::SeqCst);
        self.radio()?.cut().await;
        Ok(())
    }

    fn plug_in(&self) {
        self.unplugged.store(false, Ordering::SeqCst);
    }

    /// The port the app pairs on: the one listed.
    async fn path(&self) -> Result<String, String> {
        match &self.list().await.map_err(|error| error.to_string())?[..] {
            [port] => Ok(port.path.clone()),
            _ => Err(format!("{}: its port is gone", self.entry.label)),
        }
    }
}

#[async_trait]
impl RadioPorts for LabPorts {
    /// The radio's USB port, found by its serial number; or for the Bluetooth radio the bridge's, named
    /// `127.0.0.1:<port>`, which the app opens through the harness as it opens a USB port.
    async fn list(&self) -> Result<Vec<Port>, RadioError> {
        if self.unplugged.load(Ordering::SeqCst) {
            return Ok(Vec::new());
        }
        let serial = match self.entry.via() {
            Via::Usb(serial) => serial,
            Via::Bridge => {
                return Ok(vec![Port {
                    path: bridge_place(self.config.lab.bridge_port()),
                    description: Some("Bluetooth bridge".to_owned()),
                    serial_number: self.entry.ble_name.clone(),
                    signal_dbm: None,
                }]);
            }
            Via::Nowhere => return Ok(Vec::new()),
        };
        let ports = self.usb.list().await.map_err(RadioError::Link)?;
        Ok(ports
            .into_iter()
            .filter(|port| {
                port.serial_number
                    .as_deref()
                    .is_some_and(|found| found.eq_ignore_ascii_case(serial))
            })
            .collect())
    }

    async fn open(&self, _path: &str) -> Result<Arc<dyn Radio>, RadioError> {
        let lab = Lab {
            config: &self.config,
            usb: self.usb.clone(),
            power: &NoPower,
            log: self.log.clone(),
            timing: self.timing,
        };
        // Finds the port by serial number again, and checks firmware, preset and power.
        let station = lab
            .connect(&self.entry)
            .await
            .map_err(|trouble| RadioError::Link(trouble.message().to_owned()))?;
        station.radio.watch_link(LINK_CHECK);
        let radio = Arc::new(LabRadio {
            radio: station.radio,
            link: tokio::sync::Mutex::new(Some(station.link)),
            estimate: self.estimate.clone(),
        });
        *self.open.lock().unwrap_or_else(PoisonError::into_inner) = Arc::downgrade(&radio);
        Ok(radio)
    }
}

/// One side of the test: an app's MDK runtime and account, its radio path, and its radio.
pub struct Side {
    pub label: String,
    pub client: Client,
    pub path: Arc<RadioPath>,
    /// Its radio messages, as the timeline lays them over MDK's rows (#1030).
    pub overlay: RadioOverlay,
    ports: Arc<LabPorts>,
    followers: Vec<JoinHandle<()>>,
    /// When the path told that a relay came back, and the app's recovery ran for it (#1042).
    pub relays_back: Arc<Mutex<Vec<Instant>>>,
}

impl Drop for Side {
    fn drop(&mut self) {
        for follower in &self.followers {
            follower.abort();
        }
    }
}

impl Side {
    /// An app with a new account on `relay`, with its radio path following MDK's events and the relays' liveness as the
    /// app's does (../core/crates/domain/src/radio/scope.rs).
    async fn start(bench: &Bench, entry: &RadioEntry, relay: &TestRelay) -> Self {
        let client = Client::with_account(relay).await;
        let lease = client.lease();
        let account = client.account().to_owned();
        let store = RadioStore::open_for_account(&lease.home, &account).expect("a radio store");
        let state = MdkChatState::new(lease.runtime.clone(), &account);
        let records = Arc::new(RadioRecords::new(Arc::new(state), Arc::new(store)));
        let runtime = lease.runtime.clone();
        let known_account = account.clone();
        let known: KnownMessage = Arc::new(move |chat, id| {
            let query = AppMessageQuery {
                group_id_hex: Some(chat.to_owned()),
                kinds: Some(vec![9]),
                limit: None,
            };
            runtime
                .messages_with_query(&known_account, query)
                .is_ok_and(|messages| messages.iter().any(|m| m.message_id_hex == id))
        });
        let path = RadioPath::new(Arc::clone(&records), Arc::clone(&known));
        let overlay = RadioOverlay::over(Arc::clone(path.store()), known);
        path.set_reconnect_wait(Duration::from_secs(1));
        // A relay back after it had counted as gone: MDK is told, as on the network's return, and the account catches up,
        // as the app's connectivity recovery does when the path tells it (../core/crates/domain/src/radio/scope.rs, #1042).
        let relays_back = Arc::new(Mutex::new(Vec::new()));
        let (runtime, seen) = (lease.runtime.clone(), Arc::clone(&relays_back));
        path.on_relays_back(Arc::new(move || {
            seen.lock()
                .unwrap_or_else(PoisonError::into_inner)
                .push(Instant::now());
            let runtime = runtime.clone();
            tokio::spawn(async move {
                let woken = runtime.notify_connectivity_restored();
                let _ = tokio::join!(woken, runtime.catch_up_accounts());
            });
        }));
        let liveness = Arc::new(
            lease
                .runtime
                .subscribe_relay_liveness(&account)
                .await
                .expect("follow the relays"),
        );
        path.relays_changed(&links(&liveness.snapshot), Instant::now());
        let followers = vec![
            tokio::spawn(follow(
                Arc::downgrade(&records),
                lease.runtime.subscribe_events(),
            )),
            tokio::spawn(follow_relays(Arc::downgrade(&path), move || {
                next_links(Arc::clone(&liveness))
            })),
        ];
        drop(lease);
        Self {
            label: entry.label.clone(),
            client,
            path,
            overlay,
            ports: LabPorts::new(bench, entry),
            followers,
            relays_back,
        }
    }

    pub fn account(&self) -> &str {
        self.client.account()
    }

    fn connection(&self) -> Option<Connection> {
        self.path.status().radio.map(|radio| radio.connection)
    }

    /// The paired radio's public key.
    fn radio_key(&self) -> Option<String> {
        self.path
            .status()
            .radio
            .map(|radio| radio.radio.addr.key().to_ascii_lowercase())
    }

    fn retries(&self) -> usize {
        self.path
            .transmissions()
            .iter()
            .filter(|sent| sent.reason == TransmissionReason::Retry)
            .count()
    }
}

/// Each relay by its address, and whether it is connected, as the app's glue gives them.
fn links(rows: &[marmot_app::RelayLiveness]) -> Vec<(String, bool)> {
    rows.iter()
        .map(|row| {
            (
                row.url.clone(),
                row.status == RelayLivenessStatus::Connected,
            )
        })
        .collect()
}

async fn next_links(
    liveness: Arc<RuntimeRelayLivenessSubscription>,
) -> Option<Vec<(String, bool)>> {
    liveness
        .recv()
        .await
        .ok()
        .flatten()
        .map(|rows| links(&rows))
}

pub fn now_seconds() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

/// Waits up to `wait` until `done` gives something.
pub async fn within<T>(
    wait: Duration,
    what: &str,
    mut done: impl AsyncFnMut() -> Option<T>,
) -> Result<T, String> {
    let deadline = Instant::now() + wait;
    loop {
        if let Some(value) = done().await {
            return Ok(value);
        }
        if Instant::now() >= deadline {
            return Err(format!("{what}: not within {} s", wait.as_secs()));
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Runs the over-the-air tests on the bench's pair (the lab's first two USB radios unless the command line chose others),
/// or with `outage` the outage scenario (`outage.rs`), the relay's return told to MDK by the run or noticed by the apps.
pub async fn run(
    bench: &Bench,
    outage: Option<crate::outage::Return>,
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let [first, second] = match bench.config.pair(&bench.pair) {
        Ok(pair) => pair,
        // Without a pair asked for, a lab of one USB radio passes on its checks.
        Err(_) if bench.pair == Pair::default() => {
            let _ = writeln!(out, "Over the air: needs two USB radios, not run");
            return Ok(());
        }
        Err(error) => return Err(error),
    };
    let _ = writeln!(out, "Over the air: {} and {}", first.label, second.label);

    forget_each_other(bench, [first, second], out).await?;

    let relay = TestRelay::start().await;
    let ada = Side::start(bench, first, &relay).await;
    let bea = Side::start(bench, second, &relay).await;
    let result = match set_up(bench, &ada, &bea, out).await {
        Ok(group) => match outage {
            Some(back) => {
                crate::outage::scenario(bench, &relay, &ada, &bea, &group, back, out).await
            }
            None => scenario(bench, &relay, &ada, &bea, &group, out).await,
        },
        Err(error) => Err(error),
    };
    for side in [&ada, &bea] {
        // Lets go of the port before the lab lock is released.
        let _ = side.path.forget_radio().await;
    }
    result
}

/// What both scenarios start with: a direct chat between the two apps, each with its radio paired over USB, each holding
/// the other's radio record, and each radio holding the other's, put there by its app. The relay is up.
async fn set_up(
    bench: &Bench,
    ada: &Side,
    bea: &Side,
    out: &mut (dyn Write + Send),
) -> Result<GroupId, String> {
    let waits = bench.waits;
    let group = direct_chat(ada, bea).await?;
    let chat = hex::encode(group.as_slice());

    // Pairing over USB, as the app does it: the radio's key, name and settings, read and never changed.
    for side in [ada, bea] {
        side.path.use_ports(side.ports.clone());
        let port = side.ports.path().await?;
        side.path
            .pair_radio(&port)
            .await
            .map_err(|problem| format!("{}: could not pair: {problem}", side.label))?;
        let status = side.path.status().radio.ok_or("no radio after pairing")?;
        let lab = &bench.config.lab;
        let radio = &status.radio;
        let on_preset = (radio.freq, radio.bw, radio.sf, radio.cr)
            == (
                (lab.frequency_mhz * 1000.0).round() as u32,
                (lab.bandwidth_khz * 1000.0).round() as u32,
                lab.spreading_factor,
                lab.coding_rate,
            );
        if status.connection != Connection::Connected
            || status.port.as_deref() != Some(port.as_str())
            || !on_preset
        {
            return Err(format!("{}: paired wrongly: {status:?}", side.label));
        }
        let _ = writeln!(
            out,
            "ok {}: paired on {port}, {} kHz, {} Hz, SF {}, CR {} as the radio reports them",
            side.label, radio.freq, radio.bw, radio.sf, radio.cr
        );
    }

    // Radio records, with their radio keys: both come with the chat's state.
    for (side, other) in [(ada, bea), (bea, ada)] {
        let other_radio = other.radio_key();
        within(
            waits.app,
            &format!("{}: {}'s radio record", side.label, other.label),
            async || {
                let own = other.path.records().own_record(&chat, Mesh::MeshCore)?;
                let theirs = side.path.records().contact_record(&chat, Mesh::MeshCore)?;
                (own.published
                    && theirs == own.record
                    && Some(theirs.addr.key().to_ascii_lowercase()) == other_radio)
                    .then_some(())
            },
        )
        .await?;
        let _ = writeln!(
            out,
            "ok {}: stored {}'s radio record",
            side.label, other.label
        );
    }

    // Each radio lists the other, put there by its app.
    for (side, other) in [(ada, bea), (bea, ada)] {
        listed(waits.app, side, other).await?;
        let _ = writeln!(
            out,
            "ok {}: its app added {}'s radio to its contacts",
            side.label, other.label
        );
    }
    Ok(group)
}

/// The over-the-air tests, once [`set_up`] is done.
async fn scenario(
    bench: &Bench,
    relay: &TestRelay,
    ada: &Side,
    bea: &Side,
    group: &GroupId,
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let waits = bench.waits;
    let chat = hex::encode(group.as_slice());

    // Paired, the contact's radio known, nothing to send: the apps put nothing on the air (#52).
    idle(bench, [ada, bea], &chat, "with the relay", out).await?;

    // Only the radios from here on.
    relay.set_offline(true);

    // Reachable by radio without having heard the contact's radio.
    for (side, other) in [(ada, bea), (bea, ada)] {
        reachable_unheard(waits.app, side, other, &chat).await?;
        let _ = writeln!(
            out,
            "ok {}: contact reachable by radio, their radio not heard yet",
            side.label
        );
    }
    // Reachable by radio, and still nothing to send.
    idle(bench, [ada, bea], &chat, "without the relay", out).await?;
    // Each app records when it hears the other radio.
    heard_after_advert(bench, bea, ada, out).await?;
    heard_after_advert(bench, ada, bea, out).await?;

    // A message each way.
    exchange(waits.delivery, ada, bea, group, "Lab message 1", out).await?;
    exchange(waits.delivery, bea, ada, group, "Lab reply", out).await?;

    // The second radio goes away and comes back.
    bea.ports.unplug().await?;
    within(waits.app, "the app notices its radio is gone", async || {
        (bea.connection() != Some(Connection::Connected)).then_some(())
    })
    .await?;
    let _ = writeln!(
        out,
        "ok {}: {} closed, the app shows its radio as gone",
        bea.label,
        bea.ports.entry.link_name()
    );
    tokio::time::sleep(waits.closed).await;
    let back = Instant::now();
    bea.ports.plug_in();
    within(
        waits.reconnect,
        "the app reconnects to its radio",
        async || (bea.connection() == Some(Connection::Connected)).then_some(()),
    )
    .await?;
    let _ = writeln!(
        out,
        "ok {}: reconnected by itself {:.1} s after its {} came back",
        bea.label,
        back.elapsed().as_secs_f32(),
        bea.ports.entry.link_name()
    );
    exchange(waits.delivery, ada, bea, group, "Lab message 2", out).await?;
    Ok(())
}

/// Leaves both apps idle for `bench.waits.idle`, their paths following MDK and the relays as the app's do, while the front
/// end asks for the chat's reach and the radio's state every few seconds. Fails when either app sent its radio a command
/// that isn't one of [`ON_THE_LINK`], or logged a transmission.
async fn idle(
    bench: &Bench,
    sides: [&Side; 2],
    chat: &str,
    when: &str,
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let mark = bench.log.mark();
    let logged: Vec<usize> = sides
        .iter()
        .map(|side| side.path.transmissions().len())
        .collect();
    let until = Instant::now() + bench.waits.idle;
    while Instant::now() < until {
        for side in sides {
            side.path.chat_reach(chat).await;
            side.path.status();
        }
        tokio::time::sleep(Duration::from_secs(2).min(bench.waits.idle)).await;
    }
    let commands = bench.log.commands_since(mark);
    for (side, logged) in sides.into_iter().zip(logged) {
        let own: Vec<u8> = commands
            .iter()
            .filter(|(radio, _)| *radio == side.label)
            .map(|(_, code)| *code)
            .collect();
        let transmitting: Vec<u8> = own
            .iter()
            .copied()
            .filter(|code| !ON_THE_LINK.contains(code))
            .collect();
        let transmissions = side.path.transmissions().len() - logged;
        if !transmitting.is_empty() || transmissions > 0 {
            return Err(format!(
                "{}: idle {when}, the app sent its radio the commands {transmitting:?} and logged {transmissions} \
                 transmissions",
                side.label
            ));
        }
        let count = |code: u8| own.iter().filter(|own| **own == code).count();
        let _ = writeln!(
            out,
            "ok {}: idle {when} for {} s, {} commands to its radio ({} link checks), none that transmits",
            side.label,
            bench.waits.idle.as_secs(),
            own.len(),
            count(20)
        );
    }
    Ok(())
}

/// Ada starts a direct chat with Bea, who accepts it.
async fn direct_chat(ada: &Side, bea: &Side) -> Result<GroupId, String> {
    let group = ada
        .client
        .lease()
        .runtime
        .start_direct_conversation_with_options(
            ada.account(),
            bea.account(),
            DirectConversationOptions::default(),
        )
        .await
        .map_err(|error| format!("could not start the direct chat: {error}"))?;
    bea.client.accept_invite(&group).await;
    Ok(group)
}

/// Takes each radio off the other's contacts, so that the run shows the apps putting them back. Radios keep their
/// contacts between runs.
async fn forget_each_other(
    bench: &Bench,
    entries: [&RadioEntry; 2],
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let lab = bench.lab();
    let connect = async |entry: &RadioEntry| {
        lab.connect(entry)
            .await
            .map_err(|trouble| trouble.message().to_owned())
    };
    let stations = [connect(entries[0]).await?, connect(entries[1]).await?];
    for (station, other) in [(&stations[0], &stations[1]), (&stations[1], &stations[0])] {
        let label = &station.entry.label;
        station
            .radio
            .remove_contact(&other.info.public_key)
            .await
            .map_err(|error| format!("{label}'s contacts: {error}"))?;
        let _ = writeln!(
            out,
            "ok {label}: {} isn't in its contacts before the apps start",
            other.entry.label
        );
    }
    for station in stations {
        // Lets go of the port before the app opens it.
        station.close().await;
    }
    Ok(())
}

/// Waits until `side`'s radio holds `other`'s radio as a contact, which only its app can have done: neither radio has
/// announced itself.
async fn listed(wait: Duration, side: &Side, other: &Side) -> Result<(), String> {
    let key = other
        .radio_key()
        .ok_or_else(|| format!("{}: no radio paired", other.label))?;
    let deadline = Instant::now() + wait;
    loop {
        let held = side
            .ports
            .radio()?
            .contacts()
            .await
            .map_err(|error| format!("{}'s contacts: {error}", side.label))?;
        if held
            .iter()
            .any(|contact| contact.public_key.eq_ignore_ascii_case(&key))
        {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "{}: the app didn't add {}'s radio to its contacts within {} s",
                side.label,
                other.label,
                wait.as_secs()
            ));
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// Waits until the relay counts as gone, and checks that the contact is then reachable by radio although their radio
/// hasn't been heard.
async fn reachable_unheard(
    wait: Duration,
    side: &Side,
    other: &Side,
    chat: &str,
) -> Result<(), String> {
    let reach = within(wait, "the relay counts as gone", async || {
        let reach = side.path.chat_reach(chat).await;
        (reach.reach != Reach::Internet).then_some(reach)
    })
    .await?;
    let key = other.radio_key().unwrap_or_default();
    let heard = side.path.store().last_heard(&key);
    if reach.reach == Reach::Radio && heard.is_none() {
        Ok(())
    } else {
        Err(format!(
            "{}: before the contact's radio was heard, the chat is {:?} ({:?}), last heard {heard:?}",
            side.label, reach.reach, reach.radio_issue
        ))
    }
}

/// `from`'s radio announces itself, and `to`'s app then records when it heard it. Fails, saying what the clocks show,
/// when `to`'s radio never reports it.
async fn heard_after_advert(
    bench: &Bench,
    from: &Side,
    to: &Side,
    out: &mut (dyn Write + Send),
) -> Result<(), String> {
    let key = from.radio_key().unwrap_or_default();
    for attempt in 1..=ADVERT_TRIES {
        from.ports.radio()?.advertise().await?;
        let heard = within(bench.waits.advert, "the advert", async || {
            to.path.store().last_heard(&key)
        })
        .await;
        if heard.is_ok() {
            let _ = writeln!(
                out,
                "ok {}: heard {}'s advert (try {attempt}), recorded as last heard",
                to.label, from.label
            );
            return Ok(());
        }
    }
    let seconds = |time: Option<u64>| time.map_or("unknown".to_owned(), |time| time.to_string());
    let clock = from.ports.radio()?.clock().await;
    let contacts = to
        .ports
        .radio()?
        .contacts()
        .await
        .map_err(|error| error.to_string())?;
    let held = contacts
        .iter()
        .find(|contact| contact.public_key.eq_ignore_ascii_case(&key));
    Err(format!(
        "{}: reported none of {}'s {ADVERT_TRIES} adverts. {}'s clock: {}; the newest advert \
         time {} holds for it: {}; this computer: {} (Unix seconds). A radio ignores an advert \
         that isn't newer than the last.",
        to.label,
        from.label,
        from.label,
        seconds(clock.map(u64::from)),
        to.label,
        held.map_or("not a contact".to_owned(), |held| seconds(held.last_heard)),
        now_seconds()
    ))
}

/// `from` sends `text`, as the app does: MDK takes it, and the radio path sends it by radio. It must arrive on `to` and be
/// confirmed within `wait`, with at most one retry. Gives MDK's id for it. `text` is also the send's client token.
pub async fn exchange(
    wait: Duration,
    from: &Side,
    to: &Side,
    group: &GroupId,
    text: &str,
    out: &mut (dyn Write + Send),
) -> Result<String, String> {
    let what = format!("{text:?} from {} to {}", from.label, to.label);
    let chat = hex::encode(group.as_slice());
    let retries_before = from.retries();
    let started = Instant::now();
    let before = now_seconds();
    let accepted = from
        .client
        .lease()
        .runtime
        .submit_text(from.account(), group, text.to_owned(), text.to_owned())
        .await
        .map_err(|error| format!("{what}: MDK didn't take it: {error}"))?;
    let id = accepted.message_id_hex;
    let went = from
        .path
        .after_submit(&chat, &id, text, before..=now_seconds())
        .await;
    if went != SendPath::Radio {
        return Err(format!("{what}: it didn't go by radio, but {went:?}"));
    }
    let mut arrived = None;
    let mut confirmed = None;
    let done = within(wait, &what, async || {
        if arrived.is_none() {
            let received = to.path.store().message(&id).is_some_and(|message| {
                !message.outgoing
                    && message.sender == from.account()
                    && message.text.as_deref() == Some(text)
            });
            arrived = received.then(|| started.elapsed());
        }
        let sent = from.path.store().message(&id)?;
        if sent.timed_out {
            return Some(false);
        }
        if confirmed.is_none() && sent.confirmed {
            confirmed = Some(started.elapsed());
        }
        (arrived.is_some() && confirmed.is_some()).then_some(true)
    })
    .await;
    let retries = from.retries() - retries_before;
    let progress = match (arrived, confirmed) {
        (Some(_), _) => "it arrived, but no confirmation came",
        (None, Some(_)) => "it was confirmed, but the other app didn't keep it",
        (None, None) => "it didn't arrive",
    };
    match (done, arrived, confirmed) {
        (Ok(true), Some(arrived), Some(confirmed)) if retries <= 1 => {
            let estimate = from
                .ports
                .estimate
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .unwrap_or_default();
            let _ = writeln!(
                out,
                "ok {what}: arrived after {:.1} s, confirmed after {:.1} s, {retries} \
                 retries (the radio estimated {:.1} s)",
                arrived.as_secs_f32(),
                confirmed.as_secs_f32(),
                estimate.as_secs_f32()
            );
            Ok(id)
        }
        (Ok(true), ..) => Err(format!("{what}: {retries} retries, more than one")),
        (Ok(false), ..) => Err(format!(
            "{what}: timed out after {retries} retries: {progress}"
        )),
        (Err(error), ..) => Err(format!("{error}: {progress}")),
    }
}
