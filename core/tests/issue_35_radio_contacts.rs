//! Issue #35: the core puts each contact's radio into the paired radio's contacts through the
//! companion protocol, and replaces the entry when the contact's record changes. The radios are
//! fake companion radios over TCP (#132). They are in range of each other and never announce
//! themselves, so every contact they hold is one the app wrote.

mod support;

use std::sync::Arc;

use async_trait::async_trait;
use meshcore_rs::MeshCore;
use meshcore_rs::events::Contact;
use peoples_chat_core::Core;
use peoples_chat_core::interface::{DeliveryState, Transport};
use peoples_chat_core::radio::{
    Mesh, MeshCoreRadio, Radio, RadioContact, RadioError, RadioEvent, RadioInfo, Sent,
};
use peoples_chat_fake_radio::{Config, FakeRadio, link, put_in_range};
use support::{Phone, TestRelay, make_contacts, until};
use tokio::sync::broadcast;

async fn fake(name: &str) -> FakeRadio {
    FakeRadio::start(Config {
        name: name.to_owned(),
        ..Config::default()
    })
    .await
    .unwrap()
}

async fn connect(fake: &FakeRadio) -> MeshCoreRadio {
    MeshCoreRadio::connect_tcp("127.0.0.1", fake.addr().port())
        .await
        .unwrap()
}

fn key(fake: &FakeRadio) -> String {
    hex::encode(fake.public_key())
}

/// The keys and names of the contacts a fake radio holds.
fn listed(fake: &FakeRadio) -> Vec<(String, String)> {
    fake.contacts()
        .into_iter()
        .map(|contact| (hex::encode(contact.public_key), contact.name))
        .collect()
}

async fn lists(what: &str, radio: &FakeRadio, expected: &[(&FakeRadio, &str)]) {
    let mut expected: Vec<(String, String)> = expected
        .iter()
        .map(|(contact, name)| (key(contact), (*name).to_owned()))
        .collect();
    expected.sort();
    until(what, || {
        let mut held = listed(radio);
        held.sort();
        (held == expected).then_some(())
    })
    .await;
}

/// A radio that goes by another name, as one renamed in the MeshCore app.
struct Renamed {
    radio: MeshCoreRadio,
    name: &'static str,
}

#[async_trait]
impl Radio for Renamed {
    fn mesh(&self) -> Mesh {
        self.radio.mesh()
    }

    async fn info(&self) -> Result<RadioInfo, RadioError> {
        let mut info = self.radio.info().await?;
        info.name = self.name.to_owned();
        Ok(info)
    }

    async fn contacts(&self) -> Result<Vec<RadioContact>, RadioError> {
        self.radio.contacts().await
    }

    async fn set_contact(&self, public_key: &str, name: &str) -> Result<(), RadioError> {
        self.radio.set_contact(public_key, name).await
    }

    async fn remove_contact(&self, public_key: &str) -> Result<(), RadioError> {
        self.radio.remove_contact(public_key).await
    }

    async fn send_text(&self, to: &str, text: &str) -> Result<Sent, RadioError> {
        self.radio.send_text(to, text).await
    }

    fn events(&self) -> broadcast::Receiver<RadioEvent> {
        self.radio.events()
    }

    async fn disconnect(&self) -> Result<(), RadioError> {
        self.radio.disconnect().await
    }
}

/// Two contacts, their phones and their chat. No radio yet.
struct Two {
    relay: TestRelay,
    ada_phone: Phone,
    _bea_phone: Phone,
    ada: Core,
    bea: Core,
    chat_id: String,
}

impl Two {
    async fn new(name: &str) -> Self {
        let relay = TestRelay::start().await;
        let ada_phone = Phone::new(&format!("{name}-ada"), &relay.url());
        let bea_phone = Phone::new(&format!("{name}-bea"), &relay.url());
        let ada = ada_phone.start().await;
        let bea = bea_phone.start().await;
        ada.create_account("Ada Lund").await.unwrap();
        bea.create_account("Bea Holm").await.unwrap();
        let chat_id = make_contacts(&ada, &bea).await;
        until("Bea's chat", || {
            bea.snapshot()
                .chats
                .iter()
                .any(|chat| chat.id == chat_id)
                .then_some(())
        })
        .await;
        Self {
            relay,
            ada_phone,
            _bea_phone: bea_phone,
            ada,
            bea,
            chat_id,
        }
    }

    async fn close(self) {
        self.ada.close().await.unwrap();
        self.bea.close().await.unwrap();
    }
}

async fn by_radio(from: &Core, to: &Core, chat_id: &str, text: &str) {
    from.set_force_radio(true).unwrap();
    let sent = from.send_message(chat_id, text).await.unwrap();
    assert_eq!(sent.transport, Transport::Radio, "{text}");
    until(text, || {
        to.snapshot()
            .chats
            .into_iter()
            .find(|chat| chat.id == chat_id)?
            .messages
            .into_iter()
            .find(|message| message.id == sent.id && message.transport == Transport::Radio)
    })
    .await;
    until("the confirmation", || {
        from.snapshot()
            .chats
            .into_iter()
            .find(|chat| chat.id == chat_id)?
            .messages
            .into_iter()
            .find(|message| {
                message.id == sent.id && message.delivery == Some(DeliveryState::Confirmed)
            })
    })
    .await;
}

/// "Done when": each radio lists the other as a contact with nobody doing anything but giving
/// their app a radio, and a message then passes each way.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_35_each_radio_lists_the_other_as_a_contact() {
    let _turn = support::take_turn().await;
    let two = Two::new("35-each").await;
    let ada_fake = fake("Ada's radio").await;
    let bea_fake = fake("Bea's radio").await;
    put_in_range(&ada_fake, &bea_fake);
    assert!(ada_fake.contacts().is_empty() && bea_fake.contacts().is_empty());

    two.ada
        .attach_radio(Arc::new(connect(&ada_fake).await))
        .await
        .unwrap();
    two.bea
        .attach_radio(Arc::new(connect(&bea_fake).await))
        .await
        .unwrap();

    lists("Ada's contacts", &ada_fake, &[(&bea_fake, "Bea's radio")]).await;
    lists("Bea's contacts", &bea_fake, &[(&ada_fake, "Ada's radio")]).await;
    for (radio, other) in [(&ada_fake, &bea_fake), (&bea_fake, &ada_fake)] {
        let contact = &radio.contacts()[0];
        // A person's radio, never heard, so that any advert of theirs counts as new.
        assert_eq!((contact.kind, contact.last_advert), (1, 0));
        // No route yet: the first message floods.
        assert_eq!(radio.route(&other.public_key()).unwrap().path_len, 0xff);
    }

    // A fake radio, as a real one, takes messages only from its contacts. From here on the
    // relay passes no messages, so what arrives came by radio.
    two.relay.block_messages();
    by_radio(&two.ada, &two.bea, &two.chat_id, "Storm tonight").await;
    by_radio(&two.bea, &two.ada, &two.chat_id, "Stay in").await;
    two.close().await;
}

/// A contact with another radio: the old entry goes and the new one comes, also when the app
/// was closed in between.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_35_another_radio_replaces_the_contacts_entry() {
    let _turn = support::take_turn().await;
    let two = Two::new("35-replace").await;
    let ada_fake = fake("Ada's radio").await;
    let first = fake("Bea's first radio").await;
    let second = fake("Bea's second radio").await;
    put_in_range(&ada_fake, &first);
    put_in_range(&ada_fake, &second);
    // Someone else the user added in another app. It stays.
    let stranger = fake("A neighbour").await;
    connect(&ada_fake)
        .await
        .set_contact(&key(&stranger), "A neighbour")
        .await
        .unwrap();

    two.ada
        .attach_radio(Arc::new(connect(&ada_fake).await))
        .await
        .unwrap();
    two.bea
        .attach_radio(Arc::new(connect(&first).await))
        .await
        .unwrap();
    lists(
        "the first radio",
        &ada_fake,
        &[(&stranger, "A neighbour"), (&first, "Bea's first radio")],
    )
    .await;

    two.ada.close().await.unwrap();
    two.bea
        .attach_radio(Arc::new(connect(&second).await))
        .await
        .unwrap();
    let ada = two.ada_phone.start().await;
    ada.attach_radio(Arc::new(connect(&ada_fake).await))
        .await
        .unwrap();
    lists(
        "the second radio",
        &ada_fake,
        &[(&stranger, "A neighbour"), (&second, "Bea's second radio")],
    )
    .await;
    lists("Ada on it", &second, &[(&ada_fake, "Ada's radio")]).await;
    ada.close().await.unwrap();
    two.bea.close().await.unwrap();
}

/// The same radio under a new name: the entry takes the name, and keeps the route the radio has
/// learned.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_35_a_new_name_renames_the_entry_and_keeps_its_route() {
    let _turn = support::take_turn().await;
    let two = Two::new("35-rename").await;
    let ada_fake = fake("Ada's radio").await;
    let bea_fake = fake("Bea's radio").await;
    put_in_range(&ada_fake, &bea_fake);
    two.ada
        .attach_radio(Arc::new(connect(&ada_fake).await))
        .await
        .unwrap();
    two.bea
        .attach_radio(Arc::new(connect(&bea_fake).await))
        .await
        .unwrap();
    lists("Bea", &ada_fake, &[(&bea_fake, "Bea's radio")]).await;
    // The radio learns a route through one repeater.
    learn_route(&ada_fake, &bea_fake, 1, &[0xa3]).await;
    // That took the radio's link, as a new one does: Ada's app opens it again.
    two.ada
        .attach_radio(Arc::new(connect(&ada_fake).await))
        .await
        .unwrap();

    two.bea
        .attach_radio(Arc::new(Renamed {
            radio: connect(&bea_fake).await,
            name: "Bea in the cabin",
        }))
        .await
        .unwrap();
    lists(
        "the new name",
        &ada_fake,
        &[(&bea_fake, "Bea in the cabin")],
    )
    .await;
    let route = ada_fake.route(&bea_fake.public_key()).unwrap();
    assert_eq!((route.path_len, route.path[0]), (1, 0xa3));
    two.close().await;
}

/// An entry the radio held already, from an advert or another app, is the user's: the app
/// doesn't rename it, and doesn't take it off when the contact gets another radio.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn issue_35_an_entry_the_app_didnt_add_is_left_alone() {
    let _turn = support::take_turn().await;
    let two = Two::new("35-held").await;
    let ada_fake = fake("Ada's radio").await;
    let first = fake("Bea's first radio").await;
    let second = fake("Bea's second radio").await;
    // Both hold each other already, under the fakes' own names.
    link(&ada_fake, &first).unwrap();
    put_in_range(&ada_fake, &second);
    two.ada
        .attach_radio(Arc::new(connect(&ada_fake).await))
        .await
        .unwrap();
    two.bea
        .attach_radio(Arc::new(Renamed {
            radio: connect(&first).await,
            name: "Another name",
        }))
        .await
        .unwrap();
    until("Bea's record", || {
        two.ada
            .radio_contact_record(&two.chat_id, Mesh::MeshCore)
            .filter(|record| record.name == "Another name")
    })
    .await;
    two.ada.refresh_radio_records().await;
    assert_eq!(
        listed(&ada_fake),
        [(key(&first), "Bea's first radio".to_owned())]
    );

    two.bea
        .attach_radio(Arc::new(connect(&second).await))
        .await
        .unwrap();
    lists(
        "both radios",
        &ada_fake,
        &[
            (&first, "Bea's first radio"),
            (&second, "Bea's second radio"),
        ],
    )
    .await;
    two.close().await;
}

/// Writes a route to `contact` into `radio`'s entry for it, as the radio does when it learns one.
async fn learn_route(radio: &FakeRadio, contact: &FakeRadio, path_len: i8, path: &[u8]) {
    let addr = radio.addr();
    let app = MeshCore::tcp(&addr.ip().to_string(), addr.port())
        .await
        .unwrap();
    let commands = app.commands().lock().await;
    commands.send_appstart().await.unwrap();
    commands
        .add_contact(&Contact {
            public_key: contact.public_key(),
            contact_type: 1,
            flags: 1,
            path_len,
            out_path: path.to_vec(),
            adv_name: "Bea's radio".to_owned(),
            last_advert: 0,
            adv_lat: 0,
            adv_lon: 0,
            last_modification_timestamp: 0,
        })
        .await
        .unwrap();
    drop(commands);
    app.disconnect().await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_35_the_adapter_adds_renames_and_removes_contacts() {
    let ada = fake("Ada's radio").await;
    let bea = fake("Bea's radio").await;
    let radio = connect(&ada).await;
    let bea_key = key(&bea);

    // A name too long for the radio is cut between two characters.
    let long = "Bea's radio in the cabin by thø lake";
    radio.set_contact(&bea_key, long).await.unwrap();
    assert_eq!(
        listed(&ada),
        [(bea_key.clone(), "Bea's radio in the cabin by th".to_owned())]
    );
    let held = radio.contacts().await.unwrap();
    assert!(!held[0].has_path);
    assert_eq!(held[0].last_heard, None);

    // A route that meshcore-rs can't read whole (it stops at a zero byte) isn't written back.
    drop(radio);
    learn_route(&ada, &bea, 3, &[0xa3, 0x00, 0xb4]).await;
    let radio = connect(&ada).await;
    radio.set_contact(&bea_key, "Bea").await.unwrap();
    assert_eq!(ada.route(&bea.public_key()).unwrap().path_len, 0xff);
    // The flags stay.
    assert_eq!(ada.route(&bea.public_key()).unwrap().flags, 1);

    radio.remove_contact(&bea_key).await.unwrap();
    assert!(ada.contacts().is_empty());
    // Taking off one it doesn't hold is nothing, not an error.
    radio.remove_contact(&bea_key).await.unwrap();
    assert!(matches!(
        radio.set_contact("not a key", "Bea").await.unwrap_err(),
        RadioError::UnknownContact(_)
    ));
}

/// A full radio refuses a new contact. Swapping contacts in and out is out of scope.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn issue_35_a_full_radio_refuses_a_new_contact() {
    let full = FakeRadio::start(Config {
        max_contacts: 0,
        ..Config::default()
    })
    .await
    .unwrap();
    let radio = connect(&full).await;
    let error = radio
        .set_contact(&"ab".repeat(32), "Bea")
        .await
        .unwrap_err();
    // meshcore-rs reports the radio's refusal as a timeout.
    assert!(matches!(error, RadioError::Timeout), "{error:?}");
    assert!(full.contacts().is_empty());
}
