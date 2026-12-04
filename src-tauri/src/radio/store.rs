// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): core/src/radio_store.rs, core/src/vault.rs and
// core/src/private_file.rs. Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! What the app keeps about the radio for one account, in `radio.store` in the account's folder (docs/radio.md, "The
//! radio store"):
//!
//! - **This device's radio keys,** one for each chat and mesh, each with its number and the key's next counter. A
//!   counter is stored before its packet goes out, so that it is never used twice with one key
//!   (docs/radio-format-v0.md). A damaged file loses the keys with their counters: this device then makes new keys.
//! - **The contacts' keys,** as the chats' state has them (P15), and the keys they have held, for the inbox.
//! - **Every message that travelled by radio,** with its id and chat, and for a received one the key number and counter
//!   it came with. The ids and counters catch a replayed packet after a restart. A received one is in no other store
//!   until its relay copy arrives, so until then it keeps its text.
//!
//! **Encrypted like the rest of the account's data.** MDK keeps the account's databases with SQLCipher under keys
//! derived with HKDF-SHA256 from the account's secret and a random salt per database (`marmot-app/src/sqlcipher.rs`).
//! The radio store does the same: its key is derived from the same secret (the account's signing key, or for an
//! account with an external signer the database secret MDK keeps for it) and a random salt in the file's header, and
//! the whole file is sealed with ChaCha20-Poly1305. No secret of its own is stored anywhere, and the file goes with the
//! account's folder when the account is removed. The file is small, written whole on every change, synced, moved into
//! place, and readable by its owner only.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use marmot_account::{AccountHome, AccountHomeError, AccountSummary, ExternalSecretMode};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::{Zeroize, Zeroizing};

use super::Mesh;
use super::inbox::{ChatKeys, InboxKey, ReceivedText};
use super::keys::{RadioKey, new_radio_key, radio_key_from_hex};

/// The store's file in the account's folder.
pub const STORE_FILE: &str = "radio.store";
/// Where a file that can't be read is put aside.
const DAMAGED_FILE: &str = "radio.store.damaged";
/// Written whole, then moved into place.
const TEMPORARY_FILE: &str = "radio.store.tmp";

/// The file's first bytes: what it is, and the version of its layout.
const MAGIC: &[u8; 8] = b"PCRADIO\x01";
const SALT_BYTES: usize = 32;
const NONCE_BYTES: usize = 12;
/// Magic and salt, which the seal authenticates.
const HEADER_BYTES: usize = MAGIC.len() + SALT_BYTES;
/// Separates the store's key from MDK's keys and any other use of the account's secret.
const KEY_INFO: &[u8] = b"peoples.chat/radio-store-key/v1";

/// How long a contact's key still opens packets once a newer one has come: long enough for a packet, and its retry,
/// already on the way.
pub const OLD_KEY_GRACE_MS: u64 = 10 * 60 * 1000;
/// How many of a contact's keys a chat keeps for one mesh, the current one included.
const KEPT_KEYS: usize = 4;

/// The secret the store's key is derived from: the one MDK derives the account's database keys from. Wiped when dropped.
pub type AccountSecret = Zeroizing<[u8; 32]>;

/// Why the store of an account can't be opened.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Account(#[from] AccountHomeError),
    /// An account that can't sign has no secret here, and sends nothing by radio.
    #[error("the account has no secret on this device")]
    NoSecret,
}

/// The account's secret, as MDK derives its database keys from it: the signing key of an account with one, or the
/// database secret MDK keeps for an account with an external signer.
pub fn account_secret(
    home: &AccountHome,
    account: &AccountSummary,
) -> Result<AccountSecret, StoreError> {
    if account.local_signing {
        let keys = home.load_signing_keys(&account.label)?;
        Ok(Zeroizing::new(keys.secret_key().to_secret_bytes()))
    } else if account.external_signing {
        Ok(home.external_database_secret(&account.label, ExternalSecretMode::Existing)?)
    } else {
        Err(StoreError::NoSecret)
    }
}

/// One of this device's keys for a chat and mesh. `Debug` leaves the key out.
pub struct OwnKey {
    pub key: RadioKey,
    /// Its number among this device's keys for the chat and mesh, from 1.
    pub number: u64,
    /// When it was made, in milliseconds since the Unix epoch: later than the one before, even if the clock went back.
    pub made_at: u64,
    /// The chat's state has had it, so it may seal packets.
    pub published: bool,
}

impl std::fmt::Debug for OwnKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OwnKey")
            .field("number", &self.number)
            .field("made_at", &self.made_at)
            .field("published", &self.published)
            .finish_non_exhaustive()
    }
}

/// What one packet is sealed with.
pub struct SendingKey {
    pub key: RadioKey,
    pub number: u64,
    /// Stored as used already.
    pub counter: u64,
}

/// A contact's current key for a chat and mesh, as their record in the chat's state has it (P15).
pub struct ContactKey {
    pub key: RadioKey,
    pub number: u64,
    /// When the contact made the record, in milliseconds since the Unix epoch, by their clock.
    pub made_at: u64,
}

/// A message that travelled by radio.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RadioMessage {
    pub chat_id: String,
    /// MDK's id for the message, which its relay copy has too.
    pub id: String,
    pub outgoing: bool,
    /// The sender's account key, in hex.
    pub sender: String,
    /// Received, while MDK doesn't have the message: its text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// When the sender sent it, in milliseconds since the Unix epoch (whole seconds).
    pub sent_at: u64,
    /// The number of the key it was sealed with.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key_number: Option<u64>,
    /// Its counter under that key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counter: Option<u64>,
    /// When this device kept it, in milliseconds since the Unix epoch. It orders messages sent within the same second.
    pub kept_at: u64,
    /// The sender deleted it for everyone, and its text is gone from here too.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleted: bool,
    /// When it disappears, in milliseconds since the Unix epoch, if the chat's messages disappeared when it was sent.
    /// Its text is dropped then; its id stays, for the replay check.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    /// Its time was up, and its text is gone.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub expired: bool,
}

impl RadioMessage {
    /// A text the inbox accepted, kept at `now_ms`.
    pub fn received(text: &ReceivedText, now_ms: u64) -> Self {
        Self {
            chat_id: text.chat_id.clone(),
            id: text.message_id.clone(),
            outgoing: false,
            sender: text.sender.clone(),
            text: Some(text.text.clone()),
            sent_at: u64::from(text.sent_at) * 1000,
            key_number: Some(text.key_number),
            counter: Some(text.counter),
            kept_at: now_ms,
            deleted: false,
            expires_at: None,
            expired: false,
        }
    }

    /// Whether the store still keeps the message's text.
    pub fn holds_text(&self) -> bool {
        self.text.is_some()
    }
}

/// This device's current key for one chat and mesh, as stored. No `Debug`, and wiped when dropped.
#[derive(Clone, Serialize, Deserialize)]
struct StoredOwnKey {
    /// In hex.
    key: String,
    number: u64,
    made_at: u64,
    /// The counter of the next packet sealed with the key.
    next_counter: u64,
    published: bool,
}

impl Drop for StoredOwnKey {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

/// A key that a contact's record has held. No `Debug`, and wiped when dropped.
#[derive(Serialize, Deserialize)]
struct StoredContactKey {
    mesh: String,
    /// In hex.
    key: String,
    number: u64,
    /// Once the record no longer held it: when the contact made the record after it, by their clock, and when this
    /// device got that, both in milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    replaced: Option<(u64, u64)>,
}

impl Drop for StoredContactKey {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

/// A chat's contact and the keys their records have held, oldest first.
#[derive(Serialize, Deserialize)]
struct StoredContact {
    contact: String,
    keys: Vec<StoredContactKey>,
}

#[derive(Default, Serialize, Deserialize)]
struct Data {
    /// Chat → mesh → this device's current key.
    #[serde(default)]
    own_keys: BTreeMap<String, BTreeMap<String, StoredOwnKey>>,
    /// Chat → its contact and their keys.
    #[serde(default)]
    contacts: BTreeMap<String, StoredContact>,
    /// Oldest first.
    #[serde(default)]
    messages: Vec<RadioMessage>,
}

/// The radio store of one account. See the module's documentation.
pub struct RadioStore {
    folder: PathBuf,
    /// The file's salt and the key derived with it.
    salt: [u8; SALT_BYTES],
    key: Zeroizing<[u8; 32]>,
    data: Mutex<Data>,
}

impl RadioStore {
    /// The store of the account `account_ref` (its label, or its public key), in the account's folder, under a key
    /// derived from the account's secret.
    pub fn open_for_account(home: &AccountHome, account_ref: &str) -> Result<Self, StoreError> {
        let account = home.account(account_ref)?;
        let secret = account_secret(home, &account)?;
        // The label comes from the account's own record, which MDK checked when it wrote it.
        let folder = home.account_dir(&account.label);
        Ok(Self::open(&folder, &account, &secret))
    }

    /// The store in `folder`, the folder of `account`, under a key derived from `secret`. A file that can't be read, or
    /// doesn't open with the key, is put aside as `radio.store.damaged`: what it held is lost, and the keys with their
    /// counters, so no nonce repeats.
    pub fn open(folder: &Path, account: &AccountSummary, secret: &AccountSecret) -> Self {
        let path = folder.join(STORE_FILE);
        // Left over from a crash.
        if let Err(error) = remove(&folder.join(TEMPORARY_FILE)) {
            log::warn!("could not remove a leftover of the radio store: {error}");
        }
        let opened = match std::fs::read(&path) {
            Ok(bytes) => {
                let opened = unseal(&bytes, account, secret);
                if opened.is_none() {
                    // Never the contents: they could quote a key.
                    log::error!("the radio store is damaged, and is put aside");
                    if let Err(error) = std::fs::rename(&path, folder.join(DAMAGED_FILE)) {
                        log::warn!("could not put the damaged radio store aside: {error}");
                    }
                }
                opened
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => {
                log::error!("could not read the radio store: {error}");
                None
            }
        };
        let (salt, key, data) = opened.unwrap_or_else(|| {
            let mut salt = [0; SALT_BYTES];
            getrandom::fill(&mut salt).expect("the system's randomness");
            let key = derive_key(account, secret, &salt);
            (salt, key, Data::default())
        });
        Self {
            folder: folder.to_owned(),
            salt,
            key,
            data: Mutex::new(data),
        }
    }

    /// The file the store keeps.
    pub fn path(&self) -> PathBuf {
        self.folder.join(STORE_FILE)
    }

    /// This device's current key for the chat `chat_id` and `mesh`.
    pub fn own_key(&self, chat_id: &str, mesh: Mesh) -> Option<OwnKey> {
        let data = self.lock();
        let own = data.own_keys.get(chat_id)?.get(mesh.name())?;
        Some(OwnKey {
            key: radio_key_from_hex(&own.key)?,
            number: own.number,
            made_at: own.made_at,
            published: own.published,
        })
    }

    /// Makes a new random key for the chat `chat_id` and `mesh`, which replaces the current one, and keeps it before this
    /// returns. It has the next number, is made later than the one before even if the clock went back, starts at
    /// counter 0, and seals nothing until the chat's state has had it ([`Self::set_published`]).
    pub fn new_own_key(&self, chat_id: &str, mesh: Mesh, now_ms: u64) -> std::io::Result<OwnKey> {
        let mut data = self.lock();
        let before = data
            .own_keys
            .get(chat_id)
            .and_then(|keys| keys.get(mesh.name()));
        let number = before.map_or(1, |before| before.number + 1);
        let made_at = before.map_or(now_ms, |before| now_ms.max(before.made_at + 1));
        let key = new_radio_key();
        data.own_keys.entry(chat_id.to_owned()).or_default().insert(
            mesh.name().to_owned(),
            StoredOwnKey {
                key: hex::encode(key.as_slice()),
                number,
                made_at,
                next_counter: 0,
                published: false,
            },
        );
        self.save(&data)?;
        Ok(OwnKey {
            key,
            number,
            made_at,
            published: false,
        })
    }

    /// Notes that the chat's state has this device's key number `number` for `mesh`: if that is the current one, it
    /// may seal packets. Returns whether that changed anything.
    pub fn set_published(&self, chat_id: &str, mesh: Mesh, number: u64) -> std::io::Result<bool> {
        let mut data = self.lock();
        let Some(own) = data
            .own_keys
            .get_mut(chat_id)
            .and_then(|keys| keys.get_mut(mesh.name()))
            .filter(|own| own.number == number && !own.published)
        else {
            return Ok(false);
        };
        own.published = true;
        self.save(&data)?;
        Ok(true)
    }

    /// The key and counter for the next packet in the chat `chat_id` over `mesh`, the counter stored as used before this
    /// returns. Nothing while the chat's state hasn't had the current key.
    pub fn take_counter(&self, chat_id: &str, mesh: Mesh) -> std::io::Result<Option<SendingKey>> {
        let mut data = self.lock();
        let Some(own) = data
            .own_keys
            .get_mut(chat_id)
            .and_then(|keys| keys.get_mut(mesh.name()))
            .filter(|own| own.published)
        else {
            return Ok(None);
        };
        let Some(key) = radio_key_from_hex(&own.key) else {
            return Ok(None);
        };
        let sending = SendingKey {
            key,
            number: own.number,
            counter: own.next_counter,
        };
        own.next_counter += 1;
        self.save(&data)?;
        Ok(Some(sending))
    }

    /// Keeps `current` as the key that the state of the chat `chat_id` has for its contact `contact` on `mesh`, or none.
    /// A key no record holds any more is replaced from `now_ms`, and still opens what was sent before the newer one for
    /// [`OLD_KEY_GRACE_MS`]. A key of this device's own, sent back to it, is never taken: it would open its own packets.
    /// Another contact in the chat starts with no keys. Returns whether anything changed.
    pub fn set_contact_key(
        &self,
        chat_id: &str,
        contact: &str,
        mesh: Mesh,
        current: Option<ContactKey>,
        now_ms: u64,
    ) -> std::io::Result<bool> {
        let mut data = self.lock();
        let current = current.filter(|current| !is_own_key(&data, &current.key));
        if current.is_none() && !data.contacts.contains_key(chat_id) {
            return Ok(false);
        }
        let held = current
            .as_ref()
            .map(|current| hex::encode(current.key.as_slice()));
        let made = current.as_ref().map_or(now_ms, |current| current.made_at);
        let mesh = mesh.name();

        let stored = data
            .contacts
            .entry(chat_id.to_owned())
            .or_insert_with(|| StoredContact {
                contact: contact.to_owned(),
                keys: Vec::new(),
            });
        let mut changed = false;
        if stored.contact != contact {
            stored.contact = contact.to_owned();
            stored.keys.clear();
            changed = true;
        }
        let keys = &mut stored.keys;
        for kept in keys.iter_mut().filter(|kept| kept.mesh == mesh) {
            if Some(&kept.key) != held.as_ref() && kept.replaced.is_none() {
                kept.replaced = Some((made, now_ms));
                changed = true;
            }
        }
        if let (Some(current), Some(held)) = (&current, held)
            && !keys
                .iter()
                .any(|kept| kept.mesh == mesh && kept.key == held)
        {
            keys.push(StoredContactKey {
                mesh: mesh.to_owned(),
                key: held,
                number: current.number,
                replaced: None,
            });
            changed = true;
        }
        let of_mesh = keys.iter().filter(|kept| kept.mesh == mesh).count();
        let mut excess = of_mesh.saturating_sub(KEPT_KEYS);
        // The oldest replaced ones go.
        keys.retain(|kept| {
            let drop = excess > 0 && kept.mesh == mesh && kept.replaced.is_some();
            excess -= usize::from(drop);
            !drop
        });
        if !changed {
            return Ok(false);
        }
        self.save(&data)?;
        Ok(true)
    }

    /// The contact's keys that open packets in the chat `chat_id` over `mesh` at `now_ms`: the current one, and those
    /// replaced less than [`OLD_KEY_GRACE_MS`] ago.
    pub fn receiving_keys(&self, chat_id: &str, mesh: Mesh, now_ms: u64) -> Vec<InboxKey> {
        let data = self.lock();
        data.contacts
            .get(chat_id)
            .map(|stored| receiving_keys(stored, mesh, now_ms))
            .unwrap_or_default()
    }

    /// Every chat with a contact key that opens packets over `mesh` at `now_ms`, as the inbox takes them.
    pub fn chat_keys(&self, mesh: Mesh, now_ms: u64) -> Vec<ChatKeys> {
        let data = self.lock();
        data.contacts
            .iter()
            .map(|(chat_id, stored)| ChatKeys {
                chat_id: chat_id.clone(),
                contact: stored.contact.clone(),
                keys: receiving_keys(stored, mesh, now_ms),
            })
            .filter(|chat| !chat.keys.is_empty())
            .collect()
    }

    /// Keeps `message`. Returns false, and keeps nothing, if a message with its id is kept already.
    pub fn add_message(&self, message: RadioMessage) -> std::io::Result<bool> {
        let mut data = self.lock();
        if data.messages.iter().any(|known| known.id == message.id) {
            return Ok(false);
        }
        data.messages.push(message);
        self.save(&data)?;
        Ok(true)
    }

    pub fn message(&self, id: &str) -> Option<RadioMessage> {
        self.lock()
            .messages
            .iter()
            .find(|known| known.id == id)
            .cloned()
    }

    /// Every message kept, oldest first.
    pub fn messages(&self) -> Vec<RadioMessage> {
        self.lock().messages.clone()
    }

    /// The chat's messages that travelled by radio, oldest first.
    pub fn messages_in(&self, chat_id: &str) -> Vec<RadioMessage> {
        self.lock()
            .messages
            .iter()
            .filter(|message| message.chat_id == chat_id)
            .cloned()
            .collect()
    }

    /// The messages whose text is still kept.
    pub fn messages_with_text(&self) -> Vec<RadioMessage> {
        self.lock()
            .messages
            .iter()
            .filter(|message| message.holds_text())
            .cloned()
            .collect()
    }

    /// Drops the text of the message `id`, as when MDK has its relay copy, and keeps what replay checks need. Returns
    /// whether it had any.
    pub fn drop_text(&self, id: &str) -> std::io::Result<bool> {
        let mut data = self.lock();
        let Some(message) = data
            .messages
            .iter_mut()
            .find(|message| message.id == id && message.holds_text())
        else {
            return Ok(false);
        };
        message.text = None;
        self.save(&data)?;
        Ok(true)
    }

    /// Removes the text of the message `id`, which its sender deleted for everyone, and marks it deleted. Returns whether
    /// it wasn't marked yet.
    pub fn forget_text(&self, id: &str) -> std::io::Result<bool> {
        let mut data = self.lock();
        let Some(message) = data
            .messages
            .iter_mut()
            .find(|message| message.id == id && !message.deleted)
        else {
            return Ok(false);
        };
        message.text = None;
        message.deleted = true;
        self.save(&data)?;
        Ok(true)
    }

    /// Drops the text of the messages whose time is up at `now_ms`, and of those in `ids`, which MDK deleted. Their ids
    /// and counters stay, for the replay check. Returns the messages it changed.
    pub fn expire(&self, now_ms: u64, ids: &[String]) -> std::io::Result<Vec<RadioMessage>> {
        let mut data = self.lock();
        let mut changed = Vec::new();
        for message in &mut data.messages {
            let due =
                message.expires_at.is_some_and(|at| at <= now_ms) || ids.contains(&message.id);
            if due && !message.expired {
                message.expired = true;
                message.text = None;
                changed.push(message.clone());
            }
        }
        if !changed.is_empty() {
            self.save(&data)?;
        }
        Ok(changed)
    }

    /// When the next kept message's time is up, in milliseconds since the Unix epoch.
    pub fn next_expiry(&self) -> Option<u64> {
        self.lock()
            .messages
            .iter()
            .filter(|message| !message.expired)
            .filter_map(|message| message.expires_at)
            .min()
    }

    /// Forgets everything, and removes the files.
    pub fn clear(&self) -> std::io::Result<()> {
        *self.lock() = Data::default();
        for file in [TEMPORARY_FILE, DAMAGED_FILE, STORE_FILE] {
            remove(&self.folder.join(file))?;
        }
        Ok(())
    }

    /// Seals `data` and writes it whole and synced, then moves it into place, so that a crash leaves the old file or the
    /// new one: a counter that went out is never forgotten.
    fn save(&self, data: &Data) -> std::io::Result<()> {
        let json = Zeroizing::new(serde_json::to_vec(data).map_err(std::io::Error::other)?);
        let mut header = [0; HEADER_BYTES];
        header[..MAGIC.len()].copy_from_slice(MAGIC);
        header[MAGIC.len()..].copy_from_slice(&self.salt);
        let mut nonce = [0; NONCE_BYTES];
        getrandom::fill(&mut nonce).expect("the system's randomness");
        let sealed = cipher(&self.key)
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: &json,
                    aad: &header,
                },
            )
            .map_err(|_| std::io::Error::other("could not seal the radio store"))?;
        let mut bytes = Vec::with_capacity(HEADER_BYTES + NONCE_BYTES + sealed.len());
        bytes.extend_from_slice(&header);
        bytes.extend_from_slice(&nonce);
        bytes.extend_from_slice(&sealed);
        replace(&self.folder, &bytes)
    }

    fn lock(&self) -> MutexGuard<'_, Data> {
        self.data.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The salt, key and data in a store file, if it opens with `secret`.
fn unseal(
    bytes: &[u8],
    account: &AccountSummary,
    secret: &AccountSecret,
) -> Option<([u8; SALT_BYTES], Zeroizing<[u8; 32]>, Data)> {
    let (header, rest) = bytes.split_at_checked(HEADER_BYTES)?;
    if &header[..MAGIC.len()] != MAGIC {
        return None;
    }
    let salt: [u8; SALT_BYTES] = header[MAGIC.len()..].try_into().ok()?;
    let (nonce, sealed) = rest.split_at_checked(NONCE_BYTES)?;
    let key = derive_key(account, secret, &salt);
    let json = Zeroizing::new(
        cipher(&key)
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: sealed,
                    aad: header,
                },
            )
            .ok()?,
    );
    let data = serde_json::from_slice(&json).ok()?;
    Some((salt, key, data))
}

/// The store's key: HKDF-SHA256 of the account's secret with the file's salt, for this use, account and folder, as MDK
/// derives its database keys.
fn derive_key(
    account: &AccountSummary,
    secret: &AccountSecret,
    salt: &[u8; SALT_BYTES],
) -> Zeroizing<[u8; 32]> {
    let hkdf = Hkdf::<Sha256>::new(Some(salt), secret.as_slice());
    let mut info = Vec::new();
    for part in [
        KEY_INFO,
        account.label.as_bytes(),
        account.account_id_hex.as_bytes(),
    ] {
        info.extend_from_slice(&(part.len() as u64).to_be_bytes());
        info.extend_from_slice(part);
    }
    let mut key = Zeroizing::new([0; 32]);
    hkdf.expand(&info, key.as_mut())
        .expect("32 bytes are a valid HKDF output");
    key
}

fn cipher(key: &Zeroizing<[u8; 32]>) -> ChaCha20Poly1305 {
    ChaCha20Poly1305::new(Key::from_slice(key.as_slice()))
}

fn receiving_keys(stored: &StoredContact, mesh: Mesh, now_ms: u64) -> Vec<InboxKey> {
    stored
        .keys
        .iter()
        .filter(|kept| kept.mesh == mesh.name())
        .filter(|kept| {
            kept.replaced
                .is_none_or(|(_, since)| now_ms < since.saturating_add(OLD_KEY_GRACE_MS))
        })
        .filter_map(|kept| {
            Some(InboxKey {
                number: kept.number,
                key: radio_key_from_hex(&kept.key)?,
                replaced_at: kept
                    .replaced
                    .map(|(at, _)| u32::try_from(at / 1000).unwrap_or(u32::MAX)),
            })
        })
        .collect()
}

/// Whether `key` is one of this device's own current keys.
fn is_own_key(data: &Data, key: &RadioKey) -> bool {
    let key = hex::encode(key.as_slice());
    data.own_keys
        .values()
        .flat_map(BTreeMap::values)
        .any(|own| own.key == key)
}

/// Writes `bytes` as the store in `folder`, readable by the owner only: written whole and synced, then moved into place.
fn replace(folder: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::create_dir_all(folder)?;
    let temporary = folder.join(TEMPORARY_FILE);
    // A file left over from a crash would keep its own permissions.
    remove(&temporary)?;
    let mut file = create_new(&temporary)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&temporary, folder.join(STORE_FILE))
}

fn create_new(path: &Path) -> std::io::Result<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// Removes the file at `path`, if there is one.
fn remove(path: &Path) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
