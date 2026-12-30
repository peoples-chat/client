// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#52): what the radio path puts on the air, and when. White Noise has no radio.
//! Mesh etiquette (docs/radio.md, "What the app sends, and when"): the app puts nothing on the air by itself. Two
//! accounts' radio paths, over a chat state in memory, pair fake MeshCore companion radios through ports as the app
//! does; every command the app writes to a radio, and every packet a radio puts on the air, is logged by the fake. An
//! idle app, paired, with its contact's radio known, with the internet and without it, writes only commands that stay
//! on the link; each thing that does transmit is tested for exactly what it sends.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use marmot_account::AccountSummary;
use peoples_chat_fake_radio::{Config, FakeRadio, OnAir, put_in_range};
use tokio::time::Instant;
use zeroize::Zeroizing;

use super::fake_state::{FakeState, SharedWorld, World, direct};
use super::{
    Connection, DOWN_AFTER, Mesh, MeshCoreRadio, Port, RADIO_RETRIES, Radio, RadioError, RadioPath,
    RadioPorts, RadioRecords, RadioStore, Reach, SendPath, TransmissionReason, format,
};

const ADA: &str = "aaaa000000000000000000000000000000000000000000000000000000000000";
const BEA: &str = "bbbb000000000000000000000000000000000000000000000000000000000000";
const CHAT: &str = "c1c1";
/// How often the link is checked here, in place of `connect_tcp`'s 10 seconds: many checks in a short test.
const LINK_CHECK: Duration = Duration::from_millis(100);
const DEADLINE: Duration = Duration::from_secs(15);

/// MeshCore companion commands (meshcore-rs 0.2.0, `commands/base.rs`, from the firmware) that stay between the app and
/// its radio: the radio answers, and puts nothing on the air for them.
const APP_START: u8 = 1;
const GET_CONTACTS: u8 = 4;
const ADD_UPDATE_CONTACT: u8 = 9;
const SYNC_NEXT_MESSAGE: u8 = 10;
const REMOVE_CONTACT: u8 = 15;
const GET_BATT_AND_STORAGE: u8 = 20;
const DEVICE_QUERY: u8 = 22;
const ON_THE_LINK: [u8; 7] = [
    APP_START,
    GET_CONTACTS,
    ADD_UPDATE_CONTACT,
    SYNC_NEXT_MESSAGE,
    REMOVE_CONTACT,
    GET_BATT_AND_STORAGE,
    DEVICE_QUERY,
];
/// The commands the app has that do put something on the air.
const SEND_TXT_MSG: u8 = 2;
const SEND_SELF_ADVERT: u8 = 7;

/// Fake radios on ports, opened as `SerialPorts` opens a USB radio, and checked every [`LINK_CHECK`].
#[derive(Default)]
struct FakePorts(Mutex<BTreeMap<String, std::net::SocketAddr>>);

impl FakePorts {
    fn plug(&self, path: &str, fake: &FakeRadio) {
        self.0.lock().unwrap().insert(path.to_owned(), fake.addr());
    }
}

#[async_trait]
impl RadioPorts for FakePorts {
    async fn list(&self) -> Result<Vec<Port>, RadioError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .keys()
            .map(|path| Port {
                path: path.clone(),
                description: Some("Fake radio".to_owned()),
                serial_number: Some(path.clone()),
                signal_dbm: None,
            })
            .collect())
    }

    async fn open(&self, path: &str) -> Result<Arc<dyn Radio>, RadioError> {
        let addr = self.0.lock().unwrap().get(path).copied();
        let addr = addr.ok_or(RadioError::Timeout)?;
        let radio = MeshCoreRadio::connect_tcp("127.0.0.1", addr.port()).await?;
        radio.watch_link(LINK_CHECK);
        Ok(Arc::new(radio))
    }
}

/// An account with its radio path, and the fake radio it paired.
struct Side {
    _folder: tempfile::TempDir,
    account: &'static str,
    path: Arc<RadioPath>,
    fake: FakeRadio,
}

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
        Self {
            _folder: folder,
            account,
            path,
            fake,
        }
    }

    /// Pairs its fake radio as the user does, on the port `port`.
    async fn pair(&self, port: &str) {
        let ports = Arc::new(FakePorts::default());
        ports.plug(port, &self.fake);
        self.path.use_ports(ports);
        self.path.pair_radio(port).await.unwrap();
    }

    fn relays_up(&self) {
        self.path
            .relays_changed(&[("wss://relay.example".to_owned(), true)], Instant::now());
    }

    /// No relay has answered for longer than [`DOWN_AFTER`]: the internet is down.
    fn relays_gone(&self) {
        let then = Instant::now()
            .checked_sub(DOWN_AFTER + Duration::from_secs(1))
            .unwrap();
        let relay = "wss://relay.example".to_owned();
        self.path.relays_changed(&[(relay.clone(), true)], then);
        self.path.relays_changed(&[(relay, false)], then);
    }

    /// What MDK does with a text, then the path's turn, as `submitText` does.
    async fn send(&self, text: &str) -> (String, SendPath) {
        let at = u32::try_from(now_ms() / 1000).unwrap();
        let id = format::message_id(self.account, at, text);
        let went = self
            .path
            .after_submit(CHAT, &id, text, u64::from(at)..=u64::from(at))
            .await;
        (id, went)
    }

    /// The command codes the app wrote to its radio, in order.
    fn codes(&self) -> Vec<u8> {
        self.fake
            .commands()
            .iter()
            .map(|command| command[0])
            .collect()
    }

    /// The text messages the app had its radio send: each command's body after its 12-byte header (text type, attempt,
    /// time, the first six bytes of the recipient's key), and those six bytes.
    fn texts_sent(&self) -> Vec<(Vec<u8>, String)> {
        self.fake
            .commands()
            .iter()
            .filter(|command| command[0] == SEND_TXT_MSG)
            .map(|command| {
                (
                    command[7..13].to_vec(),
                    String::from_utf8(command[13..].to_vec()).unwrap(),
                )
            })
            .collect()
    }
}

/// Ada and Bea in a direct chat, each with a fake radio paired over a port and the other's radio in its radio's
/// contacts, put there by the app (the radios are in range but never heard each other).
async fn bench() -> (Side, Side) {
    let mut world = World::default();
    world.chats.insert(CHAT.to_owned(), direct(ADA, BEA));
    let world: SharedWorld = Arc::new(Mutex::new(world));
    let ada = Side::new(ADA, &world, "Ada's radio").await;
    let bea = Side::new(BEA, &world, "Bea's radio").await;
    put_in_range(&ada.fake, &bea.fake);
    ada.pair("/dev/fake-ada").await;
    bea.pair("/dev/fake-bea").await;
    // Each reads what the other wrote, and writes the other's radio into its radio's contacts.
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
            "the app put the contact's radio into its radio's contacts"
        );
    }
    (ada, bea)
}

/// Runs what an idle app runs, for `idle`: the link checks (on their own), and, many times over, the records' refresh
/// (every 60 seconds in the app, and on MDK's epochs) and the reach's (every 5 seconds, and on the relays' reports), and
/// the front end asking for the chat's reach and the radio's state.
async fn idle(sides: [&Side; 2], idle: Duration) {
    let until = Instant::now() + idle;
    while Instant::now() < until {
        for side in sides {
            side.path.records().refresh().await;
            side.path.reach_changed();
            side.path.chat_reach(CHAT).await;
            side.path.status();
            side.path.next_change(Instant::now());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

/// Every command `side`'s app wrote stays on the link, and its radio put nothing on the air.
fn nothing_on_the_air(side: &Side, stage: &str) {
    let codes = side.codes();
    let sent: BTreeSet<u8> = codes
        .iter()
        .copied()
        .filter(|code| !ON_THE_LINK.contains(code))
        .collect();
    assert!(sent.is_empty(), "{stage}: the app wrote {sent:?}");
    assert_eq!(side.fake.on_air(), Vec::new(), "{stage}: on the air");
    assert!(side.path.transmissions().is_empty(), "{stage}: logged");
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
async fn pairing_and_the_contacts_sync_stay_on_the_link() {
    let (ada, bea) = bench().await;
    for side in [&ada, &bea] {
        nothing_on_the_air(side, "pairing and contacts");
        let codes = side.codes();
        // Pairing greets the radio and reads it; the contacts sync reads the contacts and writes one.
        for code in [APP_START, DEVICE_QUERY, GET_CONTACTS, ADD_UPDATE_CONTACT] {
            assert!(codes.contains(&code), "{code} in {codes:?}");
        }
        assert_eq!(
            codes
                .iter()
                .filter(|code| **code == ADD_UPDATE_CONTACT)
                .count(),
            1,
            "one contact written: {codes:?}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_idle_paired_app_puts_nothing_on_the_air_with_or_without_the_internet() {
    let (ada, bea) = bench().await;

    // The internet is up.
    ada.relays_up();
    bea.relays_up();
    idle([&ada, &bea], Duration::from_secs(3)).await;
    assert_eq!(ada.path.chat_reach(CHAT).await.reach, Reach::Internet);

    // The internet is down: the chat can be reached by radio, and there is nothing to send.
    ada.relays_gone();
    bea.relays_gone();
    idle([&ada, &bea], Duration::from_secs(3)).await;
    assert_eq!(ada.path.chat_reach(CHAT).await.reach, Reach::Radio);
    assert_eq!(bea.path.chat_reach(CHAT).await.reach, Reach::Radio);

    for side in [&ada, &bea] {
        nothing_on_the_air(side, "idle");
        // The link was checked all along, with the battery level only.
        let checks = side
            .codes()
            .iter()
            .filter(|code| **code == GET_BATT_AND_STORAGE)
            .count();
        assert!(checks >= 20, "link checks: {checks}");
        assert_eq!(
            side.path.radio().map(|(_, connected)| connected),
            Some(true)
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lost_link_is_opened_again_without_anything_on_the_air() {
    let (ada, bea) = bench().await;
    ada.relays_gone();
    let greetings = |side: &Side| {
        side.codes()
            .iter()
            .filter(|code| **code == APP_START)
            .count()
    };
    let before = greetings(&ada);

    // The link goes quiet, as a lost Bluetooth link does: the link checks notice, and the path opens the radio again.
    ada.fake.go_quiet();
    until("the link is lost", || {
        ada.path.status().radio.map(|radio| radio.connection) != Some(Connection::Connected)
    })
    .await;
    until("the radio is back", || {
        ada.path.status().radio.map(|radio| radio.connection) == Some(Connection::Connected)
    })
    .await;
    idle([&ada, &bea], Duration::from_secs(1)).await;

    assert!(greetings(&ada) > before, "the radio was greeted again");
    nothing_on_the_air(&ada, "reconnect");
    nothing_on_the_air(&bea, "reconnect");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_text_sent_with_the_internet_puts_nothing_on_the_air() {
    let (ada, bea) = bench().await;
    ada.relays_up();
    let (_, went) = ada.send("By relay").await;
    assert_eq!(went, SendPath::Internet);
    idle([&ada, &bea], Duration::from_secs(1)).await;
    nothing_on_the_air(&ada, "sent by relay");
    nothing_on_the_air(&bea, "sent by relay");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_text_sent_without_the_internet_goes_on_the_air_once() {
    let (ada, bea) = bench().await;
    ada.relays_gone();
    bea.relays_gone();

    let (id, went) = ada.send("On the air").await;
    assert_eq!(went, SendPath::Radio);
    until("confirmed", || {
        ada.path
            .store()
            .message(&id)
            .is_some_and(|message| message.confirmed)
    })
    .await;
    until("received", || bea.path.store().message(&id).is_some()).await;
    idle([&ada, &bea], Duration::from_secs(2)).await;

    // Exactly one text message, to Bea's radio, holding the packet: the only command of Ada's app that transmits.
    let texts = ada.texts_sent();
    assert_eq!(texts.len(), 1, "{texts:?}");
    let (to, packet) = &texts[0];
    assert_eq!(to.as_slice(), &bea.fake.public_key()[..6]);
    assert!(
        format::from_text_message(packet).is_ok(),
        "a packet: {packet}"
    );
    let transmitting: Vec<u8> = ada
        .codes()
        .into_iter()
        .filter(|code| !ON_THE_LINK.contains(code))
        .collect();
    assert_eq!(transmitting, vec![SEND_TXT_MSG]);
    assert_eq!(ada.fake.on_air(), vec![OnAir::Text]);
    let reasons: Vec<TransmissionReason> = ada
        .path
        .transmissions()
        .iter()
        .map(|transmission| transmission.reason)
        .collect();
    assert_eq!(reasons, vec![TransmissionReason::Message]);

    // Bea's app only collected it. Her radio confirmed it by itself, as the firmware does for every text it receives.
    assert!(bea.codes().contains(&SYNC_NEXT_MESSAGE));
    assert!(bea.codes().iter().all(|code| ON_THE_LINK.contains(code)));
    assert_eq!(bea.fake.on_air(), vec![OnAir::Ack]);
    assert!(bea.path.transmissions().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unconfirmed_text_goes_once_more_and_then_nothing() {
    let (ada, bea) = bench().await;
    ada.relays_gone();
    ada.path.set_confirm_wait(Duration::from_millis(300));
    // Neither try reaches Bea's radio, so neither is confirmed.
    ada.fake.lose_next_messages(2);

    let (id, went) = ada.send("Lost twice").await;
    assert_eq!(went, SendPath::Radio);
    until("timed out", || {
        ada.path
            .store()
            .message(&id)
            .is_some_and(|message| message.timed_out)
    })
    .await;
    // Long after: nothing more.
    idle([&ada, &bea], Duration::from_secs(2)).await;

    let texts = ada.texts_sent();
    assert_eq!(texts.len(), 1 + RADIO_RETRIES as usize, "{texts:?}");
    assert_eq!(
        texts[0], texts[1],
        "the retry is the same message to the same radio"
    );
    assert_eq!(ada.fake.on_air(), vec![OnAir::Text, OnAir::Text]);
    let reasons: Vec<TransmissionReason> = ada
        .path
        .transmissions()
        .iter()
        .map(|transmission| transmission.reason)
        .collect();
    assert_eq!(
        reasons,
        vec![TransmissionReason::Message, TransmissionReason::Retry]
    );
    nothing_on_the_air(&bea, "nothing arrived");
}

/// `advertise` has no caller in the app: only the lab run (`examples/verify_radio`) calls it, and the tests above show
/// that the path never writes its command. Called, it sends one advert and nothing else.
#[tokio::test(flavor = "multi_thread")]
async fn advertise_sends_one_advert_and_nothing_else() {
    let fake = FakeRadio::start(Config::default()).await.unwrap();
    let radio = MeshCoreRadio::connect_tcp("127.0.0.1", fake.addr().port())
        .await
        .unwrap();
    assert_eq!(radio.mesh(), Mesh::MeshCore);
    let greeting = fake.commands().len();
    radio.advertise().await.unwrap();
    let codes: Vec<u8> = fake.commands()[greeting..]
        .iter()
        .map(|command| command[0])
        .collect();
    assert_eq!(codes, vec![SEND_SELF_ADVERT]);
    assert_eq!(fake.on_air(), vec![OnAir::Advert]);
}
