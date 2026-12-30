// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/tests/issue_128_radio_records.rs,
// core/tests/issue_163_exposed_radio_keys.rs, core/tests/issue_35_radio_contacts.rs and the tests of
// core/src/radio_store.rs. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! The records over a chat state in memory that two or three accounts share, and radios that keep a contact list in
//! memory. No MDK, no hardware: `tests/radio_records.rs` does the same over MDK and a relay.

use std::sync::atomic::Ordering;

use marmot_account::AccountSummary;
use marmot_app::RuntimeGroupEvent;
use tokio::sync::broadcast;
use zeroize::Zeroizing;

use super::*;
use crate::radio::fake_state::{Chat, FakeState, SharedWorld, World};
use crate::radio::{ContactKind, MOCK_SETTINGS, RadioEvent, RadioSettings, Sent, encode_component};

const ADA: &str = "aaaa000000000000000000000000000000000000000000000000000000000000";
const BEA: &str = "bbbb000000000000000000000000000000000000000000000000000000000000";
const CAI: &str = "cccc000000000000000000000000000000000000000000000000000000000000";
const CHAT: &str = "c1c1";
const OTHER_CHAT: &str = "c2c2";

/// A radio that keeps a contact list, as a MeshCore companion radio does, and can be full.
struct ListRadio {
    info: Mutex<RadioInfo>,
    contacts: Mutex<Vec<RadioContact>>,
    capacity: usize,
    events: broadcast::Sender<RadioEvent>,
}

impl ListRadio {
    fn new(key: &str, name: &str) -> Arc<Self> {
        Self::with_capacity(key, name, 100)
    }

    fn with_capacity(key: &str, name: &str, capacity: usize) -> Arc<Self> {
        Arc::new(Self {
            info: Mutex::new(RadioInfo {
                mesh: Mesh::MeshCore,
                public_key: key.to_owned(),
                name: name.to_owned(),
                settings: MOCK_SETTINGS,
                firmware: None,
                model: None,
                meshtastic: None,
            }),
            contacts: Mutex::new(Vec::new()),
            capacity,
            events: broadcast::channel(8).0,
        })
    }

    fn held(&self) -> Vec<(String, String)> {
        self.contacts
            .lock()
            .unwrap()
            .iter()
            .map(|contact| (contact.public_key.clone(), contact.name.clone()))
            .collect()
    }

    fn change(&self, change: impl FnOnce(&mut RadioInfo)) {
        change(&mut self.info.lock().unwrap());
    }
}

#[async_trait]
impl Radio for ListRadio {
    fn mesh(&self) -> Mesh {
        self.info.lock().unwrap().mesh
    }

    async fn info(&self) -> Result<RadioInfo, RadioError> {
        Ok(self.info.lock().unwrap().clone())
    }

    async fn contacts(&self) -> Result<Vec<RadioContact>, RadioError> {
        Ok(self.contacts.lock().unwrap().clone())
    }

    fn hops(&self, _public_key: &str) -> Option<u8> {
        None
    }

    async fn set_contact(&self, public_key: &str, name: &str) -> Result<(), RadioError> {
        let mut contacts = self.contacts.lock().unwrap();
        if let Some(held) = contacts
            .iter_mut()
            .find(|contact| contact.public_key == public_key)
        {
            held.name = name.to_owned();
            return Ok(());
        }
        if contacts.len() >= self.capacity {
            return Err(RadioError::Timeout);
        }
        contacts.push(RadioContact {
            public_key: public_key.to_owned(),
            name: name.to_owned(),
            kind: ContactKind::Chat,
            last_heard: None,
            hops: None,
        });
        Ok(())
    }

    async fn remove_contact(&self, public_key: &str) -> Result<(), RadioError> {
        self.contacts
            .lock()
            .unwrap()
            .retain(|contact| contact.public_key != public_key);
        Ok(())
    }

    async fn send_text(&self, _to: &str, _text: &str) -> Result<Sent, RadioError> {
        Err(RadioError::NotConnected)
    }

    fn events(&self) -> broadcast::Receiver<RadioEvent> {
        self.events.subscribe()
    }

    async fn disconnect(&self) -> Result<(), RadioError> {
        Ok(())
    }
}

/// An account on a device of its own.
struct Side {
    _folder: tempfile::TempDir,
    state: Arc<FakeState>,
    records: RadioRecords,
}

impl Side {
    fn new(account: &str, world: &SharedWorld) -> Self {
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
        let records = RadioRecords::new(state.clone(), Arc::new(store));
        Self {
            _folder: folder,
            state,
            records,
        }
    }

    fn own(&self, chat: &str) -> OwnRecord {
        self.records.own_record(chat, Mesh::MeshCore).unwrap()
    }

    /// This account's component in `chat` with `peer`, as the chat's state has it.
    fn component(&self, chat: &str, peer: &str) -> Option<Vec<u8>> {
        self.state.world().chats[chat]
            .components
            .get(&radio_component_id(&self.state.account, peer))
            .cloned()
    }

    fn can_seal(&self, chat: &str) -> bool {
        self.records
            .store()
            .take_counter(chat, Mesh::MeshCore)
            .unwrap()
            .is_some()
    }

    fn opens_with(&self, chat: &str) -> Vec<u64> {
        self.records
            .store()
            .receiving_keys(chat, Mesh::MeshCore, now_ms())
            .iter()
            .map(|key| key.number)
            .collect()
    }
}

fn world_with(chats: &[(&str, &[(&str, u32)])]) -> SharedWorld {
    let mut world = World::default();
    for (id, members) in chats {
        world.chats.insert(
            (*id).to_owned(),
            Chat {
                members: members
                    .iter()
                    .map(|(member, devices)| ((*member).to_owned(), *devices))
                    .collect(),
                ..Chat::default()
            },
        );
    }
    Arc::new(Mutex::new(world))
}

/// Ada and Bea with a direct chat and a radio each, both records written and read.
async fn ada_and_bea() -> (SharedWorld, Side, Side, Arc<ListRadio>, Arc<ListRadio>) {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let (ada, bea) = (Side::new(ADA, &world), Side::new(BEA, &world));
    let ada_radio = ListRadio::new(&"a1".repeat(32), "Ada's radio");
    let bea_radio = ListRadio::new(&"b1".repeat(32), "Bea's radio");
    ada.records.attach_radio(ada_radio.clone()).await.unwrap();
    bea.records.attach_radio(bea_radio.clone()).await.unwrap();
    ada.records.refresh().await;
    (world, ada, bea, ada_radio, bea_radio)
}

#[tokio::test]
async fn each_member_writes_its_own_record_and_takes_the_others() {
    let (_world, ada, bea, ada_radio, bea_radio) = ada_and_bea().await;

    for (side, peer) in [(&ada, BEA), (&bea, ADA)] {
        let own = side.own(CHAT);
        assert!(own.published, "the chat's state has it");
        assert_eq!((own.record.rkn, own.record.mesh.as_str()), (1, "meshcore"));
        assert_eq!(
            side.component(CHAT, peer),
            Some(encode_component([&own.record]))
        );
        assert!(side.can_seal(CHAT));
    }
    // Each in a component of its own.
    assert_ne!(radio_component_id(ADA, BEA), radio_component_id(BEA, ADA));
    // Each takes the other's record, and its key opens the other's packets.
    let ada_own = ada.own(CHAT).record;
    assert_eq!(
        bea.records.contact_record(CHAT, Mesh::MeshCore),
        Some(ada_own.clone())
    );
    assert_eq!(
        ada.records.contact_record(CHAT, Mesh::MeshCore),
        Some(bea.own(CHAT).record)
    );
    assert_eq!(bea.opens_with(CHAT), vec![1]);
    let radio = &bea.records.contact_radios(ADA)[0];
    assert_eq!(
        (radio.key(), radio.radio.name.as_str()),
        (
            ada_radio.info.lock().unwrap().public_key.as_str(),
            "Ada's radio"
        )
    );

    // Each radio holds the other's, under the name its record gives, without having heard it.
    assert_eq!(
        ada_radio.held(),
        vec![("b1".repeat(32), "Bea's radio".to_owned())]
    );
    assert_eq!(
        bea_radio.held(),
        vec![("a1".repeat(32), "Ada's radio".to_owned())]
    );
    assert_eq!(
        bea.records.contacts_by_mesh(),
        vec![ContactsByMesh {
            mesh: Mesh::MeshCore,
            contacts: vec![ADA.to_owned()]
        }]
    );

    // Nothing changes when nothing did.
    let before = ada.component(CHAT, BEA);
    ada.records.refresh().await;
    assert_eq!(ada.component(CHAT, BEA), before);
    assert_eq!(ada.own(CHAT).record.rkn, 1);
}

#[tokio::test]
async fn a_group_gets_no_record() {
    let world = world_with(&[
        ("g3", &[(ADA, 1), (BEA, 1), (CAI, 1)]),
        ("g2", &[(ADA, 1), (BEA, 1)]),
    ]);
    world.lock().unwrap().chats.get_mut("g2").unwrap().group = true;
    let ada = Side::new(ADA, &world);
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    ada.records.chat_changed("g3").await;
    ada.records.chat_changed("g2").await;
    for chat in ["g3", "g2"] {
        assert!(
            world.lock().unwrap().chats[chat].components.is_empty(),
            "{chat}"
        );
        assert!(
            ada.records.own_record(chat, Mesh::MeshCore).is_none(),
            "{chat}"
        );
    }
    // Nor a direct chat that the account hasn't a radio for.
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let ada = Side::new(ADA, &world);
    ada.records.refresh().await;
    assert!(ada.component(CHAT, BEA).is_none());
}

#[tokio::test]
async fn a_new_radio_or_new_settings_make_a_new_record_and_a_new_contact() {
    let (_world, ada, bea, ada_radio, bea_radio) = ada_and_bea().await;
    let first = ada.own(CHAT).record;

    // New settings on the same radio.
    ada_radio.change(|info| {
        info.settings = RadioSettings {
            spreading_factor: 7,
            ..MOCK_SETTINGS
        };
    });
    ada.records.attach_radio(ada_radio.clone()).await.unwrap();
    let second = ada.own(CHAT);
    assert_eq!((second.record.rkn, second.record.sf), (2, 7));
    assert_ne!(second.record.rk, first.rk);
    assert!(second.published);
    assert_eq!(
        ada.component(CHAT, BEA),
        Some(encode_component([&second.record]))
    );
    // Bea reads it on the next epoch: the new key, and the old one for packets on the way.
    bea.records.chat_changed(CHAT).await;
    assert_eq!(
        bea.records.contact_record(CHAT, Mesh::MeshCore),
        Some(second.record.clone())
    );
    assert_eq!(bea.opens_with(CHAT), vec![1, 2]);

    // A new name renames Bea's entry for the radio; it stays one entry.
    ada_radio.change(|info| info.name = "Ada's new name".to_owned());
    ada.records.attach_radio(ada_radio.clone()).await.unwrap();
    bea.records.chat_changed(CHAT).await;
    assert_eq!(ada.own(CHAT).record.rkn, 3);
    assert_eq!(
        bea_radio.held(),
        vec![("a1".repeat(32), "Ada's new name".to_owned())]
    );

    // Another radio: Bea's radio drops the old one, which the app put there, and takes the new one.
    let other = ListRadio::new(&"a2".repeat(32), "Ada's other radio");
    ada.records.attach_radio(other).await.unwrap();
    bea.records.chat_changed(CHAT).await;
    assert_eq!(ada.own(CHAT).record.rkn, 4);
    assert_eq!(
        bea_radio.held(),
        vec![("a2".repeat(32), "Ada's other radio".to_owned())]
    );
}

#[tokio::test]
async fn an_entry_the_radio_held_already_is_left_as_it_is() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let (ada, bea) = (Side::new(ADA, &world), Side::new(BEA, &world));
    let bea_radio = ListRadio::new(&"b1".repeat(32), "Bea's radio");
    // Bea named Ada's radio herself in another app.
    bea_radio
        .set_contact(&"a1".repeat(32), "Ada (mine)")
        .await
        .unwrap();
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    bea.records.attach_radio(bea_radio.clone()).await.unwrap();
    assert_eq!(
        bea_radio.held(),
        vec![("a1".repeat(32), "Ada (mine)".to_owned())]
    );
    // And it stays when Ada's record goes.
    ada.records.set_sharing(false).await.unwrap();
    bea.records.chat_changed(CHAT).await;
    assert_eq!(
        bea_radio.held(),
        vec![("a1".repeat(32), "Ada (mine)".to_owned())]
    );
}

#[tokio::test]
async fn a_full_radio_takes_the_contact_on_a_later_try() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let (ada, bea) = (Side::new(ADA, &world), Side::new(BEA, &world));
    let bea_radio = ListRadio::with_capacity(&"b1".repeat(32), "Bea's radio", 1);
    bea_radio
        .set_contact(&"ee".repeat(32), "A stranger")
        .await
        .unwrap();
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    bea.records.attach_radio(bea_radio.clone()).await.unwrap();
    assert_eq!(bea_radio.held().len(), 1, "full");
    bea_radio.remove_contact(&"ee".repeat(32)).await.unwrap();
    bea.records.refresh().await;
    assert_eq!(
        bea_radio.held(),
        vec![("a1".repeat(32), "Ada's radio".to_owned())]
    );
}

#[tokio::test]
async fn a_change_to_the_members_makes_a_new_key() {
    let (world, ada, bea, ..) = ada_and_bea().await;
    // Bea links a second device: a new epoch with other members.
    world.lock().unwrap().chats.get_mut(CHAT).unwrap().members =
        vec![(ADA.to_owned(), 1), (BEA.to_owned(), 2)];
    ada.records.chat_changed(CHAT).await;
    let after = ada.own(CHAT);
    assert_eq!(after.record.rkn, 2);
    assert!(after.published);
    bea.records.chat_changed(CHAT).await;
    assert_eq!(
        bea.records.contact_record(CHAT, Mesh::MeshCore),
        Some(after.record)
    );
}

#[tokio::test]
async fn nothing_is_written_while_a_change_to_the_chat_waits() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    world.lock().unwrap().chats.get_mut(CHAT).unwrap().pending = true;
    let ada = Side::new(ADA, &world);
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    assert!(ada.component(CHAT, BEA).is_none());
    assert!(!ada.can_seal(CHAT));
    world.lock().unwrap().chats.get_mut(CHAT).unwrap().pending = false;
    ada.records.chat_changed(CHAT).await;
    assert!(ada.own(CHAT).published);
    assert!(ada.can_seal(CHAT));
}

#[tokio::test]
async fn a_write_that_fails_is_tried_again_and_its_key_seals_nothing_until_then() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let ada = Side::new(ADA, &world);
    ada.state.refuse_writes.store(true, Ordering::SeqCst);
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    let own = ada.own(CHAT);
    assert!(!own.published);
    assert!(!ada.can_seal(CHAT));
    ada.state.refuse_writes.store(false, Ordering::SeqCst);
    ada.records.refresh().await;
    // The same record, written now.
    assert_eq!(
        ada.own(CHAT),
        OwnRecord {
            record: own.record,
            published: true
        }
    );
    assert!(ada.can_seal(CHAT));
}

/// MDK queues a write for a later epoch and announces the chat meanwhile: the same record is not given again on each
/// announcement, as each would be a commit racing the contact's (#1049). It is published once the epoch brings it.
#[tokio::test]
async fn a_record_on_its_way_is_not_written_again_until_its_epoch() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let ada = Side::new(ADA, &world);
    ada.state.queue_writes.store(true, Ordering::SeqCst);
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    for _ in 0..3 {
        ada.records.chat_changed(CHAT).await;
    }
    ada.records.refresh().await;
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 1, "written once");
    assert!(ada.component(CHAT, BEA).is_none());
    assert!(!ada.own(CHAT).published);
    assert!(!ada.can_seal(CHAT));

    ada.state.apply_queued();
    ada.records.chat_changed(CHAT).await;
    assert!(ada.own(CHAT).published);
    assert!(ada.can_seal(CHAT));
    assert_eq!(
        ada.component(CHAT, BEA),
        Some(encode_component([&ada.own(CHAT).record]))
    );
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 1);
}

/// A new record while the last one is on its way is written at once: only the same bytes wait.
#[tokio::test]
async fn a_new_record_is_written_while_an_older_one_is_on_its_way() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let ada = Side::new(ADA, &world);
    ada.state.queue_writes.store(true, Ordering::SeqCst);
    let radio = ListRadio::new(&"a1".repeat(32), "Ada's radio");
    ada.records.attach_radio(radio.clone()).await.unwrap();
    radio.change(|info| info.name = "Ada's renamed radio".to_owned());
    ada.records.attach_radio(radio).await.unwrap();
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 2);
    ada.state.apply_queued();
    ada.records.chat_changed(CHAT).await;
    let own = ada.own(CHAT);
    assert!(own.published);
    assert_eq!(own.record.name, "Ada's renamed radio");
    assert_eq!(
        ada.component(CHAT, BEA),
        Some(encode_component([&own.record]))
    );
}

/// A write MDK dropped, as it tells, or one it lost without a word, which the periodic refresh assumes, is given again.
#[tokio::test]
async fn a_write_mdk_dropped_is_given_again() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 1)])]);
    let ada = Side::new(ADA, &world);
    ada.state.queue_writes.store(true, Ordering::SeqCst);
    ada.records
        .attach_radio(ListRadio::new(&"a1".repeat(32), "Ada's radio"))
        .await
        .unwrap();
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 1);

    // Told: dropped in this chat. Another chat's drop changes nothing here.
    ada.state.queued.lock().unwrap().clear();
    ada.records.forget_writes(Some(OTHER_CHAT));
    ada.records.chat_changed(CHAT).await;
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 1);
    ada.records.forget_writes(Some(CHAT));
    ada.records.chat_changed(CHAT).await;
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 2);

    // Not told: the refresh gives it again.
    ada.state.queued.lock().unwrap().clear();
    ada.records.forget_writes(None);
    ada.records.refresh().await;
    assert_eq!(ada.state.writes.load(Ordering::SeqCst), 3);
    ada.state.apply_queued();
    ada.records.chat_changed(CHAT).await;
    assert!(ada.own(CHAT).published);
}

#[tokio::test]
async fn someone_added_to_a_direct_chat_gets_no_key_that_is_used_again() {
    // Ada and Bea have two direct chats, both with records.
    let world = world_with(&[
        (CHAT, &[(ADA, 1), (BEA, 1)]),
        (OTHER_CHAT, &[(ADA, 1), (BEA, 1)]),
    ]);
    let (ada, bea) = (Side::new(ADA, &world), Side::new(BEA, &world));
    let ada_radio = ListRadio::new(&"a1".repeat(32), "Ada's radio");
    ada.records.attach_radio(ada_radio.clone()).await.unwrap();
    bea.records
        .attach_radio(ListRadio::new(&"b1".repeat(32), "Bea's radio"))
        .await
        .unwrap();
    ada.records.refresh().await;
    let (in_chat, in_other) = (ada.own(CHAT).record, ada.own(OTHER_CHAT).record);
    let bea_key = bea.own(CHAT).record;
    assert_eq!(ada.opens_with(CHAT), vec![1]);

    // Another app of Bea's adds Cai to the first chat, and leaves the records where they are.
    world
        .lock()
        .unwrap()
        .chats
        .get_mut(CHAT)
        .unwrap()
        .members
        .push((CAI.to_owned(), 1));
    ada.records.chat_changed(CHAT).await;

    // Ada's component is emptied: MDK can't remove one.
    assert_eq!(ada.component(CHAT, BEA), Some(Vec::new()));
    // No key that was in the chat seals or opens anything there.
    assert!(!ada.can_seal(CHAT));
    assert!(ada.opens_with(CHAT).is_empty());
    assert!(ada.records.contact_record(CHAT, Mesh::MeshCore).is_none());
    // The other direct chat with Bea gets a new key, written at once.
    let rotated = ada.own(OTHER_CHAT);
    assert_eq!(rotated.record.rkn, in_other.rkn + 1);
    assert_ne!(rotated.record.rk, in_other.rk);
    assert_ne!(rotated.record.rk, in_chat.rk);
    assert!(rotated.published);
    assert_eq!(
        ada.component(OTHER_CHAT, BEA),
        Some(encode_component([&rotated.record]))
    );

    // Bea's key from the exposed chat is refused wherever it comes back, also after a restart of the check.
    let reflected = encode_component([&bea_key]);
    world
        .lock()
        .unwrap()
        .chats
        .get_mut(OTHER_CHAT)
        .unwrap()
        .components
        .insert(radio_component_id(BEA, ADA), reflected);
    ada.records.chat_changed(OTHER_CHAT).await;
    let current = |side: &Side| -> Vec<[u8; 32]> {
        side.records
            .store()
            .receiving_keys(OTHER_CHAT, Mesh::MeshCore, now_ms())
            .iter()
            .filter(|key| key.replaced_at.is_none())
            .map(|key| *key.key)
            .collect()
    };
    assert!(current(&ada).is_empty(), "the exposed key is not taken");
    assert!(
        ada.records
            .contact_record(OTHER_CHAT, Mesh::MeshCore)
            .is_none()
    );
    // Bea's own key of that chat, written back, is.
    bea.records.chat_changed(OTHER_CHAT).await;
    ada.records.chat_changed(OTHER_CHAT).await;
    let bea_other = bea.own(OTHER_CHAT).record;
    assert_ne!(bea_other.rk, bea_key.rk);
    assert_eq!(current(&ada), vec![*bea_other.radio_key().unwrap()]);
    // Once only: looking again changes nothing more.
    ada.records.chat_changed(CHAT).await;
    assert_eq!(ada.own(OTHER_CHAT).record.rkn, rotated.record.rkn);
}

/// Sets the members of `chat`: a commit that adds or removes a device, as every member's MDK has it.
fn set_members(world: &SharedWorld, chat: &str, members: &[(&str, u32)]) {
    world.lock().unwrap().chats.get_mut(chat).unwrap().members = members
        .iter()
        .map(|(member, devices)| ((*member).to_owned(), *devices))
        .collect();
}

/// #167: Bea links a second device and MDK adds it to the direct chat (two devices, then three). From the commit that
/// adds it, no key of a record that was in the state seals anything, even before a new record is written; the members
/// who share write new records for the new members, and the new device takes them.
#[tokio::test]
async fn adding_a_device_retires_the_records_at_that_commit_and_those_who_share_write_new_ones() {
    let (world, ada, bea, ada_radio, _bea_radio) = ada_and_bea().await;
    let (ada_first, bea_first) = (ada.own(CHAT).record, bea.own(CHAT).record);
    assert!(ada.can_seal(CHAT) && bea.can_seal(CHAT));

    // The commit that adds Bea's phone, while neither can write: each sees the new members and seals nothing more with
    // the key of its record in the state.
    set_members(&world, CHAT, &[(ADA, 1), (BEA, 2)]);
    for side in [&ada, &bea] {
        side.state.refuse_writes.store(true, Ordering::SeqCst);
        side.records.chat_changed(CHAT).await;
        assert!(!side.can_seal(CHAT), "{}", side.state.account);
        let own = side.own(CHAT);
        assert_eq!((own.record.rkn, own.published), (2, false));
    }
    assert_eq!(
        ada.component(CHAT, BEA),
        Some(encode_component([&ada_first]))
    );

    // Once they can, each writes a record with a new key; each takes the other's, and opens with the old one only what
    // was on the way.
    for side in [&ada, &bea] {
        side.state.refuse_writes.store(false, Ordering::SeqCst);
        side.records.chat_changed(CHAT).await;
    }
    ada.records.chat_changed(CHAT).await;
    let (ada_second, bea_second) = (ada.own(CHAT), bea.own(CHAT));
    assert!(ada_second.published && bea_second.published);
    assert_ne!(ada_second.record.rk, ada_first.rk);
    assert_ne!(bea_second.record.rk, bea_first.rk);
    assert_eq!(
        ada.component(CHAT, BEA),
        Some(encode_component([&ada_second.record]))
    );
    assert_eq!(
        bea.component(CHAT, ADA),
        Some(encode_component([&bea_second.record]))
    );
    assert_eq!(
        ada.records.contact_record(CHAT, Mesh::MeshCore),
        Some(bea_second.record.clone())
    );
    assert_eq!(ada.opens_with(CHAT), vec![1, 2]);
    assert!(ada.can_seal(CHAT) && bea.can_seal(CHAT));
    assert_eq!(ada_radio.held().len(), 1, "the same radio, one entry");

    // Bea's phone, without a radio, takes Ada's record and writes nothing.
    let phone = Side::new(BEA, &world);
    phone.records.refresh().await;
    assert_eq!(
        phone.records.contact_record(CHAT, Mesh::MeshCore),
        Some(ada_second.record.clone())
    );
    assert_eq!(
        phone.component(CHAT, ADA),
        Some(encode_component([&bea_second.record]))
    );

    // A third device: the same again. Ada doesn't share her radio address now, so only Bea's record comes back.
    ada.records.set_sharing(false).await.unwrap();
    set_members(&world, CHAT, &[(ADA, 1), (BEA, 3)]);
    for side in [&ada, &bea, &phone] {
        side.records.chat_changed(CHAT).await;
    }
    ada.records.chat_changed(CHAT).await;
    let bea_third = bea.own(CHAT);
    assert_eq!((bea_third.record.rkn, bea_third.published), (3, true));
    assert_eq!(
        ada.records.contact_record(CHAT, Mesh::MeshCore),
        Some(bea_third.record.clone())
    );
    assert_eq!(ada.component(CHAT, BEA), Some(Vec::new()));
    assert!(!ada.can_seal(CHAT));
    phone.records.chat_changed(CHAT).await;
    assert!(phone.records.contact_record(CHAT, Mesh::MeshCore).is_none());
    // The phone, which has no record, left Bea's to the device that has: a device added asks nothing of it.
    assert_eq!(
        phone.component(CHAT, ADA),
        Some(encode_component([&bea_third.record]))
    );
}

/// #167: Bea's laptop, the device with her radio, leaves the direct chat. Her phone, which has no record of its own,
/// empties her component on that change, so that no record of the laptop's stays: Ada's app forgets its radio and its
/// radio's entry for it goes. A write that fails is tried again.
#[tokio::test]
async fn a_removed_device_s_record_goes() {
    let world = world_with(&[(CHAT, &[(ADA, 1), (BEA, 2)])]);
    let (ada, laptop, phone) = (
        Side::new(ADA, &world),
        Side::new(BEA, &world),
        Side::new(BEA, &world),
    );
    let ada_radio = ListRadio::new(&"a1".repeat(32), "Ada's radio");
    ada.records.attach_radio(ada_radio.clone()).await.unwrap();
    laptop
        .records
        .attach_radio(ListRadio::new(&"b1".repeat(32), "Bea's radio"))
        .await
        .unwrap();
    for side in [&ada, &laptop, &phone] {
        side.records.refresh().await;
    }
    let laptop_record = laptop.own(CHAT).record;
    assert_eq!(
        ada.records.contact_record(CHAT, Mesh::MeshCore),
        Some(laptop_record.clone())
    );
    assert_eq!(
        ada_radio.held(),
        vec![("b1".repeat(32), "Bea's radio".to_owned())]
    );

    // The laptop is unlinked: the commit takes it out of the chat. The phone can't write at first.
    set_members(&world, CHAT, &[(ADA, 1), (BEA, 1)]);
    phone.state.refuse_writes.store(true, Ordering::SeqCst);
    phone.records.chat_changed(CHAT).await;
    assert_eq!(
        phone.component(CHAT, ADA),
        Some(encode_component([&laptop_record]))
    );
    phone.state.refuse_writes.store(false, Ordering::SeqCst);
    phone.records.refresh().await;
    assert_eq!(phone.component(CHAT, ADA), Some(Vec::new()));

    // Ada's app reads the empty component: no record of Bea's, no radio of hers, and her radio's entry, which the app
    // made, goes. Ada's own record has a new key for the new members.
    ada.records.chat_changed(CHAT).await;
    assert!(ada.records.contact_record(CHAT, Mesh::MeshCore).is_none());
    assert!(ada.records.contact_radios(BEA).is_empty());
    assert!(ada_radio.held().is_empty());
    let ada_own = ada.own(CHAT);
    assert_eq!((ada_own.record.rkn, ada_own.published), (2, true));

    // Done once: the phone empties nothing again, and leaves a record Bea writes later from another device.
    world
        .lock()
        .unwrap()
        .chats
        .get_mut(CHAT)
        .unwrap()
        .components
        .insert(
            radio_component_id(BEA, ADA),
            encode_component([&laptop_record]),
        );
    phone.records.refresh().await;
    assert_eq!(
        phone.component(CHAT, ADA),
        Some(encode_component([&laptop_record]))
    );
}

#[tokio::test]
async fn share_my_radio_address_off_empties_the_records_and_on_writes_new_keys() {
    let (_world, ada, bea, _ada_radio, bea_radio) = ada_and_bea().await;
    let first = ada.own(CHAT).record;
    assert!(ada.records.store().sharing(), "on unless turned off");

    ada.records.set_sharing(false).await.unwrap();
    assert_eq!(ada.component(CHAT, BEA), Some(Vec::new()));
    assert!(!ada.can_seal(CHAT));
    // Bea's app has no record of Ada's radio any more, and her radio's entry for it, which the app made, goes.
    bea.records.chat_changed(CHAT).await;
    assert!(bea.records.contact_radios(ADA).is_empty());
    assert!(bea_radio.held().is_empty());
    // Off stays off: a new radio writes nothing either.
    ada.records
        .attach_radio(ListRadio::new(&"a2".repeat(32), "Ada's other radio"))
        .await
        .unwrap();
    assert_eq!(ada.component(CHAT, BEA), Some(Vec::new()));
    // Ada still takes Bea's record.
    assert!(ada.records.contact_record(CHAT, Mesh::MeshCore).is_some());

    ada.records.set_sharing(true).await.unwrap();
    let again = ada.own(CHAT);
    assert!(again.published);
    assert_ne!(
        again.record.rk, first.rk,
        "a new key: Bea took the old one for replaced"
    );
    assert_eq!(
        ada.component(CHAT, BEA),
        Some(encode_component([&again.record]))
    );
    bea.records.chat_changed(CHAT).await;
    assert_eq!(
        bea.records.contact_record(CHAT, Mesh::MeshCore),
        Some(again.record)
    );
    assert_eq!(
        bea_radio.held(),
        vec![("a2".repeat(32), "Ada's other radio".to_owned())]
    );
}

#[test]
fn the_records_are_read_again_on_each_epoch_and_state_change() {
    let group = GroupId::new(vec![0xc1, 0xc1]);
    let raised = |event| {
        MarmotAppEvent::GroupEvent(RuntimeGroupEvent {
            account_id_hex: ADA.to_owned(),
            account_label: "ada".to_owned(),
            event,
        })
    };
    let events = [
        MarmotAppEvent::GroupStateUpdated {
            account_id_hex: ADA.to_uppercase(),
            account_label: "ada".to_owned(),
            group_id: group.clone(),
        },
        MarmotAppEvent::GroupJoined {
            account_id_hex: ADA.to_owned(),
            account_label: "ada".to_owned(),
            group_id: group.clone(),
        },
        raised(GroupEvent::EpochChanged {
            group_id: group.clone(),
            from: cgka_traits::EpochId(3),
            to: cgka_traits::EpochId(4),
        }),
    ];
    for event in &events {
        assert_eq!(chat_to_sync(event, ADA).as_deref(), Some(CHAT), "{event:?}");
        assert_eq!(chat_to_sync(event, BEA), None, "another account's");
    }
    let other = raised(GroupEvent::GroupCreated { group_id: group });
    assert_eq!(chat_to_sync(&other, ADA), None);
}

#[test]
fn a_change_mdk_dropped_is_told_by_its_chat() {
    use cgka_traits::MessageId;
    let group = GroupId::new(vec![0xc1, 0xc1]);
    let raised = |event| {
        MarmotAppEvent::GroupEvent(RuntimeGroupEvent {
            account_id_hex: ADA.to_owned(),
            account_label: "ada".to_owned(),
            event,
        })
    };
    let superseded = |kind, outcome| MarmotAppEvent::GroupChangeSuperseded {
        account_id_hex: ADA.to_uppercase(),
        account_label: "ada".to_owned(),
        group_id: group.clone(),
        commit_id_hex: "01".to_owned(),
        kind,
        outcome,
        reason: Default::default(),
    };
    use SupersededIntentKind::{AppComponents, GroupProfile};
    use SupersededIntentOutcome::{Abandoned, AlreadySatisfied, Conflict, NotMember, Reissued};
    let dropped = [
        raised(GroupEvent::QueuedIntentRefused {
            group_id: group.clone(),
            intent_id: MessageId::new(vec![1]),
            intent_kind: "update_app_components".to_owned(),
            reason: "not_delivered".to_owned(),
            artifact: None,
            size_class: None,
        }),
        raised(GroupEvent::GroupChangeNotDelivered {
            group_id: group.clone(),
            commit_id: MessageId::new(vec![2]),
            intent_kind: "update_app_components".to_owned(),
            reason: "not_delivered".to_owned(),
        }),
        superseded(AppComponents, Conflict),
        superseded(AppComponents, Abandoned),
        superseded(AppComponents, NotMember),
    ];
    for event in &dropped {
        assert_eq!(
            write_dropped(event, ADA).as_deref(),
            Some(CHAT),
            "{event:?}"
        );
        assert_eq!(write_dropped(event, BEA), None, "another account's");
    }
    // MDK sends it again itself, or the state has it already; or it was no write of the records.
    let kept = [
        superseded(AppComponents, Reissued),
        superseded(AppComponents, AlreadySatisfied),
        superseded(GroupProfile, Abandoned),
        raised(GroupEvent::EpochChanged {
            group_id: group.clone(),
            from: cgka_traits::EpochId(3),
            to: cgka_traits::EpochId(4),
        }),
    ];
    for event in &kept {
        assert_eq!(write_dropped(event, ADA), None, "{event:?}");
    }
}
