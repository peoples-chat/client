// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#488). White Noise has no radio.
//! Collecting the messages that wait on a MeshCore radio over Bluetooth, when the link misbehaves as a phone's does: a
//! command that gets no answer, an answer that comes late, a link split into notifications of an MTU of 23, a link that
//! closes just after an answer, and a radio let go of after its link was opened again.
//!
//! A fake phone Bluetooth stack ([`LabCentral`]) stands between the app's link ([`BluetoothPorts`]) and a fake companion
//! radio (`fake-radio`) over TCP, as in `ble_tests`, and notes what goes each way, in order. A second fake radio, in range,
//! sends the texts that wait.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use meshcore_rs::MeshCore;
use meshcore_rs::commands::Destination;
use peoples_chat_fake_radio::{Config, FakeRadio, link};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::net::tcp::OwnedWriteHalf;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use super::ble::{BleCentral, BluetoothPorts, LONGEST_FRAME, LinkEvent, Nearby, WANTED_MTU};
use super::{Radio, RadioError, RadioEvent, RadioPorts};

const ADDRESS: &str = "C8:2B:96:0A:11:4F";
const PATH: &str = "ble:C8:2B:96:0A:11:4F";
/// Android's default MTU, as the lab Pixel's link reported it: 20 bytes a notification.
const SMALL_MTU: u16 = 23;
/// How long the radio may take to answer a command here, in place of meshcore-rs's five seconds.
const REPLY: Duration = Duration::from_millis(400);
/// A link check so rare that it plays no part, for the tests where only the collection's own tries may collect.
const NO_CHECKS: Duration = Duration::from_secs(600);
const CONNECT: Duration = Duration::from_secs(3);
const DEADLINE: Duration = Duration::from_secs(15);

/// MeshCore companion codes (meshcore-rs 0.2.0, `commands/base.rs` and `reader.rs`).
const SYNC_NEXT_MESSAGE: u8 = 10;
const GET_BATT_AND_STORAGE: u8 = 20;
const MESSAGES_WAITING: u8 = 0x83;
const NO_MORE_MESSAGES: u8 = 10;

/// What went over the link, in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Seen {
    /// The app wrote a command, and the radio got it.
    Wrote(u8),
    /// The app wrote a command, and it went nowhere.
    Swallowed(u8),
    /// The radio sent a frame, with this code.
    Notified(u8),
}

/// Knobs shared by the central and the task that notifies the radio's frames.
#[derive(Default)]
struct Knobs {
    /// How many of the next commands of each code go nowhere, as a write lost on the way.
    swallow: Mutex<BTreeMap<u8, usize>>,
    /// How long the answer to the next SYNC_NEXT_MESSAGE is held back, once.
    hold_next_sync_reply: Mutex<Option<Duration>>,
    /// The answer to the next SYNC_NEXT_MESSAGE comes, and then the link ends.
    close_after_next_sync_reply: AtomicBool,
    /// The SYNC_NEXT_MESSAGE commands the radio got that wait for their answer's special treatment.
    sync_pending: AtomicUsize,
    seen: Mutex<Vec<(Instant, Seen)>>,
}

impl Knobs {
    fn note(&self, seen: Seen) {
        self.seen.lock().unwrap().push((Instant::now(), seen));
    }

    fn swallow(&self, code: u8, count: usize) {
        self.swallow.lock().unwrap().insert(code, count);
    }

    /// Whether the command with `code` goes nowhere.
    fn swallows(&self, code: u8) -> bool {
        let mut swallow = self.swallow.lock().unwrap();
        match swallow.get_mut(&code) {
            Some(left) if *left > 0 => {
                *left -= 1;
                true
            }
            _ => false,
        }
    }
}

/// An open link: the TCP stream to the fake radio, and the task that turns its frames into notifications.
struct OpenLink {
    write: tokio::sync::Mutex<OwnedWriteHalf>,
    events: mpsc::UnboundedSender<LinkEvent>,
    reader: JoinHandle<()>,
    /// Pieces of a written frame, joined as the radio joins them.
    written: Mutex<Vec<u8>>,
}

/// A phone's Bluetooth with one radio: it connects with `mtu`, splits the radio's frames into notifications of the MTU's
/// size, and ends links by address, as Android's and iOS's do.
struct LabCentral {
    radio: std::net::SocketAddr,
    mtu: u16,
    links: Arc<Mutex<BTreeMap<String, Arc<OpenLink>>>>,
    knobs: Arc<Knobs>,
    connects: AtomicUsize,
    disconnects: AtomicUsize,
}

impl LabCentral {
    fn new(radio: &FakeRadio, mtu: u16) -> Arc<Self> {
        Arc::new(Self {
            radio: radio.addr(),
            mtu,
            links: Arc::default(),
            knobs: Arc::default(),
            connects: AtomicUsize::new(0),
            disconnects: AtomicUsize::new(0),
        })
    }

    fn payload(&self) -> usize {
        usize::from(self.mtu - 3)
    }

    fn seen(&self) -> Vec<Seen> {
        self.knobs
            .seen
            .lock()
            .unwrap()
            .iter()
            .map(|(_, seen)| *seen)
            .collect()
    }

    fn seen_at(&self) -> Vec<(Instant, Seen)> {
        self.knobs.seen.lock().unwrap().clone()
    }

    fn connected(&self) -> bool {
        self.links.lock().unwrap().contains_key(ADDRESS)
    }

    /// The link ends, as when the radio restarts: the phone says so.
    fn drop_link(&self) {
        let link = self.links.lock().unwrap().remove(ADDRESS);
        if let Some(link) = link {
            link.reader.abort();
            let _ = link.events.send(LinkEvent::Closed);
        }
    }
}

#[async_trait]
impl BleCentral for LabCentral {
    async fn scan(&self, _duration: Duration) -> Result<Vec<Nearby>, RadioError> {
        Ok(vec![Nearby {
            address: ADDRESS.to_owned(),
            name: Some("MeshCore-Bea".to_owned()),
            signal_dbm: Some(-60),
        }])
    }

    async fn bonded(&self) -> Result<Vec<Nearby>, RadioError> {
        self.scan(Duration::ZERO).await
    }

    async fn connect(
        &self,
        address: &str,
        events: mpsc::UnboundedSender<LinkEvent>,
    ) -> Result<u16, RadioError> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        // A link that is still open to this radio goes first, as the plugins do.
        if let Some(old) = self.links.lock().unwrap().remove(address) {
            old.reader.abort();
        }
        let stream = TcpStream::connect(self.radio)
            .await
            .map_err(|error| RadioError::Link(error.to_string()))?;
        let (mut read, write) = stream.into_split();
        let notify = events.clone();
        let knobs = Arc::clone(&self.knobs);
        let links = Arc::clone(&self.links);
        let payload = self.payload();
        let address_now = address.to_owned();
        let reader = tokio::spawn(async move {
            while let Ok(frame) = read_from_radio(&mut read).await {
                let code = frame.first().copied().unwrap_or_default();
                let answers_sync = code != MESSAGES_WAITING
                    && knobs
                        .sync_pending
                        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1))
                        .is_ok();
                if answers_sync {
                    let hold = knobs.hold_next_sync_reply.lock().unwrap().take();
                    if let Some(hold) = hold {
                        tokio::time::sleep(hold).await;
                    }
                }
                let closing = answers_sync
                    && knobs
                        .close_after_next_sync_reply
                        .swap(false, Ordering::SeqCst);
                if closing {
                    // Gone before the answer is passed on: nothing written after it reaches the radio.
                    links.lock().unwrap().remove(&address_now);
                }
                knobs.note(Seen::Notified(code));
                for piece in frame.chunks(payload) {
                    let _ = notify.send(LinkEvent::Notified(piece.to_vec()));
                }
                if closing {
                    break;
                }
            }
            let _ = notify.send(LinkEvent::Closed);
        });
        self.links.lock().unwrap().insert(
            address.to_owned(),
            Arc::new(OpenLink {
                write: tokio::sync::Mutex::new(write),
                events,
                reader,
                written: Mutex::default(),
            }),
        );
        Ok(self.mtu)
    }

    async fn write(&self, address: &str, value: Vec<u8>) -> Result<(), RadioError> {
        let link = self.links.lock().unwrap().get(address).cloned();
        let link = link.ok_or(RadioError::NotConnected)?;
        let frame = {
            let mut written = link.written.lock().unwrap();
            written.extend_from_slice(&value);
            if value.len() == self.payload() && written.len() < LONGEST_FRAME {
                return Ok(());
            }
            std::mem::take(&mut *written)
        };
        let code = frame.first().copied().unwrap_or_default();
        if self.knobs.swallows(code) {
            self.knobs.note(Seen::Swallowed(code));
            return Ok(());
        }
        self.knobs.note(Seen::Wrote(code));
        let watched = self.knobs.hold_next_sync_reply.lock().unwrap().is_some()
            || self
                .knobs
                .close_after_next_sync_reply
                .load(Ordering::SeqCst);
        if code == SYNC_NEXT_MESSAGE && watched {
            self.knobs.sync_pending.fetch_add(1, Ordering::SeqCst);
        }
        let mut framed = vec![b'<'];
        framed.extend_from_slice(&u16::try_from(frame.len()).unwrap().to_le_bytes());
        framed.extend_from_slice(&frame);
        link.write
            .lock()
            .await
            .write_all(&framed)
            .await
            .map_err(|error| RadioError::Link(error.to_string()))
    }

    async fn disconnect(&self, address: &str) {
        self.disconnects.fetch_add(1, Ordering::SeqCst);
        if let Some(link) = self.links.lock().unwrap().remove(address) {
            link.reader.abort();
        }
    }

    async fn keep_links(&self, _keep: bool) {}
}

/// Reads one frame the radio sent over TCP: `>`, the length as a little-endian u16, the payload.
async fn read_from_radio(stream: &mut (impl AsyncReadExt + Unpin)) -> std::io::Result<Vec<u8>> {
    while stream.read_u8().await? != b'>' {}
    let len = usize::from(stream.read_u16_le().await?);
    let mut frame = vec![0; len];
    stream.read_exact(&mut frame).await?;
    Ok(frame)
}

/// Bea's radio behind a [`LabCentral`], and Ada's radio in range, with an app on it that sends Bea texts.
struct Bench {
    ada: FakeRadio,
    bea: FakeRadio,
    ada_app: MeshCore,
    central: Arc<LabCentral>,
}

impl Bench {
    async fn new(mtu: u16) -> Self {
        let ada = FakeRadio::start(named("MeshCore-Ada")).await.unwrap();
        let bea = FakeRadio::start(named("MeshCore-Bea")).await.unwrap();
        link(&ada, &bea).unwrap();
        let addr = ada.addr();
        let ada_app = MeshCore::tcp(&addr.ip().to_string(), addr.port())
            .await
            .unwrap();
        ada_app
            .commands()
            .lock()
            .await
            .send_appstart()
            .await
            .unwrap();
        let central = LabCentral::new(&bea, mtu);
        Self {
            ada,
            bea,
            ada_app,
            central,
        }
    }

    /// Opens Bea's radio as the app does, checking its link every `watch`.
    async fn open(&self, watch: Duration) -> Arc<dyn Radio> {
        let ports = BluetoothPorts::new(self.central.clone() as Arc<dyn BleCentral>)
            .with_timing(REPLY, watch, CONNECT);
        ports.open(PATH).await.unwrap()
    }

    /// Waits until the collection that listening started has asked the radio and heard that nothing waits.
    async fn first_collection_done(&self) {
        until("the first collection ended", || {
            let seen = self.central.seen();
            let asked = seen
                .iter()
                .position(|seen| *seen == Seen::Wrote(SYNC_NEXT_MESSAGE));
            asked.is_some_and(|asked| seen[asked..].contains(&Seen::Notified(NO_MORE_MESSAGES)))
        })
        .await;
    }

    /// Ada sends Bea each of `texts`, one after the other.
    async fn send(&self, texts: &[String]) {
        let to = Destination::Bytes(self.bea.public_key().to_vec());
        for text in texts {
            let commands = self.ada_app.commands().lock().await;
            commands.send_msg(to.clone(), text, None).await.unwrap();
        }
    }

    fn ada_prefix(&self) -> String {
        hex::encode(&self.ada.public_key()[..6])
    }
}

fn named(name: &str) -> Config {
    Config {
        name: name.to_owned(),
        ..Config::default()
    }
}

fn texts(count: usize) -> Vec<String> {
    (1..=count).map(|n| format!("Message {n:02}")).collect()
}

/// The texts received on `events` until `count` came, or the deadline; anything else is skipped.
async fn receive(events: &mut broadcast::Receiver<RadioEvent>, count: usize) -> Vec<String> {
    let mut received = Vec::new();
    let deadline = Instant::now() + DEADLINE;
    while received.len() < count {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, events.recv()).await {
            Ok(Ok(RadioEvent::TextReceived { text, .. })) => received.push(text),
            Ok(Ok(_)) => {}
            Ok(Err(error)) => panic!("the radio's events stopped: {error}"),
            Err(_) => break,
        }
    }
    received
}

/// Whatever text arrives on `events` within `quiet`.
async fn more_texts(events: &mut broadcast::Receiver<RadioEvent>, quiet: Duration) -> Vec<String> {
    let mut more = Vec::new();
    let _ = tokio::time::timeout(quiet, async {
        while let Ok(event) = events.recv().await {
            if let RadioEvent::TextReceived { text, .. } = event {
                more.push(text);
            }
        }
    })
    .await;
    more
}

async fn until(stage: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + DEADLINE;
    while !ready() {
        assert!(Instant::now() < deadline, "timed out: {stage}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_still_waiting_after_a_failed_collection_come_without_a_new_push() {
    let bench = Bench::new(WANTED_MTU).await;
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    bench.first_collection_done().await;
    // The next SYNC_NEXT_MESSAGE is lost on the way: meshcore-rs waits for its answer in vain.
    bench.central.knobs.swallow(SYNC_NEXT_MESSAGE, 1);

    let sent = texts(3);
    bench.send(&sent).await;
    assert_eq!(receive(&mut events, 3).await, sent, "all three, in order");

    // The radio said that messages wait once for each, all before the collection failed; what came after the failure
    // was collected on the collection's own tries.
    let seen = bench.central.seen_at();
    let failed = seen
        .iter()
        .find(|(_, seen)| *seen == Seen::Swallowed(SYNC_NEXT_MESSAGE))
        .map(|(at, _)| *at)
        .expect("a collection failed");
    let pushes: Vec<Instant> = seen
        .iter()
        .filter(|(_, seen)| *seen == Seen::Notified(MESSAGES_WAITING))
        .map(|(at, _)| *at)
        .collect();
    assert_eq!(pushes.len(), 3, "{seen:?}");
    let failed_out = failed + REPLY;
    assert!(
        pushes.iter().all(|push| *push < failed_out),
        "no push after the failed try: {seen:?}"
    );
    let tries_after = || {
        bench
            .central
            .seen_at()
            .iter()
            .filter(|(at, seen)| *at > failed_out && *seen == Seen::Wrote(SYNC_NEXT_MESSAGE))
            .count()
    };
    // The try the radio answers with none left comes after the third message has arrived (#504: read at once, it was
    // missing on a busy machine): wait for it, and once all is quiet there are exactly four.
    until("the radio's none", || tries_after() >= 4).await;
    assert!(
        more_texts(&mut events, Duration::from_millis(300))
            .await
            .is_empty()
    );
    assert_eq!(
        tries_after(),
        4,
        "three messages and the radio's none: {:?}",
        bench.central.seen_at()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn collecting_is_tried_again_until_the_radio_answers() {
    let bench = Bench::new(WANTED_MTU).await;
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    bench.first_collection_done().await;
    // Three tries in a row go nowhere: 0.5 s, 1 s and 2 s later it is tried again.
    bench.central.knobs.swallow(SYNC_NEXT_MESSAGE, 3);
    let started = Instant::now();
    bench.send(&texts(1)).await;
    assert_eq!(receive(&mut events, 1).await, texts(1));
    assert!(started.elapsed() >= Duration::from_millis(500 + 1000 + 2000 + 3 * 400));
    let swallowed = bench
        .central
        .seen()
        .iter()
        .filter(|seen| **seen == Seen::Swallowed(SYNC_NEXT_MESSAGE))
        .count();
    assert_eq!(swallowed, 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn ten_queued_messages_arrive_in_order_over_a_link_split_at_mtu_23() {
    let bench = Bench::new(SMALL_MTU).await;
    // Of every length: a message's frame is 16 bytes and the text, so 4, 24 and 44 bytes of text make frames of exactly
    // one, two and three notifications, which the joiner can only end by waiting; 160 is the longest text.
    let lengths = [1, 4, 5, 24, 25, 44, 60, 100, 159, 160];
    let sent: Vec<String> = lengths
        .iter()
        .enumerate()
        .map(|(n, length)| {
            let mut text = format!("{n}:{}", "x".repeat(160));
            text.truncate(*length);
            text
        })
        .collect();
    // They wait on Bea's radio before the app connects, so no push says so: the app collects when it starts listening.
    bench.send(&sent).await;
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    assert_eq!(receive(&mut events, 10).await, sent);
    assert!(
        more_texts(&mut events, Duration::from_millis(300))
            .await
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn ten_messages_arriving_while_collecting_come_in_order_over_a_link_split_at_mtu_23() {
    let bench = Bench::new(SMALL_MTU).await;
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    // Each one makes the radio push that messages wait, between the answers to the collection's commands.
    let sent: Vec<String> = (0..10)
        .map(|n| format!("{n}:{}", "y".repeat(n * 7)))
        .collect();
    bench.send(&sent).await;
    assert_eq!(receive(&mut events, 10).await, sent);
    assert!(
        more_texts(&mut events, Duration::from_millis(300))
            .await
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_answer_that_comes_late_still_brings_its_message_once_and_in_order() {
    let bench = Bench::new(SMALL_MTU).await;
    let sent = texts(3);
    bench.send(&sent).await;
    // The answer to the first SYNC_NEXT_MESSAGE comes after meshcore-rs gave up waiting for it.
    *bench.central.knobs.hold_next_sync_reply.lock().unwrap() =
        Some(REPLY + Duration::from_millis(300));
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    assert_eq!(receive(&mut events, 3).await, sent);
    assert!(
        more_texts(&mut events, Duration::from_millis(500))
            .await
            .is_empty(),
        "each message once"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_taken_off_the_radio_just_before_the_link_ends_is_passed_on_first() {
    let bench = Bench::new(SMALL_MTU).await;
    bench.send(&texts(2)).await;
    bench
        .central
        .knobs
        .close_after_next_sync_reply
        .store(true, Ordering::SeqCst);
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    let mut order = Vec::new();
    let deadline = Instant::now() + DEADLINE;
    while !order.contains(&"disconnected".to_owned()) {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, events.recv()).await {
            Ok(Ok(RadioEvent::TextReceived {
                text, from_prefix, ..
            })) => {
                assert_eq!(from_prefix, bench.ada_prefix());
                order.push(text);
            }
            Ok(Ok(RadioEvent::Disconnected)) => order.push("disconnected".to_owned()),
            Ok(Ok(_)) => {}
            other => panic!("expected the radio's events, got {other:?}"),
        }
    }
    assert_eq!(order, ["Message 01", "disconnected"]);
    // The second waits on the radio for the next link.
    let radio = bench.open(NO_CHECKS).await;
    let mut events = radio.events();
    assert_eq!(receive(&mut events, 1).await, ["Message 02"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn messages_wait_while_a_link_check_is_unanswered_and_come_with_the_next_answer() {
    let bench = Bench::new(WANTED_MTU).await;
    let every = Duration::from_millis(800);
    // The first link check goes nowhere: the link may be going.
    bench.central.knobs.swallow(GET_BATT_AND_STORAGE, 1);
    let radio = bench.open(every).await;
    let mut events = radio.events();
    until("the first link check went unanswered", || {
        bench
            .central
            .seen()
            .contains(&Seen::Swallowed(GET_BATT_AND_STORAGE))
    })
    .await;
    // Its answer would have come by now.
    tokio::time::sleep(every + Duration::from_millis(100)).await;
    bench.send(&texts(1)).await;
    assert_eq!(receive(&mut events, 1).await, texts(1));

    let seen = bench.central.seen();
    let push = seen
        .iter()
        .position(|seen| *seen == Seen::Notified(MESSAGES_WAITING))
        .expect("the radio said that a message waits");
    let answered_check = seen
        .iter()
        .position(|seen| *seen == Seen::Wrote(GET_BATT_AND_STORAGE))
        .expect("a link check was answered");
    let first_sync = (push..seen.len())
        .find(|at| seen[*at] == Seen::Wrote(SYNC_NEXT_MESSAGE))
        .expect("the message was collected");
    assert!(
        push < answered_check,
        "the message came while the link was in doubt: {seen:?}"
    );
    assert!(
        first_sync > answered_check,
        "nothing was taken off the radio before a link check was answered again: {seen:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_collection_stopped_by_an_unanswered_link_check_goes_on_with_the_next_answer() {
    let bench = Bench::new(WANTED_MTU).await;
    let every = Duration::from_millis(150);
    // Three wait on the radio before the app connects, so no push says so.
    let sent = texts(3);
    bench.send(&sent).await;
    // The answer to the collection's first SYNC_NEXT_MESSAGE is held back for longer than a link check's wait, but not
    // for longer than the answer's own: a link check waits behind it.
    *bench.central.knobs.hold_next_sync_reply.lock().unwrap() = Some(Duration::from_millis(350));
    let radio = bench.open(every).await;
    let mut events = radio.events();
    until("the collection asked for the first message", || {
        bench
            .central
            .seen()
            .contains(&Seen::Wrote(SYNC_NEXT_MESSAGE))
    })
    .await;
    // That link check goes nowhere: the collection takes one more message off the radio and stops, the link in doubt.
    bench.central.knobs.swallow(GET_BATT_AND_STORAGE, 1);
    assert_eq!(receive(&mut events, 3).await, sent, "all three, in order");

    let seen = bench.central.seen();
    let syncs: Vec<usize> = (0..seen.len())
        .filter(|at| seen[*at] == Seen::Wrote(SYNC_NEXT_MESSAGE))
        .collect();
    let swallowed = seen
        .iter()
        .position(|seen| *seen == Seen::Swallowed(GET_BATT_AND_STORAGE))
        .expect("a link check went unanswered");
    assert!(
        syncs[0] < swallowed && swallowed < syncs[1],
        "the check went unanswered while the collection ran: {seen:?}"
    );
    let answered = (swallowed..seen.len())
        .find(|at| seen[*at] == Seen::Wrote(GET_BATT_AND_STORAGE))
        .expect("a link check was answered after");
    assert!(
        syncs[2] > answered,
        "the third was taken off the radio only after a check was answered: {seen:?}"
    );
    // A text may land on Bea's radio just as the app connects, and the radio say so then; none says so after.
    assert!(
        !seen[syncs[0]..].contains(&Seen::Notified(MESSAGES_WAITING)),
        "no push said again that messages wait: {seen:?}"
    );
    assert!(
        more_texts(&mut events, Duration::from_millis(300))
            .await
            .is_empty()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_let_go_of_late_leaves_the_link_that_replaced_it_open() {
    let bench = Bench::new(WANTED_MTU).await;
    // The phone says the link ended, and the app opens the radio again; something (a send in flight) still holds the
    // radio of the old link, and lets go of it only now.
    let old = bench.open(NO_CHECKS).await;
    bench.central.drop_link();
    until("the old link counts as lost", || !bench.central.connected()).await;
    let new = bench.open(NO_CHECKS).await;
    drop(old);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(bench.central.connected(), "the new link is still open");
    assert_eq!(bench.central.disconnects.load(Ordering::SeqCst), 0);
    new.info().await.expect("the new link answers");

    // Closed by the app, then let go of after the next link opened: closed once.
    new.disconnect().await.unwrap();
    assert_eq!(bench.central.disconnects.load(Ordering::SeqCst), 1);
    let newest = bench.open(NO_CHECKS).await;
    drop(new);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(bench.central.connected());
    assert_eq!(bench.central.disconnects.load(Ordering::SeqCst), 1);
    newest.info().await.expect("the newest link answers");
    assert_eq!(bench.central.connects.load(Ordering::SeqCst), 3);
}
