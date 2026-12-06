// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/radio_chat.rs and core/tests/radio.rs (packets
// between two accounts over mock radios). Brian allowed taking the radio code from main (2026-12-03). White Noise has no
// radio.
//! Packets of format v0 between two accounts, each with its radio store in its account's folder: sealed with a counter
//! the store kept, carried by mock radios and by fake MeshCore companion radios over TCP, and taken through the inbox.
//! The keys go from one store to the other by hand here; the chat's state carries them in P15. No hardware.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use marmot_account::AccountHome;
use peoples_chat_fake_radio::{Config, pair};
use peoples_chat_lib::radio::format::{self, MAX_RADIO_TEXT_BYTES};
use peoples_chat_lib::radio::{
    Arrival, ContactKey, MAX_TEXT_BYTES, Mesh, MeshCoreRadio, MockMesh, Radio, RadioError,
    RadioEvent, RadioInbox, RadioStore, ReceiveError, Refusal, receive_text_message,
};
use tempfile::TempDir;

use crate::next_event;

const CHAT: &str = "chat-ada-bea";

/// An account on a device of its own: its folder, its radio store and its inbox.
struct Side {
    root: TempDir,
    home: AccountHome,
    label: &'static str,
    /// The account's public key, in hex.
    account: String,
    store: RadioStore,
    inbox: RadioInbox,
}

impl Side {
    fn new(label: &'static str) -> Self {
        let root = tempfile::tempdir().unwrap();
        let home = AccountHome::open(root.path());
        let account = home.create_account(label).unwrap().account_id_hex;
        let store = RadioStore::open_for_account(&home, label).unwrap();
        Self {
            root,
            home,
            label,
            account,
            store,
            inbox: RadioInbox::default(),
        }
    }

    /// The app started again: the store read back from the account's folder, and the inbox's windows from it.
    fn restart(&mut self) {
        self.store = RadioStore::open_for_account(&self.home, self.label).unwrap();
        self.inbox = RadioInbox::default();
        let chats = self.store.chat_keys(Mesh::MeshCore, now_ms());
        self.inbox.restore(&chats, &self.store.messages());
    }

    /// A text message carrying `text`, sealed with the next counter of this account's key for the chat.
    fn seal(&self, text: &str, sent_at: u32) -> String {
        let sending = self
            .store
            .take_counter(CHAT, Mesh::MeshCore)
            .unwrap()
            .unwrap();
        format::to_text_message(&format::seal_text(
            &sending.key,
            sending.number,
            sending.counter,
            sent_at,
            text,
        ))
    }

    fn receive(
        &mut self,
        text_message: &str,
        known_by_mdk: &[String],
    ) -> Result<String, ReceiveError> {
        self.receive_as(text_message, known_by_mdk, Arrival::default(), now_ms())
    }

    fn receive_as(
        &mut self,
        text_message: &str,
        known_by_mdk: &[String],
        arrival: Arrival,
        now_ms: u64,
    ) -> Result<String, ReceiveError> {
        receive_text_message(
            &mut self.inbox,
            &self.store,
            Mesh::MeshCore,
            text_message,
            Some(CHAT),
            arrival,
            |_, id| known_by_mdk.iter().any(|known| known == id),
            now_ms,
        )
        .map(|received| received.message_id)
    }
}

/// Each makes a key for the chat, the chat's state has it, and the other keeps it as the contact's, as P15 will do.
fn introduce(ada: &Side, bea: &Side) {
    for (from, to) in [(ada, bea), (bea, ada)] {
        let own = from
            .store
            .new_own_key(CHAT, Mesh::MeshCore, now_ms())
            .unwrap();
        from.store
            .set_published(CHAT, Mesh::MeshCore, own.number)
            .unwrap();
        let key = ContactKey {
            key: own.key,
            number: own.number,
            made_at: own.made_at,
        };
        to.store
            .set_contact_key(CHAT, &from.account, Mesh::MeshCore, Some(key), now_ms())
            .unwrap();
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

fn now_s() -> u32 {
    (now_ms() / 1000) as u32
}

/// The text of the next message `events` brings.
async fn next_text(events: &mut tokio::sync::broadcast::Receiver<RadioEvent>) -> String {
    match next_event(events).await {
        RadioEvent::TextReceived { text, .. } => text,
        other => panic!("expected a message, got {other:?}"),
    }
}

fn refusal(result: Result<String, ReceiveError>) -> Refusal {
    match result {
        Err(ReceiveError::Refused(refusal)) => refusal,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn a_packet_crosses_mock_radios_once_and_is_kept_in_the_receivers_store() {
    let mut ada = Side::new("ada");
    let mut bea = Side::new("bea");
    introduce(&ada, &bea);
    let mesh = MockMesh::new();
    let ada_radio = mesh.radio("Ada");
    let bea_radio = mesh.radio("Bea");
    let mut bea_events = bea_radio.events();

    let sent_at = now_s();
    let packet = ada.seal("Storm tonight", sent_at);
    ada_radio
        .send_text(bea_radio.public_key(), &packet)
        .await
        .unwrap();
    let arrived = next_text(&mut bea_events).await;
    assert_eq!(arrived, packet);

    // Authentic, new to the window, and not known: kept, with the id MDK gives the message and its relay copy.
    let id = bea.receive(&arrived, &[]).unwrap();
    assert_eq!(
        id,
        format::message_id(&ada.account, sent_at, "Storm tonight")
    );
    let kept = bea.store.message(&id).unwrap();
    assert_eq!(
        (kept.chat_id.as_str(), kept.sender.as_str()),
        (CHAT, ada.account.as_str())
    );
    assert_eq!(kept.text.as_deref(), Some("Storm tonight"));
    assert_eq!(kept.sent_at, u64::from(sent_at) * 1000);
    assert!(!kept.outgoing);

    // The same packet again, as a mesh that repeats it or someone who recorded it: refused by the replay window.
    ada_radio
        .send_text(bea_radio.public_key(), &packet)
        .await
        .unwrap();
    let again = next_text(&mut bea_events).await;
    assert_eq!(refusal(bea.receive(&again, &[])), Refusal::Replayed);
    assert_eq!(bea.store.messages().len(), 1);

    // Its text never lies in the account's folder in the clear.
    let file = std::fs::read(bea.store.path()).unwrap();
    assert!(bea.store.path().starts_with(bea.root.path()));
    assert!(!String::from_utf8_lossy(&file).contains("Storm"));

    // After a restart: the window comes back from the store, and the packet is still refused; with a fresh window, its
    // id catches it.
    bea.restart();
    assert_eq!(
        bea.store.message(&id).unwrap().text.as_deref(),
        Some("Storm tonight")
    );
    assert_eq!(refusal(bea.receive(&packet, &[])), Refusal::Replayed);
    bea.inbox = RadioInbox::default();
    assert_eq!(refusal(bea.receive(&packet, &[])), Refusal::Duplicate);

    // And back, with Bea's own key and counter.
    let mut ada_events = ada_radio.events();
    let reply = bea.seal("Coming at three", now_s());
    bea_radio
        .send_text(ada_radio.public_key(), &reply)
        .await
        .unwrap();
    let arrived = next_text(&mut ada_events).await;
    let id = ada.receive(&arrived, &[]).unwrap();
    assert_eq!(ada.store.message(&id).unwrap().sender, bea.account);
}

#[tokio::test]
async fn forgeries_reflections_strangers_and_relay_copies_are_refused() {
    let ada = Side::new("ada");
    let mut bea = Side::new("bea");
    introduce(&ada, &bea);

    // A changed byte anywhere: not authentic, and it doesn't use up the counter.
    let packet = ada.seal("Hello Bea", now_s());
    let mut bytes = format::from_text_message(&packet).unwrap();
    let last = bytes.len() - 1;
    bytes[last] ^= 1;
    let forged = format::to_text_message(&bytes);
    assert_eq!(refusal(bea.receive(&forged, &[])), Refusal::NotAuthentic);
    assert!(bea.store.messages().is_empty());
    assert!(bea.receive(&packet, &[]).is_ok());

    // Bea's own packet, reflected back to her, doesn't open: she never takes her own key as Ada's.
    let own = bea.seal("Hi Ada", now_s());
    assert_eq!(refusal(bea.receive(&own, &[])), Refusal::NotAuthentic);

    // A text from a stock MeshCore app is not a packet.
    assert_eq!(
        refusal(bea.receive("Anyone out there?", &[])),
        Refusal::Malformed(format::PacketError::NotAPacket)
    );

    // Someone outside the chat, with a key of their own.
    let cai = Side::new("cai");
    let stranger = cai
        .store
        .new_own_key(CHAT, Mesh::MeshCore, now_ms())
        .unwrap();
    cai.store
        .set_published(CHAT, Mesh::MeshCore, stranger.number)
        .unwrap();
    let from_cai = cai.seal("Let me in", now_s());
    assert!(matches!(
        refusal(bea.receive(&from_cai, &[])),
        Refusal::NotAuthentic | Refusal::UnknownKey
    ));

    // The relay copy came first: MDK has the id and the text. The radio copy is kept without its text, for when and how
    // it came by radio (#1081), and nothing of it is a row of its own.
    let sent_at = now_s();
    let later = ada.seal("By relay first", sent_at);
    let id = format::message_id(&ada.account, sent_at, "By relay first");
    let arrival = Arrival {
        hops: Some(1),
        snr_quarter_db: Some(12),
    };
    let at = now_ms();
    assert_eq!(
        bea.receive_as(&later, std::slice::from_ref(&id), arrival, at)
            .unwrap(),
        id
    );
    let kept = bea.store.message(&id).unwrap();
    assert_eq!(kept.text, None);
    assert_eq!(
        (kept.kept_at, kept.hops, kept.snr_quarter_db),
        (at, Some(1), Some(12))
    );
    assert_eq!(bea.store.messages().len(), 2);
    // Once kept, its id refuses it again.
    bea.inbox = RadioInbox::default();
    assert_eq!(refusal(bea.receive(&later, &[id])), Refusal::Duplicate);
}

#[tokio::test]
async fn a_received_packet_keeps_when_and_how_it_arrived() {
    let ada = Side::new("ada");
    let mut bea = Side::new("bea");
    introduce(&ada, &bea);
    let packet = ada.seal("Two repeaters away", now_s());
    let arrival = Arrival::new(Some(2), Some(9.5));
    let id = bea
        .receive_as(&packet, &[], arrival, 1_795_300_000_123)
        .unwrap();
    let kept = bea.store.message(&id).unwrap();
    assert_eq!(kept.text.as_deref(), Some("Two repeaters away"));
    assert_eq!(kept.kept_at, 1_795_300_000_123);
    assert_eq!((kept.hops, kept.snr_quarter_db), (Some(2), Some(38)));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_longest_packet_fills_one_meshcore_text_message_on_fake_radios() {
    let ada = Side::new("ada");
    let mut bea = Side::new("bea");
    introduce(&ada, &bea);
    let (ada_fake, bea_fake) = pair(Config::default(), Config::default()).await.unwrap();
    let ada_radio = MeshCoreRadio::connect_tcp("127.0.0.1", ada_fake.addr().port())
        .await
        .unwrap();
    let bea_radio = MeshCoreRadio::connect_tcp("127.0.0.1", bea_fake.addr().port())
        .await
        .unwrap();
    let mut bea_events = bea_radio.events();
    let bea_key = hex::encode(bea_fake.public_key());

    // 96 bytes of text make a packet of 120, and 160 characters: all a MeshCore text message holds.
    let longest = "ø".repeat(MAX_RADIO_TEXT_BYTES / 2);
    assert!(format::fits(&longest));
    let packet = ada.seal(&longest, now_s());
    assert_eq!(packet.len(), MAX_TEXT_BYTES);
    ada_radio.send_text(&bea_key, &packet).await.unwrap();
    let arrived = tokio::time::timeout(Duration::from_secs(10), next_text(&mut bea_events))
        .await
        .unwrap();
    let id = bea.receive(&arrived, &[]).unwrap();
    assert_eq!(bea.store.message(&id).unwrap().text, Some(longest.clone()));

    // One byte more doesn't fit, and the radio refuses it before anything goes on the air.
    let longer = format!("{longest}x");
    assert!(!format::fits(&longer));
    let packet = ada.seal(&longer, now_s());
    assert!(matches!(
        ada_radio.send_text(&bea_key, &packet).await,
        Err(RadioError::TooLong {
            max: MAX_TEXT_BYTES
        })
    ));
}
