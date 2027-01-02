// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise keeps no record of a backup. Its export (whitenoise-ios/whitenoise-ios/Settings/
// IdentityView.swift, EncryptedNsecExportSheet.swift) forgets what it did, and it offers no backup on its chat list.
//! What this device knows of a profile's backup (#410, UI spec U8): when the protected copy was last saved as a file or
//! shown as a code, when the profile's first real chat was seen, and when the chat list offered the backup. Kept per
//! profile, on this device only, in `backups.json` beside MDK's folder. 0.1.16 kept it in the web view's storage (W-14).
//!
//! The chat list's card "Back up your profile" (board 7.9.2) is offered after the profile's first real chat (one besides
//! the note to self with a message in it), once more a week later, then only in Profile. Never once the profile is backed
//! up, and never for a key this device does not hold.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{chats::list::EpochMs, ipc::redact};

/// The file, beside MDK's folder.
pub const FILE_NAME: &str = "backups.json";

/// The key 0.1.16 kept the records under in the web view's storage.
pub const WEB_STORAGE_KEY: &str = "profile.backup";

/// The card is offered again this long after it was first shown.
pub const OFFER_AGAIN_AFTER_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// After that many offers, only the row in Profile offers it.
const OFFERS: usize = 2;

/// How the protected copy was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BackupWay {
    /// Saved as a file.
    File,
    /// Shown as a code.
    Code,
}

/// The last backup: how, and when.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackedUp {
    pub way: BackupWay,
    pub at_ms: EpochMs,
}

/// What the profile's row and page say of its backup.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfileBackup {
    /// None yet.
    pub backed_up: Option<BackedUp>,
}
redact!(ProfileBackup);

/// Whether the chat list offers the backup now, and when it will next, for a list that stays open.
#[derive(Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BackupCard {
    pub due: bool,
    /// When it is offered again, while it waits the week after its first offer.
    pub again_at_ms: Option<EpochMs>,
}
redact!(BackupCard);

/// What the device knows of the profile's backup changed: its row, its page and the chat list's card ask again.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfileBackupChanged {
    pub account_id_hex: String,
}
redact!(ProfileBackupChanged);

/// What is kept of one profile.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BackupRecord {
    pub backed_up: Option<BackedUp>,
    /// When a chat other than the note to self first had a message in it.
    pub real_chat_at: Option<i64>,
    /// When the chat list showed the card, in order.
    pub offered: Vec<i64>,
}

impl BackupRecord {
    pub fn backup(&self) -> ProfileBackup {
        ProfileBackup {
            backed_up: self.backed_up,
        }
    }

    /// Whether the chat list offers the backup at `now`, for a device that holds the profile's key: never once there is
    /// one, nor before the first real chat; then once, and once more a week after that.
    pub fn card(&self, holds_key: bool, now: i64) -> BackupCard {
        let none = BackupCard {
            due: false,
            again_at_ms: None,
        };
        let done = self.offered.len() >= OFFERS;
        if !holds_key || done || self.backed_up.is_some() || self.real_chat_at.is_none() {
            return none;
        }
        let Some(first) = self.offered.first() else {
            return BackupCard {
                due: true,
                again_at_ms: None,
            };
        };
        let again = first + OFFER_AGAIN_AFTER_MS;
        BackupCard {
            due: now >= again,
            again_at_ms: (now < again).then_some(EpochMs(again)),
        }
    }
}

/// The time now, as the records keep it.
pub fn now_ms() -> i64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0, |since| {
        i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
    })
}

/// One writer at a time in the process: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

fn writer() -> MutexGuard<'static, ()> {
    WRITER.lock().unwrap_or_else(PoisonError::into_inner)
}

type Book = BTreeMap<String, BackupRecord>;

/// The file.
pub struct Backups {
    path: PathBuf,
}

impl Backups {
    /// The file in `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    /// What is known of the profile's backup. A file that cannot be read knows nothing.
    pub fn of(&self, account_id_hex: &str) -> BackupRecord {
        read(&self.path)
            .unwrap_or_default()
            .remove(&key(account_id_hex))
            .unwrap_or_default()
    }

    /// Changes the profile's record; answers whether it changed.
    fn change(
        &self,
        account_id_hex: &str,
        change: impl FnOnce(&mut BackupRecord),
    ) -> io::Result<bool> {
        let _writer = writer();
        // A file that cannot be understood is replaced rather than kept failing.
        let mut book = match read(&self.path) {
            Ok(book) => book,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => Book::new(),
            Err(error) => return Err(error),
        };
        let record = book.entry(key(account_id_hex)).or_default();
        let before = record.clone();
        change(record);
        if *record == before {
            return Ok(false);
        }
        write(&self.path, &book).map(|()| true)
    }

    /// The protected copy was saved as a file or shown as a code.
    pub fn backed_up(&self, account_id_hex: &str, way: BackupWay, at: i64) -> io::Result<bool> {
        self.change(account_id_hex, |record| {
            record.backed_up = Some(BackedUp {
                way,
                at_ms: EpochMs(at),
            });
        })
    }

    /// The profile's first real chat was seen; a later one changes nothing.
    pub fn real_chat(&self, account_id_hex: &str, at: i64) -> io::Result<bool> {
        self.change(account_id_hex, |record| {
            record.real_chat_at.get_or_insert(at);
        })
    }

    /// The chat list showed the card.
    pub fn offered(&self, account_id_hex: &str, at: i64) -> io::Result<bool> {
        self.change(account_id_hex, |record| record.offered.push(at))
    }

    /// The profile left this device: nothing of its backup stays.
    pub fn forget(&self, account_id_hex: &str) -> io::Result<()> {
        let _writer = writer();
        let mut book = match read(&self.path) {
            Ok(book) => book,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => return remove(&self.path),
            Err(error) => return Err(error),
        };
        if book.remove(&key(account_id_hex)).is_none() {
            return Ok(());
        }
        if book.is_empty() {
            return remove(&self.path);
        }
        write(&self.path, &book)
    }

    /// Takes what 0.1.16 kept in the web view's storage: `{ accountIdHex: { backedUp, realChatAt, offered } }`. A profile
    /// that has a record here keeps it, so a value handed over twice does not come back over a newer one. What cannot be
    /// read is left out, as the page read it.
    pub fn import(&self, kept: &str) -> io::Result<()> {
        let records: BTreeMap<String, serde_json::Value> =
            serde_json::from_str(kept).unwrap_or_default();
        let taken: Vec<_> = records
            .iter()
            .filter(|(account, _)| !account.trim().is_empty())
            .map(|(account, value)| (key(account), record_of(value)))
            .collect();
        if taken.is_empty() {
            return Ok(());
        }
        let _writer = writer();
        let mut book = read(&self.path).unwrap_or_default();
        let before = book.clone();
        for (account, record) in taken {
            book.entry(account).or_insert(record);
        }
        if book == before {
            return Ok(());
        }
        write(&self.path, &book)
    }
}

/// A profile by its hex id, in lowercase.
fn key(account_id_hex: &str) -> String {
    account_id_hex.trim().to_ascii_lowercase()
}

/// A time the page kept: a finite number of milliseconds.
fn time(value: &serde_json::Value) -> Option<i64> {
    let number = value.as_f64()?;
    number.is_finite().then_some(number as i64)
}

/// A record as the page kept it, without what does not read as one.
fn record_of(value: &serde_json::Value) -> BackupRecord {
    let backed_up = value.get("backedUp").and_then(|backed_up| {
        let way = match backed_up.get("way")?.as_str()? {
            "file" => BackupWay::File,
            "code" => BackupWay::Code,
            _ => return None,
        };
        let at = time(backed_up.get("at")?)?;
        Some(BackedUp {
            way,
            at_ms: EpochMs(at),
        })
    });
    let real_chat_at = value.get("realChatAt").and_then(time);
    let offered = value
        .get("offered")
        .and_then(serde_json::Value::as_array)
        .map(|offered| offered.iter().filter_map(time).collect())
        .unwrap_or_default();
    BackupRecord {
        backed_up,
        real_chat_at,
        offered,
    }
}

fn read(path: &Path) -> io::Result<Book> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| io::ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Book::new()),
        Err(error) => Err(error),
    }
}

/// Through a temporary file, so a reader never sees half of it.
fn write(path: &Path, book: &Book) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let temporary = path.with_extension("json.tmp");
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(book).map_err(io::Error::other)?,
    )?;
    fs::rename(&temporary, path)
}

fn remove(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

#[cfg(test)]
#[path = "backup_tests.rs"]
mod tests;
