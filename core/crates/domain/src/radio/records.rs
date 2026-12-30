// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/app/radio.rs (the records: attach_radio,
// refresh_radio_records, retire_exposed_keys, read_contact_records, keep_own_records) and core/src/app/radio_contacts.rs.
// Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! The radio records in the direct chats' state (docs/radio.md, "The records in the chat's state"), for one account.
//!
//! - **This device's records.** With a radio, each direct chat gets a record of this device's with a random key, written
//!   to this account's component with `update_app_component`. A new key comes with a new radio, new settings, or a
//!   change to the chat's members (a device added or gone). The key seals packets only once the chat's state has the
//!   record. While a change to the chat waits for the relays, nothing is written. A device without a record empties
//!   this account's component when a device of the account leaves the chat, as the record may be that device's (#167).
//! - **The contacts' records** are read with `group_app_component` on every epoch of the chat ([`follow`]), when a radio
//!   is attached, and every [`RECORD_REFRESH`]. Their keys open the contact's packets.
//! - **Someone added to a direct chat** (by another app: this one never adds anyone to one) could read the keys in its
//!   state. This account's component is emptied (MDK can't remove one), no key that was in it seals or opens anything
//!   again, and the contact's other direct chats get new keys.
//! - **"Share my radio address"** off empties this account's component in every direct chat; on again writes records with
//!   new keys.
//! - **The paired radio's contacts** get each contact's MeshCore radio, under the name their record gives it, so that the
//!   radio can send to it and read what it sends without having heard it first. Only the app's own entries are renamed
//!   or taken off. Nothing goes on the air.
//!
//! Only a chat of exactly the account and its contact gets a record: never a group, not even for a member who is also a
//! contact. This is a privacy rule, not unfinished work (docs/designs/DECISIONS.md, "Radio").

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use cgka_traits::GroupId;
use cgka_traits::engine::{GroupEvent, SupersededIntentKind, SupersededIntentOutcome};
use marmot_app::{
    AppGroupLifecycleState, ChatConversationKind, MarmotAppEvent, MarmotAppRuntime,
    RuntimeEventsSubscription, SelfMembership,
};

use super::record::{RadioRecord, RecordedRadio, decode_component, radio_component_id};
use super::store::{ContactRadio, LoadedContact, Members, OwnRecord, RadioStore};
use super::{Mesh, Radio, RadioContact, RadioError, RadioInfo, contact_name, key_prefix};

/// How often the records of every direct chat are looked at while the app runs, besides each epoch.
pub const RECORD_REFRESH: Duration = Duration::from_secs(60);

/// Why the chat's state couldn't be read or written now. It is tried again on the next epoch or refresh.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct ChatStateError(pub String);

/// The direct chats' state, as MDK keeps it for the account: what [`RadioRecords`] reads and writes. [`MdkChatState`]
/// is MDK's; tests have their own.
#[async_trait]
pub trait ChatState: Send + Sync {
    /// The account's public key, in hex.
    fn account(&self) -> &str;

    /// The account's direct chats: accepted, and still the account's.
    async fn direct_chats(&self) -> Result<Vec<String>, ChatStateError>;

    /// The chat's members, each with how many devices it has there, once no change to the chat waits for the relays.
    async fn members(&self, chat_id: &str) -> Result<Members, ChatStateError>;

    /// The app component `id` of the chat's state.
    async fn component(&self, chat_id: &str, id: u16) -> Result<Option<Vec<u8>>, ChatStateError>;

    /// Replaces the app component `id` of the chat's state with `data`: a commit, which a member of a direct chat may make.
    async fn set_component(
        &self,
        chat_id: &str,
        id: u16,
        data: Vec<u8>,
    ) -> Result<(), ChatStateError>;
}

/// A contact's MeshCore radio, as their records name it, for the paired radio's contacts.
struct Wanted {
    contact: String,
    key: String,
    name: String,
}

/// The contacts whose records name a radio on one mesh: the Radio settings' "Your contacts by mesh".
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContactsByMesh {
    pub mesh: Mesh,
    /// Their account keys, in hex, sorted.
    pub contacts: Vec<String>,
}

/// The radio the records name.
struct Attached {
    radio: Arc<dyn Radio>,
    info: RadioInfo,
}

/// The radio records of one account's direct chats. See the module's documentation.
pub struct RadioRecords {
    state: Arc<dyn ChatState>,
    store: Arc<RadioStore>,
    attached: Mutex<Option<Attached>>,
    /// This device's records are made and written one at a time.
    records: tokio::sync::Mutex<()>,
    /// The paired radio's contacts are changed by one task at a time.
    loading: tokio::sync::Mutex<()>,
    /// What this device gave MDK to write into a chat's component and the chat's state doesn't show yet, by chat and
    /// component. MDK mostly queues such a change and applies it on a later epoch (`AcceptedPending`), and announces the
    /// chat several times meanwhile: the same bytes are not given again, as each would be a commit of its own, racing
    /// the contact's (#1049). Forgotten once the state shows them, when MDK tells that it dropped the change
    /// ([`write_dropped`]), and on each [`RECORD_REFRESH`].
    on_the_way: Mutex<BTreeMap<(String, u16), Vec<u8>>>,
}

impl RadioRecords {
    pub fn new(state: Arc<dyn ChatState>, store: Arc<RadioStore>) -> Self {
        Self {
            state,
            store,
            attached: Mutex::new(None),
            records: tokio::sync::Mutex::new(()),
            loading: tokio::sync::Mutex::new(()),
            on_the_way: Mutex::new(BTreeMap::new()),
        }
    }

    fn on_the_way(&self) -> MutexGuard<'_, BTreeMap<(String, u16), Vec<u8>>> {
        self.on_the_way
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Writes `data` into the component `id` of the chat `chat_id`, unless the same bytes are on their way already.
    async fn write_component(
        &self,
        chat_id: &str,
        id: u16,
        data: Vec<u8>,
    ) -> Result<(), ChatStateError> {
        let key = (chat_id.to_owned(), id);
        if self.on_the_way().get(&key) == Some(&data) {
            return Ok(());
        }
        let written = self.state.set_component(chat_id, id, data.clone()).await;
        // MDK may have applied it already (`Published`): then nothing is on its way.
        let shown = match written {
            Ok(()) => self.state.component(chat_id, id).await.ok().flatten(),
            Err(_) => None,
        };
        let mut on_the_way = self.on_the_way();
        if written.is_ok() && shown.as_deref().unwrap_or_default() != data.as_slice() {
            on_the_way.insert(key, data);
        } else {
            on_the_way.remove(&key);
        }
        written
    }

    /// Forgets what was on its way to the chat `chat_id` that its state shows now.
    async fn settle_writes(&self, chat_id: &str) {
        let waiting: Vec<(u16, Vec<u8>)> = self
            .on_the_way()
            .iter()
            .filter(|((chat, _), _)| chat == chat_id)
            .map(|((_, id), data)| (*id, data.clone()))
            .collect();
        for (id, data) in waiting {
            let in_state = self.state.component(chat_id, id).await.ok().flatten();
            // Not sharing: an empty component, or none at all.
            if in_state.as_deref().unwrap_or_default() == data.as_slice() {
                let mut on_the_way = self.on_the_way();
                let key = (chat_id.to_owned(), id);
                if on_the_way.get(&key) == Some(&data) {
                    on_the_way.remove(&key);
                }
            }
        }
    }

    /// MDK dropped a change to the chat `chat_id` (`None`: to any chat), or may have: what was on its way there is
    /// written again on the next try.
    pub fn forget_writes(&self, chat_id: Option<&str>) {
        self.on_the_way()
            .retain(|(chat, _), _| chat_id.is_some_and(|chat_id| chat != chat_id));
    }

    pub fn store(&self) -> &Arc<RadioStore> {
        &self.store
    }

    /// The account's public key, in lowercase hex.
    pub fn account(&self) -> &str {
        self.state.account()
    }

    /// Whether MDK lists the chat `chat_id` among the account's direct chats. False while the list can't be read.
    pub async fn is_direct(&self, chat_id: &str) -> bool {
        self.direct_chats().await.contains(chat_id)
    }

    /// Uses `radio` for the records from now on, in place of any radio before, and brings every direct chat's records up
    /// to date with it: a new radio, or new settings, give each a new record.
    pub async fn attach_radio(&self, radio: Arc<dyn Radio>) -> Result<RadioInfo, RadioError> {
        let info = radio.info().await?;
        *self.attached() = Some(Attached {
            radio,
            info: info.clone(),
        });
        self.refresh().await;
        Ok(info)
    }

    /// Stops using the radio. The records stay in the chats' state, with their keys, for when it comes back.
    pub fn detach_radio(&self) {
        self.attached().take();
    }

    /// Turns "Share my radio address" on or off, and brings every direct chat's state in line with it.
    pub async fn set_sharing(&self, sharing: bool) -> std::io::Result<()> {
        self.store.set_sharing(sharing, now_ms())?;
        self.refresh().await;
        Ok(())
    }

    /// Looks at every direct chat's records and members, then brings the paired radio's contacts up to date. Done when a
    /// radio is attached, every [`RECORD_REFRESH`], and by tests so as not to wait.
    pub async fn refresh(&self) {
        let direct = self.direct_chats().await;
        let mut chats: BTreeSet<String> = self.store.known_chats().into_keys().collect();
        chats.extend(direct.iter().cloned());
        for chat_id in &chats {
            self.sync_chat(chat_id, direct.contains(chat_id)).await;
        }
        self.load_radio_contacts().await;
    }

    /// The chat `chat_id` has a new epoch, or its state changed: its records and members are read again.
    pub async fn chat_changed(&self, chat_id: &str) {
        let listed = self.direct_chats().await.contains(chat_id);
        self.sync_chat(chat_id, listed).await;
        self.load_radio_contacts().await;
    }

    async fn direct_chats(&self) -> BTreeSet<String> {
        match self.state.direct_chats().await {
            Ok(direct) => direct.into_iter().collect(),
            Err(error) => {
                log::info!("the direct chats can't be read now: {error}");
                BTreeSet::new()
            }
        }
    }

    /// `listed`: MDK lists the chat among the account's direct chats.
    async fn sync_chat(&self, chat_id: &str, listed: bool) {
        let known = self.store.known_chats().remove(chat_id);
        if known.is_none() && !listed {
            return;
        }
        self.settle_writes(chat_id).await;
        let members = match self.state.members(chat_id).await {
            Ok(members) => Some(members),
            Err(error) => {
                log::info!("a chat's members can't be read now: {error}");
                None
            }
        };
        let Some(contact) = known.or_else(|| self.contact_of(members.as_deref())) else {
            return;
        };
        let direct = members
            .as_deref()
            .map(|members| is_direct(members, self.state.account(), &contact));
        if direct == Some(false) {
            self.retire_exposed_keys(chat_id, &contact, members.as_deref().unwrap_or_default())
                .await;
            return;
        }
        if let Some(members) = members.as_deref() {
            self.clear_after_device_gone(chat_id, &contact, members)
                .await;
        }
        self.read_contact_records(chat_id, &contact).await;
        self.keep_own_records(chat_id, &contact, members.as_deref())
            .await;
    }

    /// A device of this account left the direct chat `chat_id` since this device last read its `members` (#167). The
    /// records in the account's component may be that device's: a device with records of its own writes them again with
    /// new keys ([`Self::keep_own_records`]), and one without empties the component, so that no record of a device that
    /// is gone stays in the chat's state. A device of the account that still has a radio writes its record again on the
    /// same change. A device added needs nothing here: every device with a record writes a new one for the new members.
    /// Tried again on the next epoch or refresh while the component can't be read or written.
    async fn clear_after_device_gone(
        &self,
        chat_id: &str,
        contact: &str,
        members: &[(String, u32)],
    ) {
        let account = self.state.account().to_owned();
        let devices = |members: &[(String, u32)]| {
            members
                .iter()
                .find(|(member, _)| member.eq_ignore_ascii_case(&account))
                .map_or(0, |(_, devices)| *devices)
        };
        let gone = self
            .store
            .seen_members(chat_id)
            .is_some_and(|seen| devices(&seen) > devices(members));
        if gone && !self.store.has_own_records(chat_id) {
            let _one_at_a_time = self.records.lock().await;
            let component = radio_component_id(&account, contact);
            match self.state.component(chat_id, component).await {
                Ok(Some(data)) if !data.is_empty() => {
                    if let Err(error) = self.write_component(chat_id, component, Vec::new()).await {
                        log::info!(
                            "the record of a device that is gone waits to be removed: {error}"
                        );
                        return;
                    }
                    log::info!(
                        "the radio records of a device that left a direct chat were removed"
                    );
                }
                Ok(_) => {}
                Err(error) => {
                    log::info!("could not read a chat's radio records: {error}");
                    return;
                }
            }
        }
        if let Err(error) = self.store.note_members(chat_id, members) {
            log::warn!("could not note a chat's members: {error}");
        }
    }

    /// The contact of a direct chat the store doesn't know yet, with `members`: the member who isn't the account in a chat
    /// of two.
    fn contact_of(&self, members: Option<&[(String, u32)]>) -> Option<String> {
        let account = self.state.account();
        let members = members?;
        let mut others = members
            .iter()
            .map(|(member, _)| member)
            .filter(|member| !member.eq_ignore_ascii_case(account));
        match (members.len(), others.next()) {
            (2, Some(contact)) => Some(contact.to_ascii_lowercase()),
            _ => None,
        }
    }

    /// Someone who is neither the account nor its contact is in the direct chat `chat_id` with `members`: they can read
    /// the radio records in its state. This account's component is emptied, none of the chat's keys is used or accepted
    /// again, and the contact's other direct chats get new ones. Only this account's component: each member writes its
    /// own.
    async fn retire_exposed_keys(&self, chat_id: &str, contact: &str, members: &[(String, u32)]) {
        let account = self.state.account().to_owned();
        let someone_else = members.iter().any(|(member, _)| {
            !member.eq_ignore_ascii_case(&account) && !member.eq_ignore_ascii_case(contact)
        });
        if !someone_else {
            return;
        }
        let others: Vec<String> = self
            .store
            .known_chats()
            .into_iter()
            .filter(|(other, known)| other != chat_id && known.eq_ignore_ascii_case(contact))
            .map(|(other, _)| other)
            .collect();
        let retired = {
            let _one_at_a_time = self.records.lock().await;
            let own_component = radio_component_id(&account, contact);
            let mut keys = Vec::new();
            let mut own_is_there = false;
            for component in [own_component, radio_component_id(contact, &account)] {
                match self.state.component(chat_id, component).await {
                    Ok(Some(data)) => {
                        let records = decode_component(&data);
                        own_is_there |= component == own_component && !data.is_empty();
                        keys.extend(
                            records
                                .iter()
                                .filter_map(RadioRecord::from_value)
                                .map(|record| record.rk.clone()),
                        );
                    }
                    Ok(None) => {}
                    Err(error) => log::info!("could not read a chat's radio records: {error}"),
                }
            }
            // The keys first, so that none seals or opens anything while the change waits.
            let retired = self
                .store
                .expose(chat_id, &keys, &others, now_ms())
                .unwrap_or_else(|error| {
                    log::warn!("could not retire exposed radio keys: {error}");
                    false
                });
            if own_is_there
                && let Err(error) = self
                    .write_component(chat_id, own_component, Vec::new())
                    .await
            {
                log::info!("an exposed radio record waits to be removed: {error}");
            }
            retired
        };
        if retired {
            log::info!("a chat's radio keys could be read by someone else, and are retired");
            // The new keys go into the contact's other direct chats now.
            for other in &others {
                let members = self.state.members(other).await.ok();
                self.keep_own_records(other, contact, members.as_deref())
                    .await;
            }
        }
    }

    /// Takes the records the contact has in the state of the direct chat `chat_id`.
    async fn read_contact_records(&self, chat_id: &str, contact: &str) {
        let component = radio_component_id(contact, self.state.account());
        let data = match self.state.component(chat_id, component).await {
            Ok(Some(data)) => data,
            Ok(None) => return,
            Err(error) => {
                log::info!("could not read a chat's radio records: {error}");
                return;
            }
        };
        let kept =
            self.store
                .set_contact_records(chat_id, contact, decode_component(&data), now_ms());
        if let Err(error) = kept {
            log::warn!("could not keep a contact's radio records: {error}");
        }
    }

    /// This device's records for the direct chat `chat_id`: made or replaced as the radio and the members call for, and
    /// written to this account's component where the chat's state doesn't have them. While the members can't be read,
    /// such as while a change to the chat waits for the relays, nothing is written: MDK sends the change by itself.
    async fn keep_own_records(
        &self,
        chat_id: &str,
        contact: &str,
        members: Option<&[(String, u32)]>,
    ) {
        let _one_at_a_time = self.records.lock().await;
        let radio = self
            .attached()
            .as_ref()
            .map(|attached| RecordedRadio::new(&attached.info));
        if radio.is_none() && !self.store.has_own_records(chat_id) {
            return;
        }
        let account = self.state.account().to_owned();
        if members.is_some_and(|members| !is_direct(members, &account, contact)) {
            return;
        }
        if let Err(error) =
            self.store
                .keep_own_records(chat_id, contact, radio.as_ref(), members, now_ms())
        {
            log::warn!("could not keep a radio record: {error}");
            return;
        }
        if members.is_none() {
            return;
        }
        let Some(wanted) = self.store.own_component(chat_id) else {
            return;
        };
        let component = radio_component_id(&account, contact);
        let in_state = self
            .state
            .component(chat_id, component)
            .await
            .ok()
            .flatten();
        // Not sharing: an empty component, or none at all where nothing was ever written.
        let written = wanted.is_empty() && in_state.as_deref().is_none_or(<[u8]>::is_empty);
        if !written
            && in_state.as_deref() != Some(&wanted)
            && let Err(error) = self
                .write_component(chat_id, component, wanted.clone())
                .await
        {
            log::info!("a radio record waits for the next try: {error}");
            return;
        }
        if wanted.is_empty() {
            return;
        }
        // The keys seal packets once the chat's state has them, settled: not while the change waits.
        let settled = self.state.members(chat_id).await.is_ok()
            && self
                .state
                .component(chat_id, component)
                .await
                .ok()
                .flatten()
                == Some(wanted.clone());
        if settled && let Err(error) = self.store.set_component_published(chat_id, &wanted) {
            log::warn!("could not note a written radio record: {error}");
        }
    }

    /// This device's current record in the chat `chat_id` on `mesh`. Records hold keys: they are for Rust, never for the
    /// front end.
    pub fn own_record(&self, chat_id: &str, mesh: Mesh) -> Option<OwnRecord> {
        self.store.own_record(chat_id, mesh)
    }

    /// The contact's record in the chat `chat_id` for `mesh`, as kept.
    pub fn contact_record(&self, chat_id: &str, mesh: Mesh) -> Option<RadioRecord> {
        self.store.contact_record(chat_id, mesh)
    }

    /// The contact's radios, one per mesh, MeshCore first: a contact's "Radio" row.
    pub fn contact_radios(&self, contact: &str) -> Vec<ContactRadio> {
        self.store.contact_radios(&contact.to_ascii_lowercase())
    }

    /// The contacts whose records name a radio, by mesh: the Radio settings' "Your contacts by mesh". Meshes without
    /// any are left out.
    pub fn contacts_by_mesh(&self) -> Vec<ContactsByMesh> {
        let mut by_mesh: BTreeMap<&'static str, (Mesh, Vec<String>)> = BTreeMap::new();
        for contact in self.store.contacts_with_records() {
            for radio in self.store.contact_radios(&contact) {
                if let Some(mesh) = radio.mesh() {
                    by_mesh
                        .entry(mesh.name())
                        .or_insert_with(|| (mesh, Vec::new()))
                        .1
                        .push(contact.clone());
                }
            }
        }
        let mut meshes: Vec<ContactsByMesh> = by_mesh
            .into_values()
            .map(|(mesh, mut contacts)| {
                contacts.sort();
                contacts.dedup();
                ContactsByMesh { mesh, contacts }
            })
            .collect();
        meshes.sort_by_key(|meshes| meshes.mesh != Mesh::MeshCore);
        meshes
    }

    /// How many people the account has a direct chat with: what "Your contacts by mesh" counts against. A chat whose
    /// members can't be read now counts with the contact its records named.
    pub async fn direct_contacts(&self) -> usize {
        let known = self.store.known_chats();
        let mut contacts = BTreeSet::new();
        for chat_id in self.direct_chats().await {
            match self.state.members(&chat_id).await {
                Ok(members) => contacts.extend(
                    members
                        .into_iter()
                        .map(|(member, _)| member.to_ascii_lowercase())
                        .filter(|member| member != self.account()),
                ),
                Err(_) => contacts.extend(known.get(&chat_id).cloned()),
            }
        }
        contacts.len()
    }

    /// Brings the paired radio's contacts up to date with the contacts' records. A radio that fails or refuses is tried
    /// again the next time.
    pub async fn load_radio_contacts(&self) {
        let _one_at_a_time = self.loading.lock().await;
        let Some((radio, own_key)) = self.contact_list() else {
            return;
        };
        let wanted = self.wanted_contacts(&own_key);
        if let Err(error) = self
            .update_contacts(radio.as_ref(), &own_key, &wanted)
            .await
        {
            log::warn!("could not update the radio's contacts: {error}");
        }
    }

    /// The radio whose contacts the app keeps, and its public key: a MeshCore radio.
    fn contact_list(&self) -> Option<(Arc<dyn Radio>, String)> {
        self.attached()
            .as_ref()
            .filter(|attached| attached.info.mesh == Mesh::MeshCore)
            .map(|attached| {
                (
                    Arc::clone(&attached.radio),
                    attached.info.public_key.to_ascii_lowercase(),
                )
            })
    }

    /// The MeshCore radio of each contact whose records name one.
    fn wanted_contacts(&self, own_key: &str) -> Vec<Wanted> {
        self.store
            .contacts_with_records()
            .into_iter()
            .filter_map(|contact| {
                let radio = self
                    .store
                    .contact_radios(&contact)
                    .into_iter()
                    .find(|radio| radio.mesh() == Some(Mesh::MeshCore))?;
                let key = radio.key().to_ascii_lowercase();
                // A radio is no contact of its own.
                if key == own_key {
                    return None;
                }
                let name = Some(contact_name(&radio.radio.name))
                    .filter(|name| !name.is_empty())
                    // As MeshCore shows a radio without a name: the start of its key.
                    .unwrap_or_else(|| key_prefix(&key));
                Some(Wanted { contact, key, name })
            })
            .collect()
    }

    async fn update_contacts(
        &self,
        radio: &dyn Radio,
        own_key: &str,
        wanted: &[Wanted],
    ) -> Result<(), RadioError> {
        let store = &self.store;
        let mut loaded = store.loaded_contacts(own_key);
        // Contacts whose records no longer name a radio: the app's entry goes.
        let gone: Vec<String> = loaded
            .keys()
            .filter(|contact| !wanted.iter().any(|wanted| &wanted.contact == *contact))
            .cloned()
            .collect();
        if wanted.is_empty() && gone.is_empty() {
            return Ok(());
        }
        let mut held = radio.contacts().await?;
        // One entry that fails doesn't stop the others. But once the radio refuses a new contact, as a full one does,
        // no more are added now: each refusal takes a few seconds to come back.
        let mut failed = None;
        let mut full = false;
        for contact in gone {
            let Some(before) = loaded.remove(&contact) else {
                continue;
            };
            if before.added
                && !wanted.iter().any(|other| other.key == before.key)
                && holds(&held, &before.key)
            {
                if let Err(error) = radio.remove_contact(&before.key).await {
                    failed = Some(error);
                    continue;
                }
                held.retain(|entry| !entry.public_key.eq_ignore_ascii_case(&before.key));
                log::info!("a contact's radio was taken off the radio's contacts");
            }
            if let Err(error) = store.set_loaded_contact(own_key, &contact, None) {
                log::warn!("could not note a radio contact: {error}");
            }
        }
        // Two contacts may name one radio: the first one's name counts.
        let mut seen = HashSet::new();
        for Wanted { contact, key, name } in wanted {
            let before = loaded.get(contact);
            if let Some(before) = before
                && before.key != *key
                && before.added
                && !wanted.iter().any(|other| other.key == before.key)
                && holds(&held, &before.key)
            {
                if let Err(error) = radio.remove_contact(&before.key).await {
                    failed = Some(error);
                    continue;
                }
                held.retain(|entry| !entry.public_key.eq_ignore_ascii_case(&before.key));
                log::info!("a contact's old radio was taken off the radio's contacts");
            }
            if !seen.insert(key.as_str()) {
                continue;
            }
            // The app's entry, whichever contact it was made for.
            let ours = loaded
                .values()
                .find(|entry| entry.key == *key && entry.added)
                .cloned();
            let added = if !holds(&held, key) {
                if full {
                    continue;
                }
                if let Err(error) = radio.set_contact(key, name).await {
                    failed = Some(error);
                    full = true;
                    continue;
                }
                log::info!("a contact's radio was added to the radio's contacts");
                true
            } else if let Some(ours) = ours {
                // Renamed when the record is, and only then: a name the user gave the entry in another app stays.
                if ours.name != *name
                    && let Err(error) = radio.set_contact(key, name).await
                {
                    failed = Some(error);
                    continue;
                }
                true
            } else {
                false
            };
            // The radio was let go meanwhile: nothing more is kept or added.
            if self.attached().is_none() {
                break;
            }
            let entry = LoadedContact {
                key: key.clone(),
                name: name.clone(),
                added,
            };
            loaded.insert(contact.clone(), entry.clone());
            if let Err(error) = store.set_loaded_contact(own_key, contact, Some(entry)) {
                log::warn!("could not note a radio contact: {error}");
            }
        }
        failed.map_or(Ok(()), Err)
    }

    fn attached(&self) -> MutexGuard<'_, Option<Attached>> {
        self.attached.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn holds(contacts: &[RadioContact], key: &str) -> bool {
    contacts
        .iter()
        .any(|contact| contact.public_key.eq_ignore_ascii_case(key))
}

/// Whether a chat with `members` is the direct chat of `account` and `contact`: those two and nobody else. Only such a
/// chat gets radio records.
fn is_direct(members: &[(String, u32)], account: &str, contact: &str) -> bool {
    members.len() == 2
        && [account, contact].iter().all(|wanted| {
            members
                .iter()
                .any(|(member, _)| member.eq_ignore_ascii_case(wanted))
        })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
        })
}

/// The chat whose records are read again after `event`, for `account`: one that was joined, has a new epoch, or whose
/// state changed.
pub fn chat_to_sync(event: &MarmotAppEvent, account: &str) -> Option<String> {
    let (event_account, group_id) = match event {
        MarmotAppEvent::GroupJoined {
            account_id_hex,
            group_id,
            ..
        }
        | MarmotAppEvent::GroupStateUpdated {
            account_id_hex,
            group_id,
            ..
        } => (account_id_hex, group_id),
        MarmotAppEvent::GroupEvent(raised) => match &raised.event {
            GroupEvent::EpochChanged { group_id, .. }
            | GroupEvent::GroupStateChanged { group_id, .. } => (&raised.account_id_hex, group_id),
            _ => return None,
        },
        _ => return None,
    };
    event_account
        .eq_ignore_ascii_case(account)
        .then(|| hex::encode(group_id.as_slice()))
}

/// The chat of `account` where MDK dropped a change it was given, after `event`: a queued change refused, one not
/// delivered, or a change to the components that lost to another member's and is not sent again. What was on its way
/// there ([`RadioRecords::forget_writes`]) is written again if still wanted.
pub fn write_dropped(event: &MarmotAppEvent, account: &str) -> Option<String> {
    let (event_account, group_id) = match event {
        MarmotAppEvent::GroupChangeSuperseded {
            account_id_hex,
            group_id,
            kind: SupersededIntentKind::AppComponents,
            outcome,
            ..
        } if !matches!(
            outcome,
            SupersededIntentOutcome::Reissued | SupersededIntentOutcome::AlreadySatisfied
        ) =>
        {
            (account_id_hex, group_id)
        }
        MarmotAppEvent::GroupEvent(raised) => match &raised.event {
            GroupEvent::QueuedIntentRefused { group_id, .. }
            | GroupEvent::GroupChangeNotDelivered { group_id, .. } => {
                (&raised.account_id_hex, group_id)
            }
            _ => return None,
        },
        _ => return None,
    };
    event_account
        .eq_ignore_ascii_case(account)
        .then(|| hex::encode(group_id.as_slice()))
}

/// Reads a chat's records again on each of MDK's `events` that may have changed them ([`chat_to_sync`]), and every
/// [`RECORD_REFRESH`] all of them. Ends when the events end or `records` is dropped.
pub async fn follow(records: Weak<RadioRecords>, mut events: RuntimeEventsSubscription) {
    let mut refresh = tokio::time::interval(RECORD_REFRESH);
    refresh.tick().await;
    loop {
        tokio::select! {
            event = events.recv() => {
                let Some(event) = event else { return };
                let Some(records) = records.upgrade() else { return };
                let account = records.state.account();
                let dropped = write_dropped(&event, account);
                if let Some(chat_id) = &dropped {
                    records.forget_writes(Some(chat_id));
                }
                if let Some(chat_id) = dropped.or_else(|| chat_to_sync(&event, account)) {
                    records.chat_changed(&chat_id).await;
                }
            }
            _ = refresh.tick() => {
                let Some(records) = records.upgrade() else { return };
                // Also what MDK lost without a word, such as a queued change that a restart of its worker dropped.
                records.forget_writes(None);
                records.refresh().await;
            }
        }
    }
}

/// The direct chats' state of one account, as MDK keeps it.
pub struct MdkChatState {
    runtime: MarmotAppRuntime,
    /// In lowercase hex.
    account: String,
}

impl MdkChatState {
    pub fn new(runtime: MarmotAppRuntime, account: &str) -> Self {
        Self {
            runtime,
            account: account.to_ascii_lowercase(),
        }
    }
}

fn group(chat_id: &str) -> Result<GroupId, ChatStateError> {
    hex::decode(chat_id)
        .map(GroupId::new)
        .map_err(|_| ChatStateError("not a chat's id".to_owned()))
}

fn failed(error: impl std::fmt::Display) -> ChatStateError {
    ChatStateError(error.to_string())
}

#[async_trait]
impl ChatState for MdkChatState {
    fn account(&self) -> &str {
        &self.account
    }

    async fn direct_chats(&self) -> Result<Vec<String>, ChatStateError> {
        let chats = self
            .runtime
            .chat_list(&self.account, true)
            .map_err(failed)?;
        Ok(chats
            .into_iter()
            .filter(|chat| {
                chat.conversation_kind == ChatConversationKind::Direct
                    && !chat.pending_confirmation
                    && chat.self_membership == SelfMembership::Member
            })
            .map(|chat| chat.group_id_hex)
            .collect())
    }

    async fn members(&self, chat_id: &str) -> Result<Members, ChatStateError> {
        let roster = self
            .runtime
            .group_roster(&self.account, &group(chat_id)?)
            .await
            .map_err(failed)?;
        if roster.lifecycle_state != AppGroupLifecycleState::Stable {
            return Err(ChatStateError("a change to the chat waits".to_owned()));
        }
        let mut members: Members = roster
            .members
            .into_iter()
            .map(|member| {
                (
                    member.member_id_hex.to_ascii_lowercase(),
                    member.device_count,
                )
            })
            .collect();
        members.sort();
        Ok(members)
    }

    async fn component(&self, chat_id: &str, id: u16) -> Result<Option<Vec<u8>>, ChatStateError> {
        self.runtime
            .group_app_component(&self.account, &group(chat_id)?, id)
            .await
            .map_err(failed)
    }

    async fn set_component(
        &self,
        chat_id: &str,
        id: u16,
        data: Vec<u8>,
    ) -> Result<(), ChatStateError> {
        self.runtime
            .update_app_component(&self.account, &group(chat_id)?, id, data)
            .await
            .map(|_| ())
            .map_err(failed)
    }
}

#[cfg(test)]
#[path = "records_tests.rs"]
mod tests;
