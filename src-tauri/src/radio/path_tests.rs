// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_reach.rs, core/tests/radio_confirmation.rs,
// core/tests/radio_chat.rs and core/src/transport.rs's tests. Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
//! Reach, the route of a send, airtime and confirmation, over a chat state in memory that two or three accounts share
//! and mock radios on a mock mesh. No MDK, no hardware: `tests/radio_sending.rs` does a send over MDK, a relay and fake
//! MeshCore radios.

use std::collections::BTreeSet;
use std::sync::Mutex;

use marmot_account::AccountSummary;
use zeroize::Zeroizing;

use super::*;
use crate::radio::airtime::{self, meshcore_text_bytes, time_on_air};
use crate::radio::fake_state::{Chat, FakeState, SharedWorld, World, direct};
use crate::radio::{
    AIRTIME_WINDOW_MS, DOWN_AFTER, MOCK_SETTINGS, MockMesh, MockPorts, MockRadio, RadioSettings,
    SettingsAnswer,
};

const ADA: &str = "aaaa000000000000000000000000000000000000000000000000000000000000";
const BEA: &str = "bbbb000000000000000000000000000000000000000000000000000000000000";
const CAI: &str = "cccc000000000000000000000000000000000000000000000000000000000000";
const CHAT: &str = "c1c1";
const GROUP: &str = "g1g1";
/// How long each try waits for its confirmation here, in place of the radio's 5 seconds.
const CONFIRM_WAIT: Duration = Duration::from_millis(300);
const DEADLINE: Duration = Duration::from_secs(10);

/// An account on a device of its own, with its radio path.
struct Side {
    _folder: tempfile::TempDir,
    account: &'static str,
    path: Arc<RadioPath>,
    /// The message ids MDK has, as `known` asks.
    mdk: Arc<Mutex<BTreeSet<String>>>,
}

impl Side {
    fn new(account: &'static str, world: &SharedWorld) -> Self {
        let folder = tempfile::tempdir().unwrap();
        let side = Self::open(account, world, folder);
        side.path.set_confirm_wait(CONFIRM_WAIT);
        side
    }

    /// The account's path over the store in `folder`, as when the app starts.
    fn open(account: &'static str, world: &SharedWorld, folder: tempfile::TempDir) -> Self {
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
        let mdk: Arc<Mutex<BTreeSet<String>>> = Arc::default();
        let has = Arc::clone(&mdk);
        let path = RadioPath::new(
            records,
            Arc::new(move |_, id| has.lock().unwrap().contains(id)),
        );
        Self {
            _folder: folder,
            account,
            path,
            mdk,
        }
    }

    /// No relay has answered for longer than [`DOWN_AFTER`].
    fn relays_gone(&self) {
        let then = Instant::now()
            .checked_sub(DOWN_AFTER + Duration::from_secs(1))
            .unwrap();
        // It dropped then: a report of the same state doesn't move the time it dropped.
        let relay = "wss://relay.example".to_owned();
        self.path.relays_changed(&[(relay.clone(), true)], then);
        self.path.relays_changed(&[(relay, false)], then);
    }

    fn relays_up(&self) {
        self.path
            .relays_changed(&[("wss://relay.example".to_owned(), true)], Instant::now());
    }

    /// What MDK does with a text: the id of a kind-9 event without tags at this second. Then the path's turn.
    async fn send(&self, chat: &str, text: &str) -> (String, SendPath) {
        let at = u32::try_from(now_ms() / 1000).unwrap();
        let id = format::message_id(self.account, at, text);
        let path = self
            .path
            .after_submit(chat, &id, text, u64::from(at)..=u64::from(at))
            .await;
        (id, path)
    }

    fn message(&self, id: &str) -> Option<RadioMessage> {
        self.path.store().message(id)
    }

    fn reasons(&self) -> Vec<TransmissionReason> {
        self.path
            .transmissions()
            .iter()
            .map(|transmission| transmission.reason)
            .collect()
    }

    async fn reach(&self, chat: &str) -> (Reach, Option<RadioIssue>) {
        let reach = self.path.chat_reach(chat).await;
        (reach.reach, reach.radio_issue)
    }
}

fn world_of(chats: Vec<(&str, Chat)>) -> SharedWorld {
    let mut world = World::default();
    for (id, chat) in chats {
        world.chats.insert(id.to_owned(), chat);
    }
    Arc::new(Mutex::new(world))
}

/// Ada and Bea in a direct chat, and a group of three, each with a radio attached, their records in the chat's state.
struct Bench {
    world: SharedWorld,
    mesh: MockMesh,
    ada: Side,
    bea: Side,
    ada_radio: Arc<MockRadio>,
    bea_radio: Arc<MockRadio>,
}

async fn bench() -> Bench {
    bench_with(MOCK_SETTINGS).await
}

/// As [`bench`], with Bea's radio on `settings`.
async fn bench_with(bea_settings: RadioSettings) -> Bench {
    let mut group = direct(ADA, BEA);
    group.members.push((CAI.to_owned(), 1));
    group.group = true;
    let world = world_of(vec![(CHAT, direct(ADA, BEA)), (GROUP, group)]);
    let mesh = MockMesh::new();
    let ada = Side::new(ADA, &world);
    let bea = Side::new(BEA, &world);
    let ada_radio = Arc::new(mesh.radio("Ada's radio"));
    let bea_radio = Arc::new(mesh.radio_with("Bea's radio", bea_settings));
    ada.path.attach_radio(ada_radio.clone()).await.unwrap();
    bea.path.attach_radio(bea_radio.clone()).await.unwrap();
    // Each reads what the other wrote, and its own key is published once the state has it.
    for _ in 0..2 {
        ada.path.records().refresh().await;
        bea.path.records().refresh().await;
    }
    assert!(
        ada.path
            .store()
            .contact_record(CHAT, Mesh::MeshCore)
            .is_some()
    );
    assert!(
        bea.path
            .store()
            .contact_record(CHAT, Mesh::MeshCore)
            .is_some()
    );
    Bench {
        world,
        mesh,
        ada,
        bea,
        ada_radio,
        bea_radio,
    }
}

async fn until(stage: &str, mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + DEADLINE;
    while !ready() {
        assert!(Instant::now() < deadline, "timed out: {stage}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn confirmed(side: &Side, id: &str) -> bool {
    side.message(id).is_some_and(|message| message.confirmed)
}

fn timed_out(side: &Side, id: &str) -> bool {
    side.message(id).is_some_and(|message| message.timed_out)
}

/// The text Bea's store keeps of the message `id`, received by radio.
fn received(side: &Side, id: &str) -> Option<String> {
    side.message(id)
        .filter(|message| !message.outgoing)
        .and_then(|message| message.text)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_is_reached_by_internet_else_by_radio_on_the_same_mesh_and_preset() {
    let Bench {
        ada,
        bea_radio,
        mesh,
        ..
    } = bench().await;
    let mut updates = ada.path.updates();

    // Before MDK has reported any relay, and while one is connected or has just dropped: the internet.
    assert_eq!(ada.reach(CHAT).await, (Reach::Internet, None));
    ada.relays_up();
    assert_eq!(ada.reach(CHAT).await, (Reach::Internet, None));
    ada.path
        .relays_changed(&[("wss://relay.example".to_owned(), false)], Instant::now());
    assert_eq!(ada.reach(CHAT).await, (Reach::Internet, None));
    let next = ada.path.next_change(Instant::now()).unwrap();
    assert!(next > Instant::now() + DOWN_AFTER - Duration::from_secs(1));

    // Gone for DOWN_AFTER: by radio, as the contact's radio is on the same mesh and preset. Nothing has to have been
    // heard from it.
    ada.relays_gone();
    assert_eq!(ada.reach(CHAT).await, (Reach::Radio, None));
    let told = updates.try_recv();
    assert!(
        std::iter::once(told)
            .chain(std::iter::from_fn(|| Some(updates.try_recv())))
            .take_while(Result::is_ok)
            .any(|update| update.unwrap()
                == RadioUpdate::Reach {
                    chat_id: CHAT.to_owned(),
                    reach: ChatReach {
                        reach: Reach::Radio,
                        radio_issue: None
                    }
                }),
        "the change is told"
    );
    // A group never goes by radio, and says no radio issue: radio keys are for the two people of a direct chat.
    assert_eq!(ada.reach(GROUP).await, (Reach::Unreachable, None));

    // A relay that connects brings the internet back at once.
    ada.relays_up();
    assert_eq!(ada.reach(CHAT).await, (Reach::Internet, None));
    ada.relays_gone();

    // Bea's radio out of range changes nothing: the app doesn't find out by sending.
    mesh.set_in_range(bea_radio.public_key(), false);
    assert_eq!(ada.reach(CHAT).await, (Reach::Radio, None));

    // Ada's radio's link ends: no radio.
    ada.path.detach_radio();
    assert_eq!(
        ada.reach(CHAT).await,
        (Reach::Unreachable, Some(RadioIssue::NoRadio))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_contact_on_another_preset_or_without_a_radio_cannot_be_reached_by_radio() {
    let other = RadioSettings {
        spreading_factor: 7,
        ..MOCK_SETTINGS
    };
    let Bench { ada, world, .. } = bench_with(other).await;
    ada.relays_gone();
    assert_eq!(
        ada.reach(CHAT).await,
        (Reach::Unreachable, Some(RadioIssue::OtherPreset))
    );
    let (_, path) = ada.send(CHAT, "Over?").await;
    assert_eq!(path, SendPath::Waits);
    assert!(ada.reasons().is_empty(), "nothing went on air");

    // A direct chat with someone who shared no radio.
    world
        .lock()
        .unwrap()
        .chats
        .insert("c3c3".to_owned(), direct(ADA, CAI));
    ada.path.records().refresh().await;
    assert_eq!(
        ada.reach("c3c3").await,
        (Reach::Unreachable, Some(RadioIssue::NoContactRadio))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_send_goes_by_internet_first_else_by_radio_else_waits() {
    let Bench { ada, bea, .. } = bench().await;

    // 1. A relay is reachable: the internet, and nothing goes on air.
    ada.relays_up();
    let (id, path) = ada.send(CHAT, "By the internet").await;
    assert_eq!(path, SendPath::Internet);
    assert_eq!(ada.message(&id), None);
    assert!(ada.reasons().is_empty());

    // 2. No relay: the radio carries it too. Bea's app rebuilds MDK's id and keeps the text until the relay copy comes;
    //    her radio confirms it.
    ada.relays_gone();
    let (id, path) = ada.send(CHAT, "Meet at the bridge").await;
    assert_eq!(path, SendPath::Radio);
    let sent = ada.message(&id).unwrap();
    assert!(sent.outgoing && sent.text.is_none() && sent.ack.is_some());
    until("Bea has it", || {
        received(&bea, &id).as_deref() == Some("Meet at the bridge")
    })
    .await;
    until("confirmed", || confirmed(&ada, &id)).await;
    assert_eq!(ada.reasons(), [TransmissionReason::Message]);
    let logged = &ada.path.transmissions()[0];
    let (bytes, airtime) = airtime::packet_airtime(&MOCK_SETTINGS, "Meet at the bridge".len());
    assert_eq!(
        (logged.bytes, logged.airtime_ms),
        (bytes, u64::try_from(airtime.as_millis()).unwrap())
    );

    // 3. What a packet can't carry waits for the internet: more than 96 bytes, a text whose id MDK made with tags (a
    //    mention, a reply), and anything in a group.
    let (_, path) = ada.send(CHAT, &"x".repeat(97)).await;
    assert_eq!(path, SendPath::Waits);
    let now = now_ms() / 1000;
    let tagged = ada
        .path
        .after_submit(CHAT, &"ee".repeat(32), "Hi @bea", now - 2..=now)
        .await;
    assert_eq!(tagged, SendPath::Waits);
    let (_, path) = ada.send(GROUP, "Hello all").await;
    assert_eq!(path, SendPath::Waits);
    assert_eq!(ada.reasons(), [TransmissionReason::Message]);

    // 4. Without a radio: it waits.
    ada.path.detach_radio();
    let (_, path) = ada.send(CHAT, "No radio").await;
    assert_eq!(path, SendPath::Waits);
    assert_eq!(ada.reasons(), [TransmissionReason::Message]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_is_confirmed_or_times_out_after_one_retry() {
    let Bench {
        ada,
        bea,
        mesh,
        bea_radio,
        ..
    } = bench().await;
    ada.relays_gone();
    let mut updates = ada.path.updates();

    // 1. The first try is lost, the retry gets through: its confirmation counts, and Bea has the message once.
    mesh.set_in_range(bea_radio.public_key(), false);
    let (second, path) = ada.send(CHAT, "Hello again").await;
    assert_eq!(path, SendPath::Radio);
    assert!(ada.message(&second).unwrap().awaits_confirmation());
    mesh.set_in_range(bea_radio.public_key(), true);
    until("confirmed by the retry", || confirmed(&ada, &second)).await;
    assert_eq!(ada.message(&second).unwrap().retry_acks.len(), 1);
    assert_eq!(
        ada.reasons(),
        [TransmissionReason::Message, TransmissionReason::Retry]
    );
    until("Bea has it", || received(&bea, &second).is_some()).await;

    // 2. Bea switches her radio off; nothing tells Ada's app, so the chat still goes by radio. The message goes, goes
    //    once more, and times out; then nothing more goes out.
    bea_radio.disconnect().await.unwrap();
    let (lost, path) = ada.send(CHAT, "Are you there?").await;
    assert_eq!(path, SendPath::Radio);
    until("timed out", || timed_out(&ada, &lost)).await;
    tokio::time::sleep(CONFIRM_WAIT * 3).await;
    assert_eq!(
        ada.reasons(),
        [
            TransmissionReason::Message,
            TransmissionReason::Retry,
            TransmissionReason::Message,
            TransmissionReason::Retry
        ]
    );
    assert!(!confirmed(&ada, &lost));
    // Each change of a message is told: sent, confirmed, sent, timed out.
    let mut told = Vec::new();
    while let Ok(update) = updates.try_recv() {
        if let RadioUpdate::Message { message_id, .. } = update {
            told.push(message_id);
        }
    }
    assert_eq!(told, [second.clone(), second, lost.clone(), lost]);
}

#[tokio::test(flavor = "multi_thread")]
async fn no_retry_without_airtime_once_a_relay_is_back_or_without_a_radio() {
    let Bench {
        ada,
        mesh,
        bea_radio,
        ada_radio,
        ..
    } = bench().await;
    ada.relays_gone();
    mesh.set_in_range(bea_radio.public_key(), false);

    // The hour's airtime has room for one message, but not for its retry.
    let each = time_on_air(
        &MOCK_SETTINGS,
        meshcore_text_bytes((4 * (format::OVERHEAD_BYTES + "Short 1".len())).div_ceil(3)),
    );
    ada.path
        .set_hourly_airtime(each + Duration::from_millis(10));
    let (capped, path) = ada.send(CHAT, "Short 1").await;
    assert_eq!(path, SendPath::Radio);
    until("timed out", || timed_out(&ada, &capped)).await;
    assert_eq!(ada.reasons(), [TransmissionReason::Message]);
    // The hour's airtime is used: the chat can't be reached by radio until it comes free, in an hour.
    assert_eq!(
        ada.reach(CHAT).await,
        (Reach::Unreachable, Some(RadioIssue::AirtimeUsed))
    );
    let (_, path) = ada.send(CHAT, "Short 2").await;
    assert_eq!(path, SendPath::Waits);
    let frees = ada.path.next_change(Instant::now()).unwrap();
    let hour = Duration::from_millis(AIRTIME_WINDOW_MS);
    assert!(frees > Instant::now() + hour - Duration::from_secs(60));
    assert!(frees <= Instant::now() + hour);

    // A relay comes back before the retry is due: the internet carries the message.
    ada.path.set_hourly_airtime(Duration::from_secs(60));
    let (back, path) = ada.send(CHAT, "Short 3").await;
    assert_eq!(path, SendPath::Radio);
    ada.relays_up();
    until("timed out", || timed_out(&ada, &back)).await;
    assert_eq!(
        ada.reasons(),
        [TransmissionReason::Message, TransmissionReason::Message]
    );

    // Ada's app loses the link to its own radio before the retry is due: no radio, no retry.
    ada.relays_gone();
    let (unlinked, path) = ada.send(CHAT, "Short 4").await;
    assert_eq!(path, SendPath::Radio);
    ada_radio.disconnect().await.unwrap();
    until("timed out", || timed_out(&ada, &unlinked)).await;
    assert_eq!(
        ada.reach(CHAT).await,
        (Reach::Unreachable, Some(RadioIssue::NoRadio))
    );
    assert_eq!(ada.reasons().len(), 3);
    assert_eq!(
        ada.path.radio().map(|(_, connected)| connected),
        Some(false)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_restart_an_awaited_confirmation_times_out_without_a_retry() {
    let world = world_of(vec![(CHAT, direct(ADA, BEA))]);
    let mesh = MockMesh::new();
    let ada = Side::new(ADA, &world);
    let bea = Side::new(BEA, &world);
    ada.path
        .attach_radio(Arc::new(mesh.radio("Ada's radio")))
        .await
        .unwrap();
    let bea_radio = Arc::new(mesh.radio("Bea's radio"));
    bea.path.attach_radio(bea_radio.clone()).await.unwrap();
    for _ in 0..2 {
        ada.path.records().refresh().await;
        bea.path.records().refresh().await;
    }
    ada.relays_gone();
    // Long enough for the app to close before the confirmation is due.
    ada.path.set_confirm_wait(Duration::from_secs(1));
    mesh.set_in_range(bea_radio.public_key(), false);
    let (id, path) = ada.send(CHAT, "Before the restart").await;
    assert_eq!(path, SendPath::Radio);

    // The app closes, and opens again over the same store before the confirmation is due.
    let Side { _folder, path, .. } = ada;
    drop(path);
    let ada = Side::open(ADA, &world, _folder);
    assert!(ada.message(&id).unwrap().awaits_confirmation());
    until("timed out", || timed_out(&ada, &id)).await;
    assert_eq!(ada.reasons(), [TransmissionReason::Message], "no retry");
    assert_eq!(ada.message(&id).unwrap().confirm_by, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_packet_whose_relay_copy_came_first_keeps_only_how_it_came() {
    let Bench {
        mesh,
        ada,
        bea,
        ada_radio,
        bea_radio,
        ..
    } = bench().await;
    let told = texts_told(&bea);
    // Ada's radio knows a route of two hops to Bea's: the mock's packets take it.
    mesh.set_route(ada_radio.public_key(), bea_radio.public_key(), Some(2));
    ada.relays_gone();
    // MDK has every id already, as when the relay copy came while the packet was on its way.
    let at = u32::try_from(now_ms() / 1000).unwrap();
    let id = format::message_id(ADA, at, "Twice");
    bea.mdk.lock().unwrap().insert(id.clone());
    let path = ada
        .path
        .after_submit(CHAT, &id, "Twice", u64::from(at)..=u64::from(at))
        .await;
    assert_eq!(path, SendPath::Radio);
    until("confirmed", || confirmed(&ada, &id)).await;
    // Kept for the message details (#1081): when and how it came, without the text MDK has; nothing is notified.
    until("Bea keeps it", || bea.message(&id).is_some()).await;
    let kept = bea.message(&id).unwrap();
    assert_eq!(kept.text, None, "MDK has the text");
    assert!(!kept.outgoing);
    assert!(kept.kept_at >= u64::from(at) * 1000);
    assert_eq!((kept.hops, kept.snr_quarter_db), (Some(2), Some(38)));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(told.lock().unwrap().is_empty(), "nothing new to notify");
    // Ada's side kept when it was confirmed.
    assert!(ada.message(&id).unwrap().confirmed_at.is_some());
}

/// The texts the side's path hands on to be notified (#1047).
fn texts_told(side: &Side) -> Arc<Mutex<Vec<ReceivedText>>> {
    let told: Arc<Mutex<Vec<ReceivedText>>> = Arc::default();
    let keep = Arc::clone(&told);
    side.path.on_text_received(Arc::new(move |text| {
        keep.lock().unwrap().push(text.clone())
    }));
    told
}

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_text_is_handed_on_to_be_notified_once() {
    let Bench {
        ada,
        bea,
        ada_radio,
        bea_radio,
        ..
    } = bench().await;
    let told = texts_told(&bea);
    let mut heard = bea_radio.events();
    ada.relays_gone();
    let (id, path) = ada.send(CHAT, "At the hut").await;
    assert_eq!(path, SendPath::Radio);
    until("Bea has it", || received(&bea, &id).is_some()).await;
    until("told", || !told.lock().unwrap().is_empty()).await;
    {
        let told = told.lock().unwrap();
        assert_eq!(told.len(), 1);
        assert_eq!(
            (
                told[0].chat_id.as_str(),
                told[0].sender.as_str(),
                told[0].message_id.as_str(),
                told[0].text.as_str()
            ),
            (CHAT, ADA, id.as_str(), "At the hut")
        );
    }

    // The same packet again, as a retry whose first try got through: the inbox refuses it, and nothing more is told.
    let packet = loop {
        if let RadioEvent::TextReceived { text, .. } = heard.recv().await.unwrap() {
            break text;
        }
    };
    ada_radio
        .send_text(bea_radio.public_key(), &packet)
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(told.lock().unwrap().len(), 1, "a replay is not told");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_radio_text_whose_relay_copy_came_first_is_not_handed_on() {
    let Bench { ada, bea, .. } = bench().await;
    let told = texts_told(&bea);
    ada.relays_gone();
    let at = u32::try_from(now_ms() / 1000).unwrap();
    let id = format::message_id(ADA, at, "Late");
    // MDK told the relay copy already.
    bea.mdk.lock().unwrap().insert(id.clone());
    let path = ada
        .path
        .after_submit(CHAT, &id, "Late", u64::from(at)..=u64::from(at))
        .await;
    assert_eq!(path, SendPath::Radio);
    until("confirmed", || confirmed(&ada, &id)).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(told.lock().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_relays_reports_move_the_reach_and_their_end_stops_the_following() {
    let Bench { ada, .. } = bench().await;
    assert_eq!(ada.reach(CHAT).await, (Reach::Internet, None));
    let mut updates = ada.path.updates();
    // MDK reports the relay gone, then ends its reports, as when its runtime stops.
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel::<Vec<(String, bool)>>();
    let receiver = Arc::new(tokio::sync::Mutex::new(receiver));
    let follower = tokio::spawn(follow_relays(Arc::downgrade(&ada.path), move || {
        let receiver = Arc::clone(&receiver);
        async move { receiver.lock().await.recv().await }
    }));
    let relay = "wss://relay.example".to_owned();
    sender.send(vec![(relay.clone(), true)]).unwrap();
    sender.send(vec![(relay, false)]).unwrap();
    // DOWN_AFTER later the follower looks again by itself, and tells the change.
    let deadline = Instant::now() + DOWN_AFTER + DEADLINE;
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        match tokio::time::timeout(left, updates.recv()).await {
            Ok(Ok(RadioUpdate::Reach { chat_id, reach })) => {
                assert_eq!(chat_id, CHAT);
                assert_eq!(reach.reach, Reach::Radio);
                break;
            }
            Ok(Ok(_)) => {}
            other => panic!("no change of reach: {}", other.is_err()),
        }
    }
    assert!(ada.path.following());
    drop(sender);
    follower.await.unwrap();
    assert!(!ada.path.following());
}

/// A relay that had counted as gone and connects again is told to the app once (#1042); a short drop, a relay that
/// keeps failing, or a relay added to the list is not.
#[tokio::test(flavor = "multi_thread")]
async fn a_relay_that_comes_back_after_counting_as_gone_is_told_once() {
    let Bench { ada, .. } = bench().await;
    let told = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let count = Arc::clone(&told);
    ada.path.on_relays_back(Arc::new(move || {
        count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }));
    let times = || told.load(std::sync::atomic::Ordering::SeqCst);
    let relay = "wss://relay.example".to_owned();
    // A minute ago, so that the reach, looked at now, sees the relay gone.
    let start = Instant::now().checked_sub(Duration::from_secs(60)).unwrap();

    // Up, a short drop, up again: nothing to tell.
    ada.path.relays_changed(&[(relay.clone(), true)], start);
    ada.path.relays_changed(&[(relay.clone(), false)], start);
    ada.path
        .relays_changed(&[(relay.clone(), true)], start + Duration::from_secs(2));
    assert_eq!(times(), 0);

    // Gone for longer than DOWN_AFTER, failing again meanwhile: still nothing.
    let dropped = start + Duration::from_secs(3);
    ada.path.relays_changed(&[(relay.clone(), false)], dropped);
    ada.path
        .relays_changed(&[(relay.clone(), false)], dropped + DOWN_AFTER);
    assert_eq!(times(), 0);
    assert_eq!(ada.reach(CHAT).await.0, Reach::Radio);

    // Connected again: told once, and the chat is on the internet.
    let back = dropped + DOWN_AFTER + Duration::from_secs(5);
    ada.path.relays_changed(&[(relay.clone(), true)], back);
    assert_eq!(times(), 1);
    assert_eq!(ada.reach(CHAT).await.0, Reach::Internet);
    ada.path.relays_changed(&[(relay.clone(), true)], back);
    // A new relay of the account is not a return.
    ada.path.relays_changed(
        &[(relay, true), ("wss://other.example".to_owned(), true)],
        back + Duration::from_secs(1),
    );
    assert_eq!(times(), 1);
}

// Pairing over USB (pairing.rs), adapted from the earlier client's core/tests/radio_pairing.rs.

const RADIO_PORT: &str = "/dev/cu.usbmodem1101";
const MOVED_PORT: &str = "/dev/cu.usbmodem2101";

fn connection(side: &Side) -> Option<Connection> {
    side.path.status().radio.map(|radio| radio.connection)
}

#[tokio::test(flavor = "multi_thread")]
async fn another_radio_on_the_paired_port_is_not_taken_for_it() {
    let world = world_of(vec![(CHAT, direct(ADA, BEA))]);
    let ada = Side::new(ADA, &world);
    ada.path.set_reconnect_wait(Duration::from_millis(50));
    let mesh = MockMesh::new();
    let radio = mesh.radio("Ada's radio");
    let stranger = mesh.radio("Someone else's radio");
    let ports = MockPorts::new();
    ports.plug(RADIO_PORT, &radio);
    ada.path.use_ports(Arc::new(ports.clone()));
    ada.path.pair_radio(RADIO_PORT).await.unwrap();
    assert_eq!(connection(&ada), Some(Connection::Connected));

    // Unplugged: the path looks for it, and says so.
    ports.unplug(RADIO_PORT);
    until("looking for it", || {
        connection(&ada) == Some(Connection::Connecting)
    })
    .await;
    // Another radio on its port, and on the other port with another serial number, isn't taken for it.
    ports.plug(MOVED_PORT, &stranger);
    ports.plug(RADIO_PORT, &stranger);
    until("a few looks at the other radio", || {
        ports
            .opened()
            .iter()
            .filter(|path| *path == RADIO_PORT)
            .count()
            >= 4
    })
    .await;
    let still = ada.path.status().radio.unwrap();
    assert_eq!(
        (still.radio.addr.key(), still.connection),
        (radio.public_key(), Connection::Connecting)
    );
    // While it is away, nothing goes by radio.
    ada.relays_gone();
    assert_eq!(
        ada.reach(CHAT).await,
        (Reach::Unreachable, Some(RadioIssue::NoRadio))
    );
    ports.unplug(RADIO_PORT);
    ports.plug(RADIO_PORT, &radio);
    until("back", || connection(&ada) == Some(Connection::Connected)).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn the_paired_radio_is_remembered_and_opened_again_after_a_restart() {
    let world = world_of(vec![(CHAT, direct(ADA, BEA))]);
    let ada = Side::new(ADA, &world);
    let mesh = MockMesh::new();
    let radio = mesh.radio_with(
        "Ada's radio",
        RadioSettings {
            frequency_mhz: 869.525,
            bandwidth_khz: 250.0,
            spreading_factor: 11,
            coding_rate: 5,
            tx_power_dbm: 22,
        },
    );
    let ports = MockPorts::new();
    ports.plug(RADIO_PORT, &radio);
    // Without ports, as on a phone, nothing can be paired.
    assert!(!ada.path.status().can_pair);
    assert_eq!(
        ada.path.pair_radio(RADIO_PORT).await,
        Err(RadioPairingProblem::CantPair)
    );
    ada.path.use_ports(Arc::new(ports.clone()));
    assert!(ada.path.status().can_pair);
    ada.path.pair_radio(RADIO_PORT).await.unwrap();
    let paired = ada.path.status().radio.unwrap();
    assert_eq!(
        (
            paired.radio.name.as_str(),
            paired.radio.freq,
            paired.radio.bw,
            paired.radio.sf,
            paired.radio.cr,
            paired.port.as_deref()
        ),
        ("Ada's radio", 869_525, 250_000, 11, 5, Some(RADIO_PORT))
    );

    // The app closes; on the next start the path remembers the radio, and opens it once it has its ports.
    let Side { _folder, path, .. } = ada;
    path.close();
    drop(path);
    let ada = Side::open(ADA, &world, _folder);
    let remembered = ada.path.status().radio.unwrap();
    assert_eq!(
        (
            remembered.radio.addr.key(),
            remembered.connection,
            remembered.port.as_deref()
        ),
        (
            radio.public_key(),
            Connection::Disconnected,
            Some(RADIO_PORT)
        )
    );
    ada.path.use_ports(Arc::new(ports.clone()));
    until("opened again", || {
        connection(&ada) == Some(Connection::Connected)
    })
    .await;

    // Forgotten, also after the next start.
    ada.path.forget_radio().await.unwrap();
    assert_eq!(ada.path.status().radio, None);
    let Side { _folder, path, .. } = ada;
    drop(path);
    let ada = Side::open(ADA, &world, _folder);
    ada.path.use_ports(Arc::new(ports.clone()));
    assert_eq!(ada.path.status().radio, None);
    let opened = ports.opened().len();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(ports.opened().len(), opened, "nothing looks for it");
}

/// The radio carries the messages while the paired radio's link is up and no relay is reachable: an iPhone keeps the
/// runtime open in the background for it (#1069). Told when it changes, and `false` when the path ends.
#[tokio::test(flavor = "multi_thread")]
async fn the_radio_carries_the_messages_while_its_link_is_up_and_no_relay_is() {
    let world = world_of(vec![(CHAT, direct(ADA, BEA))]);
    let ada = Side::new(ADA, &world);
    ada.path.set_reconnect_wait(Duration::from_millis(50));
    let told: Arc<Mutex<Vec<bool>>> = Arc::default();
    let keep = Arc::clone(&told);
    ada.path
        .on_carrying(Arc::new(move |carries| keep.lock().unwrap().push(carries)));
    let told = move || told.lock().unwrap().clone();
    let carries = |side: &Side| side.path.carries_messages(Instant::now());

    // No radio paired: the internet going changes nothing.
    ada.relays_gone();
    assert!(!carries(&ada));
    ada.relays_up();

    let mesh = MockMesh::new();
    let radio = mesh.radio("Ada's radio");
    let ports = MockPorts::new();
    ports.plug(RADIO_PORT, &radio);
    ada.path.use_ports(Arc::new(ports.clone()));
    ada.path.pair_radio(RADIO_PORT).await.unwrap();
    // Paired, but a relay is reachable.
    assert!(!carries(&ada));
    assert_eq!(told(), Vec::<bool>::new());

    ada.relays_gone();
    assert!(carries(&ada));
    assert_eq!(told(), [true]);
    // Said once while it stays so.
    ada.path.reach_changed();
    assert_eq!(told(), [true]);

    // A relay back.
    ada.relays_up();
    assert_eq!(told(), [true, false]);
    ada.relays_gone();
    assert_eq!(told(), [true, false, true]);

    // The radio's link drops, and comes back.
    ports.unplug(RADIO_PORT);
    until("the link dropped", || told().len() == 4).await;
    assert_eq!(told(), [true, false, true, false]);
    ports.plug(RADIO_PORT, &radio);
    until("the link back", || told().len() == 5).await;
    assert_eq!(told(), [true, false, true, false, true]);

    // Forgotten.
    ada.path.forget_radio().await.unwrap();
    assert!(!carries(&ada));
    assert_eq!(told(), [true, false, true, false, true, false]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_path_that_ends_while_the_radio_carries_the_messages_says_so() {
    let world = world_of(vec![(CHAT, direct(ADA, BEA))]);
    let ada = Side::new(ADA, &world);
    let mesh = MockMesh::new();
    let radio = mesh.radio("Ada's radio");
    let ports = MockPorts::new();
    ports.plug(RADIO_PORT, &radio);
    ada.path.use_ports(Arc::new(ports.clone()));
    ada.path.pair_radio(RADIO_PORT).await.unwrap();
    ada.relays_gone();

    // A hook set while it carries them hears so at once; one it replaces hears the end.
    let carriers = crate::radio::background::Carriers::default();
    let any = carriers.any();
    let first: Arc<Mutex<Vec<bool>>> = Arc::default();
    let keep = Arc::clone(&first);
    ada.path
        .on_carrying(Arc::new(move |carries| keep.lock().unwrap().push(carries)));
    ada.path.on_carrying(carriers.hook());
    assert_eq!(*first.lock().unwrap(), [true, false]);
    assert!(*any.borrow());

    // MDK's runtime stops: the relays' reports end.
    let follower = tokio::spawn(follow_relays(Arc::downgrade(&ada.path), || async {
        None::<Vec<(String, bool)>>
    }));
    follower.await.unwrap();
    assert!(!ada.path.following());
    assert!(!*any.borrow());

    // A path dropped while it carries them.
    let other = Side::new(BEA, &world);
    let radio = mesh.radio("Bea's radio");
    let ports = MockPorts::new();
    ports.plug(RADIO_PORT, &radio);
    other.path.use_ports(Arc::new(ports));
    other.path.pair_radio(RADIO_PORT).await.unwrap();
    other.relays_gone();
    other.path.on_carrying(carriers.hook());
    assert!(*any.borrow());
    let Side { path, .. } = other;
    drop(path);
    assert!(!*any.borrow());
}

/// What a side's path told of contacts coming within radio range.
fn arrivals(side: &Side) -> Arc<Mutex<Vec<InRange>>> {
    let told: Arc<Mutex<Vec<InRange>>> = Arc::default();
    let keep = Arc::clone(&told);
    side.path
        .on_contact_in_range(Arc::new(move |arrival| keep.lock().unwrap().push(arrival)));
    told
}

/// Bea's radio announces itself, and Ada's path has taken it.
async fn bea_heard(bench: &Bench) {
    let store = bench.ada.path.store();
    let before = store.last_heard(bench.bea_radio.public_key());
    // A later millisecond than the last time it was heard.
    tokio::time::sleep(Duration::from_millis(5)).await;
    bench.bea_radio.advertise();
    until("Bea heard", || {
        store.last_heard(bench.bea_radio.public_key()) > before
    })
    .await;
    // The notice comes right after the time is kept.
    tokio::time::sleep(Duration::from_millis(50)).await;
}

#[test]
fn a_contact_comes_within_range_when_first_heard_or_after_a_while_unheard() {
    let now = 100 * OUT_OF_RANGE_AFTER_MS;
    assert!(came_within_range(None, now), "never heard before");
    assert!(!came_within_range(Some(now - 1), now));
    assert!(!came_within_range(
        Some(now - OUT_OF_RANGE_AFTER_MS + 1),
        now
    ));
    assert!(came_within_range(Some(now - OUT_OF_RANGE_AFTER_MS), now));
    // A clock that went back is not a new arrival.
    assert!(!came_within_range(Some(now + 1_000), now));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_contact_coming_within_range_is_told_once_while_the_internet_is_down() {
    let bench = bench().await;
    let told = arrivals(&bench.ada);
    bench.ada.path.set_in_range_notices(true).unwrap();
    bench.ada.relays_gone();
    let sent_before = bench.ada.path.transmissions().len();

    // Bea's radio is heard for the first time: Ada is told, with their direct chat.
    bench.bea_radio.advertise();
    until("told", || !told.lock().unwrap().is_empty()).await;
    assert_eq!(
        *told.lock().unwrap(),
        vec![InRange {
            contact: BEA.to_owned(),
            chat_id: Some(CHAT.to_owned()),
        }]
    );

    // Nothing went on the air for it.
    assert_eq!(bench.ada.path.transmissions().len(), sent_before);

    // Heard again while in range, by an announcement and by a confirmation: not told again.
    bea_heard(&bench).await;
    let at = bench
        .ada
        .path
        .store()
        .last_heard(bench.bea_radio.public_key());
    tokio::time::sleep(Duration::from_millis(5)).await;
    bench.bea.relays_gone();
    let (id, went) = bench.ada.send(CHAT, "hi").await;
    assert_eq!(went, SendPath::Radio);
    until("confirmed", || confirmed(&bench.ada, &id)).await;
    until("heard again", || {
        bench
            .ada
            .path
            .store()
            .last_heard(bench.bea_radio.public_key())
            > at
    })
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(told.lock().unwrap().len(), 1, "once per arrival");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_contact_coming_within_range_while_the_internet_is_up_is_not_told() {
    let bench = bench().await;
    let told = arrivals(&bench.ada);
    bench.ada.path.set_in_range_notices(true).unwrap();
    bench.ada.relays_up();

    bea_heard(&bench).await;
    assert!(told.lock().unwrap().is_empty(), "the internet is up");

    // The internet goes while Bea stays in range: that is no arrival either.
    bench.ada.relays_gone();
    bea_heard(&bench).await;
    assert!(told.lock().unwrap().is_empty(), "Bea was in range already");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_contact_coming_within_range_is_not_told_with_the_switch_off() {
    let bench = bench().await;
    let told = arrivals(&bench.ada);
    assert!(!bench.ada.path.store().in_range_notices(), "off by default");
    bench.ada.relays_gone();

    bea_heard(&bench).await;
    assert!(told.lock().unwrap().is_empty());

    let mut updates = bench.ada.path.updates();
    // Turned on: kept, and told to the screens.
    bench.ada.path.set_in_range_notices(true).unwrap();
    assert!(bench.ada.path.store().in_range_notices());
    let mut radio = false;
    while let Ok(update) = updates.try_recv() {
        radio |= update == RadioUpdate::Radio;
    }
    assert!(radio, "a `radio` update");
}

/// #1070: "Heard recently" tells the hops of the route the paired radio knows to the contact's radio, kept up to date as
/// the radio learns routes, and none while the radio is away.
#[tokio::test(flavor = "multi_thread")]
async fn a_contact_heard_recently_comes_with_the_hops_of_the_route() {
    let Bench {
        ada,
        ada_radio,
        bea_radio,
        mesh,
        ..
    } = bench().await;
    let hops = || {
        ada.path
            .heard_recently(now_ms())
            .first()
            .and_then(|heard| heard.hops)
    };
    async fn told(updates: &mut broadcast::Receiver<RadioUpdate>) {
        let told = tokio::time::timeout(DEADLINE, async {
            while updates.recv().await.unwrap() != RadioUpdate::Radio {}
        })
        .await;
        assert!(told.is_ok(), "a `radio` update");
    }
    // The radio reports its events in order: each change below is told once, after the one before it.
    let mut updates = ada.path.updates();
    bea_radio.advertise();
    told(&mut updates).await;
    assert_eq!(ada.path.heard_recently(now_ms()).len(), 1);
    // No route yet: messages flood.
    assert_eq!(hops(), None);

    // The radio learns a route of two hops: the front end is told, and reads it.
    mesh.set_route(ada_radio.public_key(), bea_radio.public_key(), Some(2));
    told(&mut updates).await;
    assert_eq!(hops(), Some(2));
    mesh.set_route(ada_radio.public_key(), bea_radio.public_key(), Some(0));
    assert_eq!(hops(), Some(0));
    told(&mut updates).await;

    // A route to a radio that isn't a contact's tells nobody.
    let stranger = mesh.radio("Someone else's radio");
    tokio::time::sleep(Duration::from_millis(100)).await;
    while updates.try_recv().is_ok() {}
    mesh.set_route(ada_radio.public_key(), stranger.public_key(), Some(1));
    tokio::time::sleep(Duration::from_millis(100)).await;
    while let Ok(update) = updates.try_recv() {
        assert_ne!(
            update,
            RadioUpdate::Radio,
            "a `radio` update for a stranger's route"
        );
    }

    // While the paired radio is away, the hops are unknown; when it was heard stays.
    ada_radio.disconnect().await.unwrap();
    until("hops gone", || hops().is_none()).await;
    assert_eq!(ada.path.heard_recently(now_ms()).len(), 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_contacts_radio_heard_is_heard_recently() {
    let Bench {
        ada,
        bea,
        bea_radio,
        mesh,
        ..
    } = bench().await;
    assert!(ada.path.heard_recently(now_ms()).is_empty());
    assert_eq!(ada.path.records().direct_contacts().await, 1);

    // Bea's radio announces itself: Ada's hears it, and the front end is told.
    let mut updates = ada.path.updates();
    bea_radio.advertise();
    until("Bea heard", || {
        !ada.path.heard_recently(now_ms()).is_empty()
    })
    .await;
    let heard = ada.path.heard_recently(now_ms());
    assert_eq!(heard.len(), 1);
    assert_eq!(heard[0].contact, BEA);
    assert!(heard[0].at_ms <= now_ms());
    let told = tokio::time::timeout(DEADLINE, async {
        loop {
            if updates.recv().await.unwrap() == RadioUpdate::Radio {
                break;
            }
        }
    })
    .await;
    assert!(told.is_ok(), "a `radio` update");

    // A radio that isn't a contact's is not kept.
    let stranger = mesh.radio("Someone else's radio");
    stranger.advertise();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(ada.path.store().last_heard(stranger.public_key()), None);

    // A day later it isn't recent any more.
    let later = now_ms() + HEARD_RECENTLY_MS + 1000;
    assert!(ada.path.heard_recently(later).is_empty());

    // Bea's radio confirms a message: also heard.
    let before = ada.path.store().last_heard(bea_radio.public_key()).unwrap();
    tokio::time::sleep(Duration::from_millis(5)).await;
    ada.relays_gone();
    bea.relays_gone();
    let (id, went) = ada.send(CHAT, "hi").await;
    assert_eq!(went, SendPath::Radio);
    until("confirmed", || confirmed(&ada, &id)).await;
    until("heard again", || {
        ada.path
            .store()
            .last_heard(bea_radio.public_key())
            .is_some_and(|at| at > before)
    })
    .await;
}

// Checking and setting the radio's settings (#486).

/// MeshCore's EU/UK (Deprecated) preset: legal in Denmark's 869.4–869.65 MHz band.
const EU_WIDE: RadioSettings = RadioSettings {
    frequency_mhz: 869.525,
    bandwidth_khz: 250.0,
    spreading_factor: 11,
    coding_rate: 5,
    tx_power_dbm: 22,
};
/// 869.9 MHz at 22 dBm: outside Denmark's legal limits, where that band allows 25 mW (13.97 dBm).
const UPPER_AT_22: RadioSettings = RadioSettings {
    frequency_mhz: 869.9,
    ..MOCK_SETTINGS
};
const CAI_CHAT: &str = "c2c2";

fn own_freq(side: &Side, chat: &str) -> Option<u32> {
    side.path
        .records()
        .own_record(chat, Mesh::MeshCore)
        .map(|own| own.record.freq)
}

#[tokio::test(flavor = "multi_thread")]
async fn the_settings_are_checked_against_the_law_and_the_contacts_records_and_nothing_is_applied()
{
    use crate::radio::settings::{Legal, PowerChoice, Why};

    // Ada has direct chats with Bea and Cai, whose radios are on EU/UK (Deprecated); hers is on 869.9 MHz at 22 dBm.
    let world = world_of(vec![(CHAT, direct(ADA, BEA)), (CAI_CHAT, direct(ADA, CAI))]);
    let mesh = MockMesh::new();
    let ada = Side::new(ADA, &world);
    let bea = Side::new(BEA, &world);
    let cai = Side::new(CAI, &world);
    assert_eq!(ada.path.check_settings(Some("DK")), None, "no radio yet");
    let ada_radio = mesh.radio_with("Ada's radio", UPPER_AT_22);
    ada.path.attach_radio(Arc::new(ada_radio)).await.unwrap();
    let ada_key = ada.path.radio().unwrap().0.public_key;
    bea.path
        .attach_radio(Arc::new(mesh.radio_with("Bea's radio", EU_WIDE)))
        .await
        .unwrap();
    cai.path
        .attach_radio(Arc::new(mesh.radio_with("Cai's radio", EU_WIDE)))
        .await
        .unwrap();
    for _ in 0..2 {
        for side in [&ada, &bea, &cai] {
            side.path.records().refresh().await;
        }
    }

    let checked = ada.path.check_settings(Some("DK")).unwrap();
    assert_eq!(checked.current, UPPER_AT_22);
    assert_eq!(
        checked.legal,
        Legal::AbovePower {
            band: "869.7–870 MHz".to_owned(),
            max_power_dbm: 13.97
        }
    );
    let suggestion = checked.suggestion.unwrap();
    assert_eq!(
        suggestion.why,
        Why::Contacts {
            using: 2,
            with_radio: 2
        }
    );
    assert_eq!(suggestion.preset_name, None);
    // Ada's own power: EU_WIDE's band allows 26.98 dBm.
    assert_eq!(suggestion.settings, EU_WIDE);
    assert_eq!(suggestion.power, PowerChoice::Kept);
    assert!(suggestion.changes);

    // No country: flagged as unknown, nothing suggested.
    let unknown = ada.path.check_settings(None).unwrap();
    assert_eq!(unknown.legal, Legal::Unknown);
    assert_eq!(unknown.suggestion, None);

    // Checking changed nothing on the radio.
    assert_eq!(mesh.settings(&ada_key), Some((UPPER_AT_22, 0)));
}

#[tokio::test(flavor = "multi_thread")]
async fn applying_sets_the_radio_reads_it_back_and_updates_the_records_and_the_pairing() {
    let Bench {
        ada,
        bea,
        mesh,
        ada_radio,
        ..
    } = bench().await;
    // Ada pairs her radio on a port, as the app does. Mock radios share their link: the one attached is let go first,
    // so that pairing doesn't close the link it opens.
    ada.path.detach_radio();
    let ports = MockPorts::new();
    ports.plug(RADIO_PORT, &ada_radio);
    ada.path.use_ports(Arc::new(ports));
    ada.path.pair_radio(RADIO_PORT).await.unwrap();
    let before = ada.path.records().own_record(CHAT, Mesh::MeshCore).unwrap();
    assert_eq!(before.record.freq, 869_618);
    assert_eq!(
        bea.path
            .store()
            .contact_record(CHAT, Mesh::MeshCore)
            .unwrap()
            .freq,
        869_618
    );
    let mut updates = ada.path.updates();

    let wanted = RadioSettings {
        tx_power_dbm: 14,
        ..EU_WIDE
    };
    assert_eq!(
        ada.path.apply_settings(Some("dk"), wanted).await,
        ApplyOutcome::Applied(wanted)
    );
    // The radio has them, once.
    assert_eq!(mesh.settings(ada_radio.public_key()), Some((wanted, 1)));
    // The path, the pairing and the status show them.
    assert_eq!(ada.path.radio().unwrap().0.settings, wanted);
    let pairing = ada.path.store().pairing().unwrap();
    assert_eq!((pairing.radio.freq, pairing.radio.bw), (869_525, 250_000));
    assert_eq!(ada.path.status().radio.unwrap().radio.sf, 11);
    let mut told = false;
    while let Ok(update) = updates.try_recv() {
        told |= update == RadioUpdate::Radio;
    }
    assert!(told, "a `radio` update");

    // A new record in the direct chat, with a new key, as on pairing; Bea takes it.
    let after = ada.path.records().own_record(CHAT, Mesh::MeshCore).unwrap();
    assert_eq!((after.record.freq, after.record.sf), (869_525, 11));
    assert!(after.record.rkn > before.record.rkn);
    for _ in 0..2 {
        ada.path.records().refresh().await;
        bea.path.records().refresh().await;
    }
    let seen = bea
        .path
        .store()
        .contact_record(CHAT, Mesh::MeshCore)
        .unwrap();
    assert_eq!(
        (seen.freq, seen.bw, seen.sf, seen.cr),
        (869_525, 250_000, 11, 5)
    );
    // The transmit power isn't in a record.
    let json = seen.to_json();
    assert!(!json.contains("pow") && !json.contains("tx"), "{json}");
    // Now Ada and Bea are on different presets: Bea can't reach Ada by radio until she follows.
    ada.relays_gone();
    assert_eq!(
        ada.reach(CHAT).await,
        (Reach::Unreachable, Some(RadioIssue::OtherPreset))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failed_apply_says_so_and_leaves_the_record_as_it_was() {
    let Bench {
        ada,
        mesh,
        ada_radio,
        ..
    } = bench().await;
    let key = ada_radio.public_key().to_owned();
    let record = || ada.path.records().own_record(CHAT, Mesh::MeshCore).unwrap();
    let before = record();
    let wanted = RadioSettings {
        tx_power_dbm: 14,
        ..EU_WIDE
    };

    // Outside the legal limits, or without a country to check against: nothing reaches the radio.
    assert_eq!(
        ada.path.apply_settings(Some("DK"), UPPER_AT_22).await,
        ApplyOutcome::NotAllowed
    );
    assert_eq!(
        ada.path.apply_settings(None, wanted).await,
        ApplyOutcome::NotAllowed
    );
    assert_eq!(
        ada.path.apply_settings(Some("JP"), wanted).await,
        ApplyOutcome::NotAllowed
    );
    assert_eq!(mesh.settings(&key), Some((MOCK_SETTINGS, 0)));

    // The radio refuses.
    mesh.on_settings(&key, SettingsAnswer::Refuse);
    assert_eq!(
        ada.path.apply_settings(Some("DK"), wanted).await,
        ApplyOutcome::Failed(ApplyProblem::Refused)
    );
    // It says yes and keeps its own: what was read back.
    mesh.on_settings(&key, SettingsAnswer::Ignore);
    assert_eq!(
        ada.path.apply_settings(Some("DK"), wanted).await,
        ApplyOutcome::NotTaken(MOCK_SETTINGS)
    );
    for _ in 0..2 {
        ada.path.records().refresh().await;
    }
    assert_eq!(record(), before);
    assert_eq!(own_freq(&ada, CHAT), Some(869_618));
    assert_eq!(ada.path.radio().unwrap().0.settings, MOCK_SETTINGS);

    // Without a radio: nothing.
    ada.path.detach_radio();
    mesh.on_settings(&key, SettingsAnswer::Take);
    assert_eq!(
        ada.path.apply_settings(Some("DK"), wanted).await,
        ApplyOutcome::NoRadio
    );
    assert_eq!(mesh.settings(&key), Some((MOCK_SETTINGS, 2)));
}
