//! The paired radio's contacts (#35): the core puts each contact's radio into them, so that the
//! radio can send to it and read what it sends. Nobody has to add anyone in the stock MeshCore
//! app, and neither radio has to hear the other announce itself first.
//!
//! - **What is added.** The MeshCore radio that the record of each contact in a direct chat
//!   names, under the name the record gives it.
//! - **When.** When the radio is attached, when a chat or a contact's record changes, every
//!   minute while there is a radio, and before the first message to a contact.
//! - **Replacing.** When a contact's record names another radio, the old entry goes and the new
//!   one comes. A new name renames the entry, which keeps its route.
//! - **Only the app's own entries** are renamed or taken off. An entry the radio held already,
//!   from an advert or another app, is left as it is.
//! - **Not covered.** Swapping contacts in and out of a full table. The radio refuses a new
//!   contact then, and the core tries again later.
//!
//! None of this puts anything on the air. How MeshCore finds the path for the first message:
//! `docs/radio.md`.

use std::collections::HashSet;
use std::sync::Arc;

use super::Core;
use crate::radio::{Mesh, Radio, RadioContact, RadioError, contact_name};
use crate::radio_store::LoadedContact;

/// A contact's radio, as their records have it.
struct Wanted {
    contact: String,
    key: String,
    name: String,
}

impl Core {
    /// Brings the paired radio's contacts up to date with the contacts' records. A radio that
    /// fails or refuses is tried again the next time.
    pub(super) async fn load_radio_contacts(&self) {
        let _one_at_a_time = self.inner.radio.loading.lock().await;
        let Some((radio, own_key)) = self.contact_list() else {
            return;
        };
        let wanted = self.wanted_contacts(&own_key);
        if wanted.is_empty() {
            return;
        }
        if let Err(error) = self
            .update_contacts(radio.as_ref(), &own_key, &wanted)
            .await
        {
            log::warn!("could not update the radio's contacts: {error}");
        }
    }

    /// Loads the radio's contacts if the radio of the contact `contact` isn't known to be among
    /// them yet: before a message to them, which can follow their record at once.
    pub(super) async fn load_radio_contact(&self, contact: &str, key: &str) {
        let Some((_, own_key)) = self.contact_list() else {
            return;
        };
        let loaded = self.inner.radio_store.loaded_contacts(&own_key);
        if loaded.get(contact).is_none_or(|entry| entry.key != key) {
            self.load_radio_contacts().await;
        }
    }

    /// The radio whose contacts the core keeps, and its public key: a connected MeshCore radio.
    fn contact_list(&self) -> Option<(Arc<dyn Radio>, String)> {
        self.attached()
            .as_ref()
            .filter(|attached| attached.connected && attached.info.mesh == Mesh::MeshCore)
            .map(|attached| {
                (
                    Arc::clone(&attached.radio),
                    attached.info.public_key.to_ascii_lowercase(),
                )
            })
    }

    /// The radios of the contacts in direct chats (#125), one for each contact that has a
    /// MeshCore radio.
    fn wanted_contacts(&self, own_key: &str) -> Vec<Wanted> {
        let mut contacts: Vec<String> = self
            .state()
            .chats
            .iter()
            .filter(|chat| chat.state.is_direct())
            .map(|chat| chat.contact.public_key.clone())
            .collect();
        contacts.sort();
        contacts.dedup();
        contacts
            .into_iter()
            .filter_map(|contact| {
                let store = &self.inner.radio_store;
                let radio = store
                    .contact_radio(&contact)
                    .filter(|radio| radio.mesh == Mesh::MeshCore.name())?;
                // A radio is no contact of its own.
                if radio.key.eq_ignore_ascii_case(own_key) {
                    return None;
                }
                let name = store
                    .contact_radio_name(&contact, &radio.key)
                    .map(|name| contact_name(&name))
                    .filter(|name| !name.is_empty())
                    // A version 0 record names none: the start of the key, as MeshCore shows
                    // radios without a name.
                    .unwrap_or_else(|| radio.key.chars().take(12).collect());
                Some(Wanted {
                    contact,
                    key: radio.key,
                    name,
                })
            })
            .collect()
    }

    async fn update_contacts(
        &self,
        radio: &dyn Radio,
        own_key: &str,
        wanted: &[Wanted],
    ) -> Result<(), RadioError> {
        let store = &self.inner.radio_store;
        let mut held = radio.contacts().await?;
        // One entry that fails doesn't stop the others. But once the radio refuses a new
        // contact, as a full one does, no more are added now: each refusal takes a few seconds
        // to come back.
        let mut failed = None;
        let mut full = false;
        // Two contacts may name one radio: the first one's name counts.
        let mut seen = HashSet::new();
        for wanted_one in wanted {
            let Wanted { contact, key, name } = wanted_one;
            let loaded = store.loaded_contacts(own_key);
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
                .find(|entry| entry.key == *key && entry.added);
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
                // Renamed when the record is, and only then: a name the user gave the entry in
                // another app stays until then.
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
            // The radio was forgotten or the account deleted meanwhile: nothing more is kept
            // or added.
            if self.attached().is_none() {
                break;
            }
            let entry = LoadedContact {
                key: key.clone(),
                name: name.clone(),
                added,
            };
            if let Err(error) = store.set_loaded_contact(own_key, contact, entry) {
                log::warn!("could not note a radio contact: {error}");
            }
        }
        failed.map_or(Ok(()), Err)
    }
}

fn holds(contacts: &[RadioContact], key: &str) -> bool {
    contacts
        .iter()
        .any(|contact| contact.public_key.eq_ignore_ascii_case(key))
}
