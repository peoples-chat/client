// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#509). White Noise has no radio.
//! The radio's channels: reading them, receiving, keeping and bounding their messages, and sending within the hour's
//! airtime, with mock radios on a mock mesh; and the MeshCore adapter's channel commands against fake MeshCore radios.

use std::sync::Mutex;

use marmot_account::AccountSummary;
use peoples_chat_fake_radio::{
    Channel, Config as FakeConfig, FakeRadio, OnAir, PUBLIC_CHANNEL_KEY, link as link_fakes,
};
use zeroize::Zeroizing;

use super::*;
use crate::radio::airtime::{channel_airtime, meshcore_text_bytes, time_on_air};
use crate::radio::fake_state::{FakeState, World};
use crate::radio::{
    CHANNEL_HISTORY, MAX_TEXT_BYTES, MOCK_SETTINGS, MeshCoreRadio, MockMesh, MockRadio,
    PUBLIC_CHANNEL, Transmission,
};

const ADA: &str = "aaaa000000000000000000000000000000000000000000000000000000000000";
const BEA: &str = "bbbb000000000000000000000000000000000000000000000000000000000000";
const DEADLINE: Duration = Duration::from_secs(10);
/// MeshCore's `SET_CHANNEL`, which the app never sends.
const SET_CHANNEL: u8 = 32;
const GET_CHANNEL: u8 = 31;
const SEND_CHANNEL_TXT_MSG: u8 = 3;

fn summary(account: &str) -> AccountSummary {
    AccountSummary {
        label: account.to_owned(),
        account_id_hex: account.to_owned(),
        local_signing: true,
        external_signing: false,
        signed_out: false,
        unlinked: false,
    }
}

/// An account's radio path over the store in `folder`, with no chats.
fn path_in(account: &str, folder: &std::path::Path) -> Arc<RadioPath> {
    let store = RadioStore::open(folder, &summary(account), &Zeroizing::new([9; 32]));
    let world = Arc::new(Mutex::new(World::default()));
    let state = Arc::new(FakeState::new(account, &world));
    let records = Arc::new(RadioRecords::new(state, Arc::new(store)));
    RadioPath::new(records, Arc::new(|_, _| false))
}

struct Side {
    folder: tempfile::TempDir,
    path: Arc<RadioPath>,
    radio: Arc<MockRadio>,
}

async fn side(account: &str, mesh: &MockMesh, name: &str) -> Side {
    let folder = tempfile::tempdir().unwrap();
    let path = path_in(account, folder.path());
    let radio = Arc::new(mesh.radio(name));
    path.attach_radio(radio.clone()).await.unwrap();
    Side {
        folder,
        path,
        radio,
    }
}

/// Waits until the channel `channel` of `side` holds `count` messages.
async fn kept(side: &Side, channel: u8, count: usize) -> Vec<ChannelMessage> {
    tokio::time::timeout(DEADLINE, async {
        loop {
            let messages = side.path.channel_messages(channel);
            if messages.len() >= count {
                return messages;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("the channel's messages in time")
}

fn received(channel: u8, text: &str, at: u64) -> ChannelMessage {
    ChannelMessage {
        channel,
        sender: Some("Cai".to_owned()),
        text: text.to_owned(),
        sent_at: at,
        kept_at: at,
        outgoing: false,
        hops: Some(1),
        snr_quarter_db: Some(30),
    }
}

#[tokio::test]
async fn the_channels_are_read_from_the_radio_and_left_as_they_are() {
    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    // A radio comes with MeshCore's Public channel in slot 0.
    assert_eq!(
        ada.path.channels().await.unwrap(),
        vec![RadioChannel {
            index: 0,
            name: PUBLIC_CHANNEL.to_owned()
        }]
    );

    // Channels set up with another app, read on the next link.
    let bea = side(BEA, &mesh, "Bea").await;
    mesh.set_channels(
        bea.radio.public_key(),
        &[(0, PUBLIC_CHANNEL), (3, "Hikers")],
    );
    bea.path.attach_radio(bea.radio.clone()).await.unwrap();
    let channels = bea.path.channels().await.unwrap();
    assert_eq!(
        channels
            .iter()
            .map(|channel| (channel.index, channel.name.as_str()))
            .collect::<Vec<_>>(),
        vec![(0, PUBLIC_CHANNEL), (3, "Hikers")]
    );
}

#[tokio::test]
async fn without_a_connected_radio_there_are_no_channels_to_read_or_send_to() {
    let folder = tempfile::tempdir().unwrap();
    let path = path_in(ADA, folder.path());
    assert_eq!(path.channels().await, Err(RadioChannelProblem::NoRadio));
    assert_eq!(
        path.send_channel(0, "hello").await,
        Err(RadioChannelProblem::NoRadio)
    );
    assert!(path.channel_messages(0).is_empty());

    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    ada.radio.disconnect().await.unwrap();
    tokio::time::timeout(DEADLINE, async {
        while ada.path.radio().is_some_and(|(_, connected)| connected) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(
        ada.path.send_channel(0, "hello").await,
        Err(RadioChannelProblem::NoRadio)
    );
    assert!(mesh.channel_sent(ada.radio.public_key()).is_empty());
}

#[tokio::test]
async fn a_channel_message_is_received_and_kept_by_its_channel_with_the_sender_the_radio_gives() {
    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    let bea = side(BEA, &mesh, "Bea").await;
    // Bea has Public in another slot, and a channel Ada doesn't have.
    mesh.set_channels(
        bea.radio.public_key(),
        &[(1, "Hikers"), (2, PUBLIC_CHANNEL)],
    );
    let mut updates = bea.path.updates();

    ada.path.send_channel(0, "anyone out there?").await.unwrap();

    let [message] = kept(&bea, 2, 1).await.try_into().unwrap();
    assert_eq!(message.channel, 2);
    assert_eq!(message.sender.as_deref(), Some("Ada"));
    assert_eq!(message.text, "anyone out there?");
    assert!(!message.outgoing);
    assert_eq!(message.hops, Some(0));
    assert_eq!(message.snr_quarter_db, Some(38));
    assert!(message.sent_at > 0 && message.kept_at >= message.sent_at);
    assert!(bea.path.channel_messages(1).is_empty());
    assert!(bea.path.channel_messages(0).is_empty());
    // The screens are told which channel of which radio.
    let told = tokio::time::timeout(DEADLINE, async {
        loop {
            if let RadioUpdate::Channel { radio, channel } = updates.recv().await.unwrap() {
                return (radio, channel);
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(told, (bea.radio.public_key().to_owned(), 2));
    // Received, Bea's radio sent nothing.
    assert!(bea.path.transmissions().is_empty());
}

#[tokio::test]
async fn channel_messages_are_kept_in_the_store_and_outlast_a_restart() {
    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    let bea = side(BEA, &mesh, "Bea").await;
    ada.path
        .send_channel(0, "plain channel text")
        .await
        .unwrap();
    kept(&bea, 0, 1).await;

    // The app starts again: the store in the account's folder still has it, before any radio is attached.
    let store = RadioStore::open(bea.folder.path(), &summary(BEA), &Zeroizing::new([9; 32]));
    let messages = store.channel_messages(bea.radio.public_key(), 0);
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].text, "plain channel text");
    // The file holds no channel text in the clear.
    let file = std::fs::read(store.path()).unwrap();
    let text = b"plain channel text";
    assert!(!file.windows(text.len()).any(|window| window == text));
}

#[test]
fn the_store_keeps_the_last_500_messages_of_each_channel() {
    let folder = tempfile::tempdir().unwrap();
    let store = RadioStore::open(folder.path(), &summary(ADA), &Zeroizing::new([9; 32]));
    for at in 0..(CHANNEL_HISTORY as u64 + 5) {
        store
            .add_channel_message(ADA, received(0, &format!("m{at}"), at))
            .unwrap();
    }
    for at in 0..3 {
        store
            .add_channel_message(ADA, received(1, &format!("other {at}"), at))
            .unwrap();
    }
    // Another radio's channel 0 is a channel of its own.
    store
        .add_channel_message(BEA, received(0, "elsewhere", 1))
        .unwrap();

    let first = store.channel_messages(ADA, 0);
    assert_eq!(first.len(), CHANNEL_HISTORY);
    assert_eq!(CHANNEL_HISTORY, 500);
    // The oldest five went; the rest stay oldest first.
    assert_eq!(first[0].text, "m5");
    assert_eq!(first[CHANNEL_HISTORY - 1].text, "m504");
    assert_eq!(store.channel_messages(ADA, 1).len(), 3);
    assert_eq!(store.channel_messages(BEA, 0).len(), 1);
    // A radio's key in capitals names the same radio.
    assert_eq!(
        store.channel_messages(&ADA.to_ascii_uppercase(), 1).len(),
        3
    );
    // And so it is after a restart.
    let again = RadioStore::open(folder.path(), &summary(ADA), &Zeroizing::new([9; 32]));
    assert_eq!(again.channel_messages(ADA, 0), first);
}

#[tokio::test]
async fn a_sent_channel_message_is_logged_with_its_airtime_and_kept() {
    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    let mut updates = ada.path.updates();

    let sent = ada.path.send_channel(0, "hi all").await.unwrap();

    assert!(sent.outgoing);
    assert_eq!(sent.sender.as_deref(), Some("Ada"));
    assert_eq!(sent.text, "hi all");
    assert_eq!(
        mesh.channel_sent(ada.radio.public_key()),
        vec![(0, "hi all".to_owned())]
    );
    assert_eq!(ada.path.channel_messages(0), vec![sent]);
    let [transmission]: [Transmission; 1] = ada.path.transmissions().try_into().unwrap();
    assert_eq!(transmission.reason, TransmissionReason::Channel);
    let (bytes, airtime) = channel_airtime(&MOCK_SETTINGS, "Ada".len(), "hi all".len());
    assert_eq!(transmission.bytes, bytes);
    assert_eq!(
        transmission.airtime_ms,
        u64::try_from(airtime.as_millis()).unwrap()
    );
    // It counts in the hour's airtime as a direct message does.
    assert_eq!(
        ada.path.store().airtime_used(now_ms()).0,
        transmission.airtime_ms
    );
    let mut channel_told = false;
    while let Ok(update) = updates.try_recv() {
        channel_told |= update
            == RadioUpdate::Channel {
                radio: ada.radio.public_key().to_owned(),
                channel: 0,
            };
    }
    assert!(channel_told);
}

#[tokio::test]
async fn a_channel_message_is_not_sent_past_the_hours_airtime() {
    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    let bea = side(BEA, &mesh, "Bea").await;
    let (_, airtime) = channel_airtime(&MOCK_SETTINGS, "Ada".len(), "hello".len());
    // Direct messages used the hour but for a little less than this one takes.
    let direct = time_on_air(&MOCK_SETTINGS, meshcore_text_bytes(160));
    ada.path
        .set_hourly_airtime(direct + airtime - Duration::from_millis(1));
    ada.path
        .store()
        .log_transmission(
            Transmission {
                at: now_ms(),
                bytes: meshcore_text_bytes(160),
                airtime_ms: u64::try_from(direct.as_millis()).unwrap(),
                reason: TransmissionReason::Message,
            },
            now_ms(),
        )
        .unwrap();

    assert_eq!(
        ada.path.send_channel(0, "hello").await,
        Err(RadioChannelProblem::AirtimeUsed)
    );
    assert!(mesh.channel_sent(ada.radio.public_key()).is_empty());
    assert!(ada.path.channel_messages(0).is_empty());
    assert_eq!(ada.path.transmissions().len(), 1);

    // With room for it, it goes.
    ada.path.set_hourly_airtime(direct + airtime);
    ada.path.send_channel(0, "hello").await.unwrap();
    kept(&bea, 0, 1).await;
}

#[tokio::test]
async fn what_a_channel_message_cant_carry_is_refused_before_the_radio_sends() {
    let mesh = MockMesh::new();
    let ada = side(ADA, &mesh, "Ada").await;
    assert_eq!(
        ada.path.send_channel(4, "hello").await,
        Err(RadioChannelProblem::UnknownChannel)
    );
    assert_eq!(
        ada.path.send_channel(0, "  ").await,
        Err(RadioChannelProblem::Empty)
    );
    assert_eq!(
        ada.path.send_channel(0, "a\0b").await,
        Err(RadioChannelProblem::InvalidText)
    );
    // "Ada: " goes in front: 155 bytes of text fill the message, 156 don't.
    let limit = MAX_TEXT_BYTES - "Ada: ".len();
    assert_eq!(
        ada.path.send_channel(0, &"x".repeat(limit + 1)).await,
        Err(RadioChannelProblem::TooLong)
    );
    assert!(mesh.channel_sent(ada.radio.public_key()).is_empty());
    assert!(ada.path.transmissions().is_empty());
    ada.path.send_channel(0, &"x".repeat(limit)).await.unwrap();
}

/// Two fake MeshCore radios in range, each reached as the app reaches a radio over TCP.
async fn fake_pair() -> (FakeRadio, FakeRadio, MeshCoreRadio, MeshCoreRadio) {
    let config = |name: &str| FakeConfig {
        name: name.to_owned(),
        max_channels: 8,
        ..FakeConfig::default()
    };
    let ada = FakeRadio::start(config("Ada")).await.unwrap();
    let bea = FakeRadio::start(config("Bea")).await.unwrap();
    link_fakes(&ada, &bea).unwrap();
    let hikers = Channel {
        name: "Hikers".to_owned(),
        secret: [7; 16],
    };
    bea.set_channel(1, Some(hikers.clone()));
    // Bea keeps Public in slot 3, Ada in slot 0.
    bea.set_channel(0, None);
    bea.set_channel(
        3,
        Some(Channel {
            name: "Public".to_owned(),
            secret: PUBLIC_CHANNEL_KEY,
        }),
    );
    ada.set_channel(5, Some(hikers));
    let ada_radio = MeshCoreRadio::connect_tcp("127.0.0.1", ada.addr().port())
        .await
        .unwrap();
    let bea_radio = MeshCoreRadio::connect_tcp("127.0.0.1", bea.addr().port())
        .await
        .unwrap();
    (ada, bea, ada_radio, bea_radio)
}

#[tokio::test]
async fn a_meshcore_radio_lists_its_channels_without_changing_them() {
    let (ada, bea, ada_radio, bea_radio) = fake_pair().await;
    let names = |channels: Vec<RadioChannel>| {
        channels
            .into_iter()
            .map(|channel| (channel.index, channel.name))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        names(ada_radio.channels().await.unwrap()),
        vec![(0, "Public".to_owned()), (5, "Hikers".to_owned())]
    );
    assert_eq!(
        names(bea_radio.channels().await.unwrap()),
        vec![(1, "Hikers".to_owned()), (3, "Public".to_owned())]
    );
    // Each of the radio's 8 slots read once; none written, nothing on the air.
    let commands = ada.commands();
    assert_eq!(
        commands
            .iter()
            .filter(|command| command[0] == GET_CHANNEL)
            .count(),
        8
    );
    assert!(!commands.iter().any(|command| command[0] == SET_CHANNEL));
    assert!(ada.on_air().is_empty());
    assert_eq!(bea.channels().len(), 2);
}

#[tokio::test]
async fn a_meshcore_radio_sends_to_a_channel_and_hears_others_on_it() {
    let (ada, _bea, ada_radio, bea_radio) = fake_pair().await;
    let mut events = bea_radio.events();

    ada_radio
        .send_channel_text(0, "hello public")
        .await
        .unwrap();
    ada_radio
        .send_channel_text(5, "hello hikers")
        .await
        .unwrap();

    let mut heard = Vec::new();
    tokio::time::timeout(DEADLINE, async {
        while heard.len() < 2 {
            if let RadioEvent::ChannelTextReceived {
                channel,
                text,
                sent_at,
                hops,
                snr,
            } = events.recv().await.unwrap()
            {
                assert!(sent_at > 0);
                assert_eq!(hops, Some(0));
                assert_eq!(snr, Some(7.25));
                heard.push((channel, text));
            }
        }
    })
    .await
    .expect("both channel messages in time");
    // On Bea's own slots, with Ada's name in front, as MeshCore sends them.
    assert_eq!(
        heard,
        vec![
            (3, "Ada: hello public".to_owned()),
            (1, "Ada: hello hikers".to_owned())
        ]
    );
    assert_eq!(ada.on_air(), vec![OnAir::Channel, OnAir::Channel]);
    let sends = ada
        .commands()
        .into_iter()
        .filter(|command| command[0] == SEND_CHANNEL_TXT_MSG)
        .collect::<Vec<_>>();
    // Plain text, the slot, the time, the text.
    assert_eq!(sends.len(), 2);
    assert_eq!(&sends[0][1..3], &[0, 0]);
    assert_eq!(&sends[0][7..], b"hello public");

    // A slot the radio doesn't have is refused as such, and nothing goes on the air.
    assert!(matches!(
        ada_radio.send_channel_text(2, "nobody").await,
        Err(RadioError::UnknownChannel(2))
    ));
    assert_eq!(ada.on_air().len(), 2);
}

#[test]
fn a_channel_text_names_its_sender_in_front() {
    assert_eq!(channel_sender("Ada: hi: there"), (Some("Ada"), "hi: there"));
    assert_eq!(channel_sender("no sender"), (None, "no sender"));
    assert_eq!(channel_sender(": empty name"), (None, ": empty name"));
    assert_eq!(channel_text_limit("Ada"), MAX_TEXT_BYTES - 5);
}
