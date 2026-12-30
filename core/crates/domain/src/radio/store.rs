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

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{ChaCha20Poly1305, Key, Nonce};
use hkdf::Hkdf;
use marmot_account::{AccountHome, AccountHomeError, AccountSummary, ExternalSecretMode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

use super::Mesh;
use super::inbox::{ChatKeys, InboxKey, ReceivedText};
use super::keys::{RadioKey, new_radio_key, radio_key_from_hex};
use super::record::{RadioRecord, RecordedRadio, encode_component};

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
    /// Sent: the code the other radio's confirmation of the first try carries, in hex.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ack: Option<String>,
    /// Sent: the codes of the retries' confirmations.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retry_acks: Vec<String>,
    /// Sent: the other radio confirmed it, the first try or a retry.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub confirmed: bool,
    /// Sent, and its confirmation awaited: when it is due, in milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_by: Option<u64>,
    /// Sent: no confirmation came in time, after the retry. One that comes later still confirms it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub timed_out: bool,
    /// Received: the user saw it while it was a radio row of its own (#1030). One MDK's read state passes counts as read
    /// too.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read: bool,
    /// Received: how many repeaters passed it on, 0 from a radio in direct range, as the radio told on arrival (#1081).
    /// None when it didn't tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hops: Option<u8>,
    /// Received: the signal-to-noise ratio of its last hop, in quarters of a dB, as the radio told on arrival.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snr_quarter_db: Option<i16>,
    /// Sent: when the other radio's confirmation came, in milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirmed_at: Option<u64>,
}

/// How a packet arrived, as the radio told with it: kept with the message it carried (#1081).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Arrival {
    /// [`RadioMessage::hops`].
    pub hops: Option<u8>,
    /// [`RadioMessage::snr_quarter_db`].
    pub snr_quarter_db: Option<i16>,
}

impl Arrival {
    /// From what the radio reports: the SNR in dB, which MeshCore carries in quarters.
    pub fn new(hops: Option<u8>, snr: Option<f32>) -> Self {
        Self {
            hops,
            snr_quarter_db: snr.filter(|snr| snr.is_finite()).map(|snr| {
                (snr * 4.0)
                    .round()
                    .clamp(f32::from(i16::MIN), f32::from(i16::MAX)) as i16
            }),
        }
    }
}

impl RadioMessage {
    /// A text the inbox accepted, kept at `now_ms`: when this device received it.
    pub fn received(text: &ReceivedText, arrival: Arrival, now_ms: u64) -> Self {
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
            ack: None,
            retry_acks: Vec::new(),
            confirmed: false,
            confirm_by: None,
            timed_out: false,
            read: false,
            hops: arrival.hops,
            snr_quarter_db: arrival.snr_quarter_db,
            confirmed_at: None,
        }
    }

    /// A text this device sent by radio, sealed with key `number` and `counter`: MDK has its text, so the store keeps
    /// none. Its confirmation carries `ack`, and is due by `confirm_by`.
    #[allow(clippy::too_many_arguments)] // each is a field of the message
    pub fn sent(
        chat_id: &str,
        id: &str,
        sender: &str,
        sent_at_ms: u64,
        sending: (u64, u64),
        ack: String,
        confirm_by: u64,
        now_ms: u64,
    ) -> Self {
        let (number, counter) = sending;
        Self {
            chat_id: chat_id.to_owned(),
            id: id.to_owned(),
            outgoing: true,
            sender: sender.to_owned(),
            text: None,
            sent_at: sent_at_ms,
            key_number: Some(number),
            counter: Some(counter),
            kept_at: now_ms,
            deleted: false,
            expires_at: None,
            expired: false,
            ack: Some(ack),
            retry_acks: Vec::new(),
            confirmed: false,
            confirm_by: Some(confirm_by),
            timed_out: false,
            read: false,
            hops: None,
            snr_quarter_db: None,
            confirmed_at: None,
        }
    }

    /// Whether this device sent it by radio, and still awaits its confirmation.
    pub fn awaits_confirmation(&self) -> bool {
        self.outgoing && !self.confirmed && !self.timed_out
    }

    /// Whether the store still keeps the message's text.
    pub fn holds_text(&self) -> bool {
        self.text.is_some()
    }
}

/// This device's current record for one chat and mesh: what its component in the chat's state holds for the mesh.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnRecord {
    pub record: RadioRecord,
    /// The chat's state has had it, so its key may seal packets.
    pub published: bool,
}

/// A contact's radio on one mesh, as the newest of their records in the chats' state names it, without its key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContactRadio {
    pub radio: RecordedRadio,
    /// When the record was made, in milliseconds since the Unix epoch, by the contact's clock.
    pub at: u64,
}

impl ContactRadio {
    pub fn mesh(&self) -> Option<Mesh> {
        Mesh::from_name(&self.radio.mesh)
    }

    /// The radio's public key, in hex.
    pub fn key(&self) -> &str {
        self.radio.addr.key()
    }
}

/// A contact's radio as the app last saw to it in a paired radio's contacts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoadedContact {
    /// The contact's radio's public key, in hex.
    pub key: String,
    /// The name their record gave it, as the radio holds it.
    pub name: String,
    /// The app put the entry there. Only such an entry is renamed or taken off: one the radio held already, from an
    /// advert or another app, is left as it is.
    pub added: bool,
}

/// A chat's members, each with how many devices it has there, sorted.
pub type Members = Vec<(String, u32)>;

/// A transmission the app caused.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Transmission {
    /// Milliseconds since the Unix epoch.
    pub at: u64,
    /// The packet's size on air, in bytes.
    pub bytes: usize,
    /// Its time on air, in milliseconds.
    pub airtime_ms: u64,
    pub reason: TransmissionReason,
}

/// Why the app sent something on air.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum TransmissionReason {
    /// A message the user sent.
    Message,
    /// The same message once more, because no confirmation came.
    Retry,
    /// A message the user sent to one of the radio's channels (#509).
    Channel,
}

/// How many messages the store keeps of each channel of each radio: the newest (#509).
pub const CHANNEL_HISTORY: usize = 500;

/// A message on one of a radio's channels (#509), received or sent: plain MeshCore group text, not Marmot. Kept by the
/// radio's public key and the channel's index on it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChannelMessage {
    /// The channel's index on the radio.
    pub channel: u8,
    /// The sender's name as the radio gives it, which anyone can choose; None when the text named nobody. This radio's
    /// name for one sent from here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sender: Option<String>,
    pub text: String,
    /// When the sender sent it, by the sender's clock, in milliseconds since the Unix epoch.
    pub sent_at: u64,
    /// When this device kept it, by its own clock.
    pub kept_at: u64,
    /// Sent from this device.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub outgoing: bool,
    /// Received: how many repeaters passed it on, when the radio told.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hops: Option<u8>,
    /// Received: the signal-to-noise ratio of its last hop, in quarters of a dB, when the radio told.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snr_quarter_db: Option<i16>,
}

/// The key of a radio's channel in [`Data::channel_messages`].
fn channel_key(radio: &str, channel: u8) -> String {
    format!("{}/{channel}", radio.to_ascii_lowercase())
}

/// How long the transmission log keeps an entry: long enough for a 24-hour idle run.
pub const KEEP_TRANSMISSIONS_MS: u64 = 48 * 60 * 60 * 1000;
/// The window the airtime cap counts over.
pub const AIRTIME_WINDOW_MS: u64 = 60 * 60 * 1000;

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
    /// The radio its record names. A key without one has no record.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    radio: Option<RecordedRadio>,
    /// The chat's members when the key was made: a change to them calls for a new key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    members: Option<Members>,
}

impl StoredOwnKey {
    fn record(&self) -> Option<RadioRecord> {
        let radio = self.radio.as_ref()?;
        Some(RadioRecord::new(
            radio,
            &radio_key_from_hex(&self.key)?,
            self.number,
            self.made_at,
        ))
    }

    /// The key after this one: new and random, with the next number, made later than this one even if the clock went
    /// back, from counter 0, and sealing nothing until the chat's state has had it.
    fn successor(
        &self,
        radio: Option<RecordedRadio>,
        members: Option<Members>,
        now_ms: u64,
    ) -> Self {
        Self {
            key: hex::encode(new_radio_key().as_slice()),
            number: self.number + 1,
            made_at: now_ms.max(self.made_at + 1),
            next_counter: 0,
            published: false,
            radio,
            members,
        }
    }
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
    /// Their records as the chat's state has them, those the app can't use among them. They hold keys.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    records: Vec<Value>,
}

impl Drop for StoredContact {
    fn drop(&mut self) {
        for record in &mut self.records {
            if let Some(Value::String(key)) = record.get_mut("rk") {
                key.zeroize();
            }
        }
    }
}

#[derive(Default, Serialize, Deserialize)]
struct Data {
    /// Chat → mesh → this device's current key.
    #[serde(default)]
    own_keys: BTreeMap<String, BTreeMap<String, StoredOwnKey>>,
    /// Chat → its contact and their keys.
    #[serde(default)]
    contacts: BTreeMap<String, StoredContact>,
    /// Direct chat → its contact, for every chat this device has a record in or has read one from.
    #[serde(default)]
    chats: BTreeMap<String, String>,
    /// Direct chat → its members (sorted) when this device last read them, whether it has a record there or not: a
    /// device added or gone shows as a change to them (#167).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    seen_members: BTreeMap<String, Members>,
    /// The SHA-256, in hex, of every radio key that someone outside its chat could read. Such a key seals and opens
    /// nothing any more.
    #[serde(default)]
    exposed: BTreeSet<String>,
    /// The user turned "Share my radio address" off: this device's records are in no chat's state.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    not_sharing: bool,
    /// The user turned "A contact comes within radio range" on (#1046): off unless they did.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    in_range_notices: bool,
    /// A paired radio's public key → contact's account key → the entry in that radio's contacts.
    #[serde(default)]
    loaded: BTreeMap<String, BTreeMap<String, LoadedContact>>,
    /// Oldest first.
    #[serde(default)]
    messages: Vec<RadioMessage>,
    /// What the app sent on air in the last [`KEEP_TRANSMISSIONS_MS`], oldest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    transmissions: Vec<Transmission>,
    /// The radio paired over USB, opened again by itself (#1031).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pairing: Option<Pairing>,
    /// A contact's radio's public key → when the paired radio last heard it, in milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    last_heard: BTreeMap<String, u64>,
    /// A radio's public key and a channel's index on it (`radio/index`) → its messages, oldest first, at most
    /// [`CHANNEL_HISTORY`] (#509).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    channel_messages: BTreeMap<String, Vec<ChannelMessage>>,
}

/// The radio paired over a cable, remembered so that it is opened again: at start, and after it restarts or is plugged in
/// again, on its port or on another with its USB serial number.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pairing {
    /// The port it was on last.
    pub port: String,
    /// The USB device's serial number, which goes with the radio when it is plugged in elsewhere.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial_number: Option<String>,
    /// The radio, its name and its settings, as it reported them last.
    pub radio: RecordedRadio,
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

    /// Whether the account `account_ref` has a store file: without one it has no radio message either.
    pub fn exists_for_account(home: &AccountHome, account_ref: &str) -> bool {
        home.account(account_ref)
            .is_ok_and(|account| home.account_dir(&account.label).join(STORE_FILE).exists())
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

    /// The account's folder, where the store is: the radio log goes beside it (`radio_log`, #498).
    pub fn folder(&self) -> &Path {
        &self.folder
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
        let made = match before {
            Some(before) => before.successor(before.radio.clone(), before.members.clone(), now_ms),
            None => StoredOwnKey {
                key: hex::encode(new_radio_key().as_slice()),
                number: 1,
                made_at: now_ms,
                next_counter: 0,
                published: false,
                radio: None,
                members: None,
            },
        };
        let own = OwnKey {
            key: radio_key_from_hex(&made.key).expect("a key just made"),
            number: made.number,
            made_at: made.made_at,
            published: false,
        };
        data.own_keys
            .entry(chat_id.to_owned())
            .or_default()
            .insert(mesh.name().to_owned(), made);
        self.save(&data)?;
        Ok(own)
    }

    /// This device's current record for the chat `chat_id` and `mesh`.
    pub fn own_record(&self, chat_id: &str, mesh: Mesh) -> Option<OwnRecord> {
        let data = self.lock();
        let own = data.own_keys.get(chat_id)?.get(mesh.name())?;
        Some(OwnRecord {
            record: own.record()?,
            published: own.published,
        })
    }

    /// Whether this device has a record for the chat `chat_id`, on any mesh.
    pub fn has_own_records(&self, chat_id: &str) -> bool {
        self.lock()
            .own_keys
            .get(chat_id)
            .is_some_and(|keys| keys.values().any(|own| own.radio.is_some()))
    }

    /// Brings this device's records for the direct chat `chat_id` with `contact` up to date, and keeps them before this
    /// returns. A record gets a new random key when the chat's `members` (sorted) have changed since its key was made, on
    /// every mesh, and when `radio`, its name or its settings differ from the record of its mesh. A mesh without a
    /// record gets one. `None` for `members` while they can't be read: those kept stay, and a mesh without a record gets
    /// none. Returns whether anything changed.
    pub fn keep_own_records(
        &self,
        chat_id: &str,
        contact: &str,
        radio: Option<&RecordedRadio>,
        members: Option<&[(String, u32)]>,
        now_ms: u64,
    ) -> std::io::Result<bool> {
        let mut data = self.lock();
        let mut keys = data.own_keys.get(chat_id).cloned().unwrap_or_default();
        let mut changed = false;
        if let Some(members) = members {
            for own in keys
                .values_mut()
                .filter(|own| own.radio.is_some() && own.members.as_deref() != Some(members))
            {
                *own = own.successor(own.radio.clone(), Some(members.to_vec()), now_ms);
                changed = true;
            }
        }
        if let Some(radio) = radio {
            let made = match keys.get(&radio.mesh) {
                Some(own) if own.radio.as_ref() == Some(radio) => None,
                Some(own) => Some(own.successor(
                    Some(radio.clone()),
                    own.members.clone().or_else(|| members.map(<[_]>::to_vec)),
                    now_ms,
                )),
                None => members.map(|members| StoredOwnKey {
                    key: hex::encode(new_radio_key().as_slice()),
                    number: 1,
                    made_at: now_ms,
                    next_counter: 0,
                    published: false,
                    radio: Some(radio.clone()),
                    members: Some(members.to_vec()),
                }),
            };
            if let Some(made) = made {
                keys.insert(radio.mesh.clone(), made);
                changed = true;
            }
        }
        if data.chats.get(chat_id).map(String::as_str) != Some(contact) && !keys.is_empty() {
            data.chats.insert(chat_id.to_owned(), contact.to_owned());
            changed = true;
        }
        if !changed {
            return Ok(false);
        }
        data.own_keys.insert(chat_id.to_owned(), keys);
        self.save(&data)?;
        Ok(true)
    }

    /// What this device's component of the chat `chat_id` should hold, if it has a record there: its records, one per
    /// mesh. Empty while the user doesn't share their radio address.
    pub fn own_component(&self, chat_id: &str) -> Option<Vec<u8>> {
        let data = self.lock();
        let records: Vec<RadioRecord> = data
            .own_keys
            .get(chat_id)?
            .values()
            .filter_map(StoredOwnKey::record)
            .collect();
        if records.is_empty() {
            return None;
        }
        if data.not_sharing {
            return Some(Vec::new());
        }
        Some(encode_component(&records))
    }

    /// Notes that the state of the chat `chat_id` has `component`: if that is what this device's records of the chat
    /// make, their keys may seal packets. Returns whether that changed anything.
    pub fn set_component_published(
        &self,
        chat_id: &str,
        component: &[u8],
    ) -> std::io::Result<bool> {
        let mut data = self.lock();
        if data.not_sharing {
            return Ok(false);
        }
        let Some(keys) = data.own_keys.get_mut(chat_id) else {
            return Ok(false);
        };
        let records: Vec<RadioRecord> = keys.values().filter_map(StoredOwnKey::record).collect();
        if records.is_empty() || encode_component(&records) != component {
            return Ok(false);
        }
        let mut changed = false;
        for own in keys
            .values_mut()
            .filter(|own| own.radio.is_some() && !own.published)
        {
            own.published = true;
            changed = true;
        }
        if changed {
            self.save(&data)?;
        }
        Ok(changed)
    }

    /// Whether the user shares their radio address: "Share my radio address", on unless they turned it off.
    pub fn sharing(&self) -> bool {
        !self.lock().not_sharing
    }

    /// Turns "Share my radio address" on or off. Off: this device's keys seal nothing, and its components are due to be
    /// emptied. On again: every record gets a new key, as its contact took the old one for replaced when the record went.
    /// Returns whether that changed anything.
    pub fn set_sharing(&self, sharing: bool, now_ms: u64) -> std::io::Result<bool> {
        let mut data = self.lock();
        if data.not_sharing != sharing {
            return Ok(false);
        }
        data.not_sharing = !sharing;
        for own in data
            .own_keys
            .values_mut()
            .flat_map(BTreeMap::values_mut)
            .filter(|own| own.radio.is_some())
        {
            if sharing {
                *own = own.successor(own.radio.clone(), own.members.clone(), now_ms);
            } else {
                own.published = false;
            }
        }
        self.save(&data)?;
        Ok(true)
    }

    /// Whether the user wants a notification when a contact comes within radio range while the internet is down: "A
    /// contact comes within radio range", off unless they turned it on.
    pub fn in_range_notices(&self) -> bool {
        self.lock().in_range_notices
    }

    /// Turns "A contact comes within radio range" on or off. Returns whether that changed anything.
    pub fn set_in_range_notices(&self, on: bool) -> std::io::Result<bool> {
        let mut data = self.lock();
        if data.in_range_notices == on {
            return Ok(false);
        }
        data.in_range_notices = on;
        self.save(&data)?;
        Ok(true)
    }

    /// Every chat this device has a record in or has read a contact's record from, and its contact.
    pub fn known_chats(&self) -> BTreeMap<String, String> {
        self.lock().chats.clone()
    }

    /// The members of the direct chat `chat_id` when this device last noted them ([`Self::note_members`]), if it has.
    pub fn seen_members(&self, chat_id: &str) -> Option<Members> {
        self.lock().seen_members.get(chat_id).cloned()
    }

    /// Notes `members` as those of the direct chat `chat_id`, once what their change calls for is done.
    pub fn note_members(&self, chat_id: &str, members: &[(String, u32)]) -> std::io::Result<()> {
        let mut data = self.lock();
        if data.seen_members.get(chat_id).map(Vec::as_slice) == Some(members) {
            return Ok(());
        }
        data.seen_members
            .insert(chat_id.to_owned(), members.to_vec());
        self.save(&data)
    }

    /// Someone who is neither the account nor its contact is in the chat `chat_id`, so they could read the radio keys in
    /// its state: those of `in_state`, in hex, this device's keys the state has had, and the contact's keys it has held.
    ///
    /// If any of them is new here: none of them seals or opens anything again, the contact's records of the chat are
    /// forgotten, and this device gets new keys in this chat and in `others`, the contact's other direct chats, which are
    /// then due to be written. Returns whether that happened.
    pub fn expose(
        &self,
        chat_id: &str,
        in_state: &[String],
        others: &[String],
        now_ms: u64,
    ) -> std::io::Result<bool> {
        let mut data = self.lock();
        let own = data.own_keys.get(chat_id).into_iter().flatten();
        let held = data
            .contacts
            .get(chat_id)
            .into_iter()
            .flat_map(|stored| &stored.keys);
        let new: BTreeSet<String> = own
            .filter(|(_, own)| own.published)
            .map(|(_, own)| own.key.as_str())
            .chain(held.map(|kept| kept.key.as_str()))
            .chain(in_state.iter().map(String::as_str))
            .map(digest)
            .filter(|key| !data.exposed.contains(key))
            .collect();
        if new.is_empty() {
            return Ok(false);
        }
        data.exposed.extend(new);
        data.contacts.remove(chat_id);
        for chat_id in std::iter::once(chat_id).chain(others.iter().map(String::as_str)) {
            for own in data
                .own_keys
                .get_mut(chat_id)
                .into_iter()
                .flat_map(BTreeMap::values_mut)
            {
                *own = own.successor(own.radio.clone(), own.members.clone(), now_ms);
            }
        }
        self.save(&data)?;
        Ok(true)
    }

    /// Keeps `records` as what the state of the direct chat `chat_id` has for its contact `contact`. The key of a record
    /// is the contact's current one for its mesh; a key no record holds any more is replaced from `now_ms`, and still
    /// opens what was sent before the newer one for [`OLD_KEY_GRACE_MS`]. A key of this device's own, or one someone
    /// outside its chat could read, is never taken. Returns whether anything changed.
    pub fn set_contact_records(
        &self,
        chat_id: &str,
        contact: &str,
        records: Vec<Value>,
        now_ms: u64,
    ) -> std::io::Result<bool> {
        let mut data = self.lock();
        if data
            .contacts
            .get(chat_id)
            .is_some_and(|known| known.contact == contact && known.records == records)
        {
            return Ok(false);
        }
        let usable = usable_records(&data, &records);
        data.chats.insert(chat_id.to_owned(), contact.to_owned());
        let stored = contact_entry(&mut data, chat_id, contact);
        for mesh in [Mesh::MeshCore, Mesh::Meshtastic] {
            let record = usable.iter().find(|record| record.mesh == mesh.name());
            let held = record.map(|record| (record.rk.clone(), record.rkn));
            let made = record.map_or(now_ms, |record| record.at);
            replace_keys(&mut stored.keys, mesh.name(), held, made, now_ms);
        }
        stored.records = records;
        self.save(&data)?;
        Ok(true)
    }

    /// The contact's records in the chat `chat_id`, as they came.
    pub fn contact_records(&self, chat_id: &str) -> Vec<Value> {
        self.lock()
            .contacts
            .get(chat_id)
            .map_or_else(Vec::new, |known| known.records.clone())
    }

    /// The contact's usable record in the chat `chat_id` for `mesh`. Its key is the one their packets on that mesh are
    /// opened with, unless it is this device's own or someone outside the chat could read it.
    pub fn contact_record(&self, chat_id: &str, mesh: Mesh) -> Option<RadioRecord> {
        let data = self.lock();
        usable_records(&data, &data.contacts.get(chat_id)?.records)
            .into_iter()
            .find(|record| record.mesh == mesh.name())
    }

    /// The radios of the contact whose account key is `contact`, one for each mesh, from the newest of their records in
    /// the chats' state. MeshCore, the mesh that carries messages, first.
    pub fn contact_radios(&self, contact: &str) -> Vec<ContactRadio> {
        let data = self.lock();
        let mut radios: BTreeMap<String, ContactRadio> = BTreeMap::new();
        let records = data
            .contacts
            .values()
            .filter(|known| known.contact == contact)
            .flat_map(|known| usable_records(&data, &known.records));
        for record in records {
            if radios
                .get(&record.mesh)
                .is_none_or(|known| record.at > known.at)
            {
                radios.insert(
                    record.mesh.clone(),
                    ContactRadio {
                        radio: record.radio(),
                        at: record.at,
                    },
                );
            }
        }
        let mut radios: Vec<ContactRadio> = radios.into_values().collect();
        radios.sort_by_key(|radio| radio.mesh() != Some(Mesh::MeshCore));
        radios
    }

    /// The contact whose records name the radio with the public key `radio`, in hex.
    pub fn contact_with_radio(&self, radio: &str) -> Option<String> {
        let contacts: BTreeSet<String> = self
            .lock()
            .contacts
            .values()
            .map(|known| known.contact.clone())
            .collect();
        contacts.into_iter().find(|contact| {
            self.contact_radios(contact)
                .iter()
                .any(|known| known.key().eq_ignore_ascii_case(radio))
        })
    }

    /// Every contact that has a record in a chat's state.
    pub fn contacts_with_records(&self) -> BTreeSet<String> {
        self.lock()
            .contacts
            .values()
            .filter(|known| !known.records.is_empty())
            .map(|known| known.contact.clone())
            .collect()
    }

    /// The entries the app saw to in the contacts of the radio with the public key `radio`, by contact.
    pub fn loaded_contacts(&self, radio: &str) -> BTreeMap<String, LoadedContact> {
        self.lock()
            .loaded
            .get(&radio.to_ascii_lowercase())
            .cloned()
            .unwrap_or_default()
    }

    /// Keeps `entry` as what the radio with the public key `radio` holds for `contact`, or that it holds nothing.
    pub fn set_loaded_contact(
        &self,
        radio: &str,
        contact: &str,
        entry: Option<LoadedContact>,
    ) -> std::io::Result<()> {
        let mut data = self.lock();
        let loaded = data.loaded.entry(radio.to_ascii_lowercase()).or_default();
        if loaded.get(contact) == entry.as_ref() {
            return Ok(());
        }
        match entry {
            Some(entry) => loaded.insert(contact.to_owned(), entry),
            None => loaded.remove(contact),
        };
        self.save(&data)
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
        let current = current
            .map(|current| {
                (
                    hex::encode(current.key.as_slice()),
                    current.number,
                    current.made_at,
                )
            })
            .filter(|(key, ..)| {
                !is_own_key_hex(&data, key) && !data.exposed.contains(&digest(key))
            });
        if current.is_none() && !data.contacts.contains_key(chat_id) {
            return Ok(false);
        }
        let made = current.as_ref().map_or(now_ms, |(_, _, made)| *made);
        let held = current.map(|(key, number, _)| (key, number));
        let reset = data
            .contacts
            .get(chat_id)
            .is_some_and(|stored| stored.contact != contact);
        let stored = contact_entry(&mut data, chat_id, contact);
        let changed = replace_keys(&mut stored.keys, mesh.name(), held, made, now_ms) || reset;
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

    /// Marks the received message `id` of the chat `chat_id` read, and every received one of the chat kept before it
    /// (by the sender's time, then by when it was kept). Returns false, and marks nothing, when the chat has no received
    /// message with that id.
    pub fn mark_read(&self, chat_id: &str, id: &str) -> std::io::Result<bool> {
        let mut data = self.lock();
        let Some(through) = data
            .messages
            .iter()
            .find(|message| message.chat_id == chat_id && message.id == id && !message.outgoing)
            .map(|message| (message.sent_at, message.kept_at))
        else {
            return Ok(false);
        };
        let mut changed = false;
        for message in &mut data.messages {
            if message.chat_id == chat_id
                && !message.outgoing
                && !message.read
                && (message.sent_at, message.kept_at) <= through
            {
                message.read = true;
                changed = true;
            }
        }
        if changed {
            self.save(&data)?;
        }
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

    /// Marks the sent message whose confirmation carries `ack` as confirmed, and returns it: the code of its first try or
    /// of a retry, also after it timed out. Nothing for a code that isn't known, or a message confirmed already. `now_ms`
    /// is kept as when it was confirmed.
    pub fn confirm(&self, ack: &str, now_ms: u64) -> std::io::Result<Option<RadioMessage>> {
        let mut data = self.lock();
        let Some(message) = data.messages.iter_mut().rev().find(|message| {
            message.outgoing
                && !message.confirmed
                && (message.ack.as_deref() == Some(ack)
                    || message.retry_acks.iter().any(|code| code == ack))
        }) else {
            return Ok(None);
        };
        message.confirmed = true;
        message.confirmed_at = Some(now_ms);
        message.confirm_by = None;
        let confirmed = message.clone();
        self.save(&data)?;
        Ok(Some(confirmed))
    }

    /// Notes a retry of the sent message `id`: its confirmation carries `ack`, and is due by `confirm_by`. Returns false,
    /// and notes nothing, for a message that is confirmed or timed out already, or unknown.
    pub fn retried(&self, id: &str, ack: String, confirm_by: u64) -> std::io::Result<bool> {
        let mut data = self.lock();
        let Some(message) = data
            .messages
            .iter_mut()
            .find(|message| message.id == id && message.awaits_confirmation())
        else {
            return Ok(false);
        };
        message.retry_acks.push(ack);
        message.confirm_by = Some(confirm_by);
        self.save(&data)?;
        Ok(true)
    }

    /// Marks the sent message `id` as timed out, and returns it. Nothing for a message that is confirmed or timed out
    /// already, or unknown.
    pub fn time_out(&self, id: &str) -> std::io::Result<Option<RadioMessage>> {
        let mut data = self.lock();
        let Some(message) = data
            .messages
            .iter_mut()
            .find(|message| message.id == id && message.awaits_confirmation())
        else {
            return Ok(None);
        };
        message.timed_out = true;
        message.confirm_by = None;
        let timed_out = message.clone();
        self.save(&data)?;
        Ok(Some(timed_out))
    }

    /// After a start: marks the sent messages whose confirmation was due by `now_ms` as timed out, and returns those still
    /// awaited. Retries don't outlive the app.
    pub fn after_restart(&self, now_ms: u64) -> std::io::Result<Vec<RadioMessage>> {
        let mut data = self.lock();
        let mut changed = false;
        let mut awaited = Vec::new();
        for message in data
            .messages
            .iter_mut()
            .filter(|message| message.awaits_confirmation())
        {
            match message.confirm_by {
                Some(due) if due > now_ms => awaited.push(message.clone()),
                _ => {
                    message.timed_out = true;
                    message.confirm_by = None;
                    changed = true;
                }
            }
        }
        if changed {
            self.save(&data)?;
        }
        Ok(awaited)
    }

    /// Logs a transmission the app caused at `now_ms`, and forgets those older than [`KEEP_TRANSMISSIONS_MS`].
    pub fn log_transmission(&self, transmission: Transmission, now_ms: u64) -> std::io::Result<()> {
        let mut data = self.lock();
        data.transmissions
            .retain(|known| known.at.saturating_add(KEEP_TRANSMISSIONS_MS) > now_ms);
        data.transmissions.push(transmission);
        self.save(&data)
    }

    /// The transmissions the app caused since `since_ms`, oldest first.
    pub fn transmissions_since(&self, since_ms: u64) -> Vec<Transmission> {
        self.lock()
            .transmissions
            .iter()
            .filter(|transmission| transmission.at >= since_ms)
            .cloned()
            .collect()
    }

    /// The airtime the app used in the hour before `now_ms`, in milliseconds, and when the oldest of it drops out of the
    /// hour.
    pub fn airtime_used(&self, now_ms: u64) -> (u64, Option<u64>) {
        let data = self.lock();
        let in_hour: Vec<&Transmission> = data
            .transmissions
            .iter()
            .filter(|transmission| transmission.at.saturating_add(AIRTIME_WINDOW_MS) > now_ms)
            .collect();
        let used = in_hour
            .iter()
            .map(|transmission| transmission.airtime_ms)
            .sum();
        let frees_at = in_hour
            .first()
            .map(|transmission| transmission.at.saturating_add(AIRTIME_WINDOW_MS));
        (used, frees_at)
    }

    /// Keeps `message` on its channel of the radio `radio` (a public key in hex), and forgets the oldest of the channel's
    /// beyond [`CHANNEL_HISTORY`].
    pub fn add_channel_message(&self, radio: &str, message: ChannelMessage) -> std::io::Result<()> {
        let mut data = self.lock();
        let kept = data
            .channel_messages
            .entry(channel_key(radio, message.channel))
            .or_default();
        kept.push(message);
        let over = kept.len().saturating_sub(CHANNEL_HISTORY);
        kept.drain(..over);
        self.save(&data)
    }

    /// The messages kept of the channel `channel` of the radio `radio`, oldest first.
    pub fn channel_messages(&self, radio: &str, channel: u8) -> Vec<ChannelMessage> {
        self.lock()
            .channel_messages
            .get(&channel_key(radio, channel))
            .cloned()
            .unwrap_or_default()
    }

    /// The radio paired over a cable, if one is.
    pub fn pairing(&self) -> Option<Pairing> {
        self.lock().pairing.clone()
    }

    /// Remembers `pairing` as the paired radio, or forgets it with `None`.
    pub fn set_pairing(&self, pairing: Option<Pairing>) -> std::io::Result<()> {
        let mut data = self.lock();
        if data.pairing == pairing {
            return Ok(());
        }
        data.pairing = pairing;
        self.save(&data)
    }

    /// When the paired radio last heard the radio with the public key `radio`, in milliseconds since the Unix epoch.
    pub fn last_heard(&self, radio: &str) -> Option<u64> {
        self.lock()
            .last_heard
            .get(&radio.to_ascii_lowercase())
            .copied()
    }

    /// Keeps that the radio with the public key `radio` was heard at `at_ms`. An earlier time changes nothing.
    pub fn set_last_heard(&self, radio: &str, at_ms: u64) -> std::io::Result<()> {
        let mut data = self.lock();
        let heard = data
            .last_heard
            .entry(radio.to_ascii_lowercase())
            .or_default();
        if *heard >= at_ms {
            return Ok(());
        }
        *heard = at_ms;
        self.save(&data)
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

/// Whether `key`, in hex, is one of this device's own current keys.
fn is_own_key_hex(data: &Data, key: &str) -> bool {
    data.own_keys
        .values()
        .flat_map(BTreeMap::values)
        .any(|own| own.key.eq_ignore_ascii_case(key))
}

/// The records of `records` the app can use: of a version and mesh it knows, with a key that is neither this device's
/// own nor one someone outside its chat could read.
fn usable_records(data: &Data, records: &[Value]) -> Vec<RadioRecord> {
    records
        .iter()
        .filter_map(RadioRecord::from_value)
        .filter(|record| !is_own_key_hex(data, &record.rk))
        .filter(|record| !data.exposed.contains(&digest(&record.rk)))
        .collect()
}

/// What [`Data::exposed`] keeps of `key`, in hex.
fn digest(key: &str) -> String {
    hex::encode(Sha256::digest(key.to_ascii_lowercase()))
}

/// The stored contact of the chat `chat_id`, which is `contact`: one that was somebody else's starts with no keys.
fn contact_entry<'a>(data: &'a mut Data, chat_id: &str, contact: &str) -> &'a mut StoredContact {
    let stored = data
        .contacts
        .entry(chat_id.to_owned())
        .or_insert_with(|| StoredContact {
            contact: contact.to_owned(),
            keys: Vec::new(),
            records: Vec::new(),
        });
    if stored.contact != contact {
        stored.contact = contact.to_owned();
        stored.keys.clear();
        stored.records.clear();
    }
    stored
}

/// Makes `held` (the key in hex, and its number) the contact's current key on `mesh` among `keys`, or none. Every other
/// key of the mesh is replaced from `now_ms`, as of `made`, when the contact made the record after it. Only the newest
/// [`KEPT_KEYS`] of a mesh are kept. Returns whether anything changed.
fn replace_keys(
    keys: &mut Vec<StoredContactKey>,
    mesh: &str,
    held: Option<(String, u64)>,
    made: u64,
    now_ms: u64,
) -> bool {
    let mut changed = false;
    for kept in keys.iter_mut().filter(|kept| kept.mesh == mesh) {
        if held.as_ref().is_none_or(|(key, _)| *key != kept.key) && kept.replaced.is_none() {
            kept.replaced = Some((made, now_ms));
            changed = true;
        }
    }
    if let Some((key, number)) = held {
        match keys
            .iter_mut()
            .find(|kept| kept.mesh == mesh && kept.key == key)
        {
            // Their record holds it again, as when they wrote it back after it was gone for a while.
            Some(kept) => {
                changed |= kept.replaced.take().is_some();
            }
            None => {
                keys.push(StoredContactKey {
                    mesh: mesh.to_owned(),
                    key,
                    number,
                    replaced: None,
                });
                changed = true;
            }
        }
    }
    let of_mesh = keys.iter().filter(|kept| kept.mesh == mesh).count();
    let mut excess = of_mesh.saturating_sub(KEPT_KEYS);
    // The oldest replaced ones go.
    keys.retain(|kept| {
        let drop = excess > 0 && kept.mesh == mesh && kept.replaced.is_some();
        excess -= usize::from(drop);
        !drop
    });
    changed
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
