//! Contacts the user saved without a chat (#176): "Add to contacts" on a person's profile. They
//! live on this device only, in `contacts.json` in the data folder, and are never published: no
//! follow list or other event names them.
//!
//! Who the user knows is as private as what they write, so the list is encrypted whole with the
//! account's data key, as kept message text is (#127), and the file is readable by its owner
//! only. A chat with a saved contact is MDK's, as any chat: removing the contact leaves it.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use serde::{Deserialize, Serialize};

use crate::private_file;
use crate::vault::{Sealed, Vault};

/// Binds the sealed list to its file: it opens only as the contact list.
const CONTEXT: &str = "contacts.json";

/// A contact the user saved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedContact {
    /// Their public key, in hex.
    pub public_key: String,
    /// The name in their profile when it was last fetched, or the pseudonym derived from their
    /// key.
    pub name: String,
    /// The address of their profile photo, when their profile has one. The avatar made from it
    /// is kept with the others (#94).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture: Option<String>,
    /// Relays where they publish, from the link they were saved from: hints for starting a
    /// chat with them later.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub relays: Vec<String>,
    /// When the user saved them, in milliseconds since the Unix epoch.
    pub saved_at: u64,
}

/// What the file holds, as far as this device could read it.
enum Kept {
    /// Not read yet: the data key may not be known until the account is.
    Unread,
    /// Oldest first.
    Read(Vec<SavedContact>),
    /// The file is there but can't be opened now. It stays as it is, and nothing is saved over
    /// it.
    Unreadable,
}

pub(crate) struct SavedContacts {
    path: PathBuf,
    vault: Arc<Vault>,
    kept: Mutex<Kept>,
}

impl SavedContacts {
    /// The contacts kept in `data_dir`, read once the account's data key is in use.
    pub(crate) fn open(data_dir: &Path, vault: Arc<Vault>) -> Self {
        let path = data_dir.join("contacts.json");
        // Left over from a crash.
        if let Err(error) = private_file::remove(&path.with_extension("json.tmp")) {
            log::warn!("could not remove a leftover of the contacts: {error}");
        }
        private_file::restrict(&path);
        Self {
            path,
            vault,
            kept: Mutex::new(Kept::Unread),
        }
    }

    /// Reads the file again when next asked: the account, and with it the data key, changed.
    pub(crate) fn reread(&self) {
        *self.lock() = Kept::Unread;
    }

    /// Every saved contact, oldest first. Empty when the file can't be read now.
    pub(crate) fn all(&self) -> Vec<SavedContact> {
        match &*self.read() {
            Kept::Read(list) => list.clone(),
            _ => Vec::new(),
        }
    }

    pub(crate) fn get(&self, public_key: &str) -> Option<SavedContact> {
        self.all()
            .into_iter()
            .find(|contact| contact.public_key == public_key)
    }

    /// Saves `contact`, or updates the one with its key, which keeps its place and when it was
    /// saved. Returns the contact as kept.
    pub(crate) fn save(&self, contact: SavedContact) -> std::io::Result<SavedContact> {
        let mut kept = self.read();
        let Kept::Read(list) = &mut *kept else {
            return Err(std::io::Error::other("the saved contacts can't be read"));
        };
        let mut updated = list.clone();
        let saved = match updated
            .iter_mut()
            .find(|known| known.public_key == contact.public_key)
        {
            Some(known) => {
                *known = SavedContact {
                    saved_at: known.saved_at,
                    ..contact
                };
                known.clone()
            }
            None => {
                updated.push(contact.clone());
                contact
            }
        };
        if updated != *list {
            self.write(&updated)?;
            *list = updated;
        }
        Ok(saved)
    }

    /// Gives a saved contact the name and photo address from their profile. Nothing happens for
    /// someone who isn't saved. Returns whether anything changed.
    pub(crate) fn update_profile(
        &self,
        public_key: &str,
        name: Option<&str>,
        picture: Option<&str>,
    ) -> bool {
        // One lock throughout, so that a contact removed meanwhile doesn't come back.
        let mut kept = self.read();
        let Kept::Read(list) = &mut *kept else {
            return false;
        };
        let mut updated = list.clone();
        let Some(known) = updated
            .iter_mut()
            .find(|contact| contact.public_key == public_key)
        else {
            return false;
        };
        if let Some(name) = name {
            known.name = name.to_owned();
        }
        known.picture = picture.map(str::to_owned);
        if updated == *list {
            return false;
        }
        match self.write(&updated) {
            Ok(()) => {
                *list = updated;
                true
            }
            Err(error) => {
                log::warn!("could not keep a contact's new profile: {error}");
                false
            }
        }
    }

    /// Removes the contact with `public_key`. Returns whether they were saved.
    pub(crate) fn remove(&self, public_key: &str) -> std::io::Result<bool> {
        let mut kept = self.read();
        let Kept::Read(list) = &mut *kept else {
            return Err(std::io::Error::other("the saved contacts can't be read"));
        };
        let updated: Vec<SavedContact> = list
            .iter()
            .filter(|contact| contact.public_key != public_key)
            .cloned()
            .collect();
        if updated.len() == list.len() {
            return Ok(false);
        }
        self.write(&updated)?;
        *list = updated;
        Ok(true)
    }

    /// Forgets every contact, as when the account is deleted.
    pub(crate) fn clear(&self) -> std::io::Result<()> {
        *self.lock() = Kept::Read(Vec::new());
        private_file::remove(&self.path.with_extension("json.tmp"))?;
        private_file::remove(&self.path)
    }

    /// The kept contacts, read from the file the first time.
    fn read(&self) -> MutexGuard<'_, Kept> {
        let mut kept = self.lock();
        if matches!(*kept, Kept::Unread) {
            *kept = self.load();
        }
        kept
    }

    fn load(&self) -> Kept {
        let json = match std::fs::read(&self.path) {
            Ok(json) => json,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Kept::Read(Vec::new());
            }
            Err(error) => {
                log::warn!("could not read the saved contacts: {error}");
                return Kept::Unreadable;
            }
        };
        let list = serde_json::from_slice::<Sealed>(&json)
            .ok()
            .and_then(|sealed| self.vault.open(&sealed, CONTEXT))
            .and_then(|plain| serde_json::from_str(&plain).ok());
        match list {
            Some(list) => Kept::Read(list),
            None => {
                log::warn!("the saved contacts can't be opened");
                Kept::Unreadable
            }
        }
    }

    fn write(&self, list: &[SavedContact]) -> std::io::Result<()> {
        let plain =
            zeroize::Zeroizing::new(serde_json::to_string(list).map_err(std::io::Error::other)?);
        let sealed = self.vault.seal(&plain, CONTEXT)?;
        let json = serde_json::to_vec(&sealed).map_err(std::io::Error::other)?;
        private_file::replace(&self.path, &json)
    }

    fn lock(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::test_vault;

    fn open(folder: &Path) -> SavedContacts {
        SavedContacts::open(folder, test_vault(folder))
    }

    fn contact(key: &str, name: &str, saved_at: u64) -> SavedContact {
        SavedContact {
            public_key: key.to_owned(),
            name: name.to_owned(),
            picture: None,
            relays: vec!["wss://relay.example".to_owned()],
            saved_at,
        }
    }

    #[test]
    fn issue_176_contacts_are_saved_listed_removed_and_kept_across_a_restart() {
        let data = tempfile::tempdir().unwrap();
        let contacts = open(data.path());
        assert!(contacts.all().is_empty());
        contacts.save(contact("k1", "Bea Holm", 1)).unwrap();
        contacts.save(contact("k2", "Emil Dahl", 2)).unwrap();
        // Saving someone again updates them in their place, and keeps when they were saved.
        let again = contacts
            .save(SavedContact {
                picture: Some("https://media.example/bea.jpg".to_owned()),
                ..contact("k1", "Bea H.", 3)
            })
            .unwrap();
        assert_eq!(again.saved_at, 1);

        let reopened = open(data.path());
        let names: Vec<String> = reopened.all().into_iter().map(|c| c.name).collect();
        assert_eq!(names, ["Bea H.", "Emil Dahl"]);
        assert_eq!(reopened.get("k1").unwrap(), again);

        assert!(reopened.update_profile("k2", Some("Emil"), None));
        assert!(!reopened.update_profile("k2", Some("Emil"), None));
        assert!(!reopened.update_profile("k3", Some("Nobody"), None));
        assert!(reopened.remove("k1").unwrap());
        assert!(!reopened.remove("k1").unwrap());
        let left: Vec<String> = open(data.path())
            .all()
            .into_iter()
            .map(|c| c.name)
            .collect();
        assert_eq!(left, ["Emil"]);

        reopened.clear().unwrap();
        reopened.clear().unwrap();
        assert!(open(data.path()).all().is_empty());
        assert!(!data.path().join("contacts.json").exists());
    }

    #[test]
    fn issue_176_the_file_names_nobody_in_plain() {
        let data = tempfile::tempdir().unwrap();
        open(data.path())
            .save(contact("4f1a", "Bea Holm", 1))
            .unwrap();
        let path = data.path().join("contacts.json");
        let file = std::fs::read_to_string(&path).unwrap();
        assert!(!file.contains("Bea") && !file.contains("4f1a"), "{file}");
        assert!(!file.contains("relay.example"), "{file}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[test]
    fn issue_176_a_file_that_cant_be_opened_is_not_saved_over() {
        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("contacts.json");
        std::fs::write(&path, b"\"not sealed\"").unwrap();
        let contacts = open(data.path());
        assert!(contacts.all().is_empty());
        assert!(contacts.save(contact("k1", "Bea Holm", 1)).is_err());
        assert!(contacts.remove("k1").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"\"not sealed\"");
    }
}
