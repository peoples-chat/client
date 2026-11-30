//! Contacts without a chat (#176): "Add to contacts" and "Message" on a person's profile.
//!
//! A saved contact is kept on this device only ([`crate::saved_contacts`]); nothing is
//! published. "Message" opens the chat with them, or starts it with the relay hints from the
//! link they were saved from. Removing a contact leaves their chats as they are.

use super::{Core, failed, now_ms};
use crate::interface::{Chat, CommandError, Contact, CoreEvent};
use crate::invite;
use crate::photo;
use crate::saved_contacts::SavedContact;

impl Core {
    /// Saves the person whose link, QR code, key or address this is as a contact, without
    /// starting a chat (#176). Their name and photo come from their profile, fetched now. Saving
    /// someone again updates them. Emits [`CoreEvent::ContactSaved`].
    pub async fn save_contact(&self, invite_link: &str) -> Result<Contact, CommandError> {
        let account = self.account()?;
        let invite = self.read_invite(invite_link).await?;
        if invite.public_key_hex == account.public_key {
            return Err(CommandError::new("That is your own invite link."));
        }
        let known = self.inner.saved_contacts.get(&invite.public_key_hex);
        let profile = self
            .inner
            .messaging
            .fetch_profile(&invite.public_key_hex, &invite.relays)
            .await;
        let (name, picture) = match profile {
            Some(profile) => (profile.name, profile.picture),
            // The relays didn't answer: what this device knows already.
            None => (None, known.as_ref().and_then(|known| known.picture.clone())),
        };
        let name = name
            .or_else(|| known.as_ref().map(|known| known.name.clone()))
            .or_else(|| self.inner.messaging.known_name(&invite.public_key_hex))
            .unwrap_or_else(|| marmot_app::default_profile_pseudonym(&invite.public_key_hex));
        let relays = if invite.relays.is_empty() {
            known.map(|known| known.relays).unwrap_or_default()
        } else {
            invite.relays.clone()
        };
        // The avatar is made and kept before the contact is, so that their view has it.
        if let Some(url) = &picture {
            self.avatar_for(url).await;
        }
        // The account may have been deleted meanwhile: then nothing is kept.
        self.account()?;
        let saved = self
            .inner
            .saved_contacts
            .save(SavedContact {
                public_key: invite.public_key_hex,
                name,
                picture,
                relays,
                saved_at: now_ms(),
            })
            .map_err(|error| failed("save the contact", error))?;
        log::info!("contact saved");
        let contact = self.saved_view(&saved);
        {
            let mut state = self.state();
            match state
                .contacts
                .iter_mut()
                .find(|known| known.public_key == contact.public_key)
            {
                Some(known) => *known = contact.clone(),
                None => state.contacts.push(contact.clone()),
            }
        }
        self.emit(CoreEvent::ContactSaved {
            contact: contact.clone(),
        });
        Ok(contact)
    }

    /// Removes the saved contact with `public_key` (#176). Their chats stay. Emits
    /// [`CoreEvent::ContactRemoved`]; removing someone who isn't saved changes nothing.
    pub async fn remove_contact(&self, public_key: &str) -> Result<(), CommandError> {
        self.account()?;
        let removed = self
            .inner
            .saved_contacts
            .remove(public_key)
            .map_err(|error| failed("remove the contact", error))?;
        if !removed {
            return Ok(());
        }
        log::info!("contact removed");
        self.state()
            .contacts
            .retain(|contact| contact.public_key != public_key);
        self.emit(CoreEvent::ContactRemoved {
            public_key: public_key.to_owned(),
        });
        Ok(())
    }

    /// "Message" (#176): opens the direct chat with the contact `public_key`, or starts it, as
    /// [`Core::add_contact`] does with their link. Emits [`CoreEvent::ChatAdded`] for a new chat.
    /// Works for a saved contact, and for anyone the user has a chat or an invitation with.
    pub async fn message_contact(&self, public_key: &str) -> Result<Chat, CommandError> {
        let account = self.account()?;
        let relays = match self.inner.saved_contacts.get(public_key) {
            Some(saved) => saved.relays,
            None if self.chat_with(public_key).is_some()
                || self.invitation_from(public_key).is_some() =>
            {
                Vec::new()
            }
            None => return Err(CommandError::new("This person is not in your contacts.")),
        };
        let invite = invite::Invite {
            public_key_hex: public_key.to_owned(),
            relays,
            token: None,
        };
        self.open_chat(&account, &invite).await
    }

    /// Puts the saved contacts into the snapshot, once the account's data key is in use.
    pub(super) fn load_saved_contacts(&self) {
        let contacts: Vec<Contact> = self
            .inner
            .saved_contacts
            .all()
            .iter()
            .map(|saved| self.saved_view(saved))
            .collect();
        self.state().contacts = contacts;
    }

    /// A saved contact as an interface shows it. The photo is the avatar kept on this device;
    /// one that isn't kept yet comes with the next refresh of the contacts' profiles.
    fn saved_view(&self, saved: &SavedContact) -> Contact {
        Contact {
            public_key: saved.public_key.clone(),
            npub: invite::contact_npub(&saved.public_key),
            name: saved.name.clone(),
            photo: saved
                .picture
                .as_deref()
                .and_then(|url| self.inner.avatars.get(url))
                .map(|avatar| photo::data_url(&avatar)),
            meshes: self.contact_meshes(&saved.public_key),
            last_heard: self.contact_last_heard(&saved.public_key),
        }
    }
}
