// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation tokens (docs/invite-protocol.md). The file is kept as
// core/crates/domain/src/notify/preferences.rs keeps its own.
//! The account's one-time invites on this device, in `invites.json` beside MDK's folder (docs/invite-protocol.md,
//! section 4). Each invite keeps its token whole, so that an open link can be shared again. "Expired" is not stored: it
//! is 7 days after "made". Nothing here logs a token.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};

use super::token::{self, Token};

/// The file's name, in the folder that holds MDK's.
pub const FILE_NAME: &str = "invites.json";

/// How long a link lasts: 7 days, in seconds (section 6).
pub const LIFETIME_SECS: u64 = 7 * 24 * 60 * 60;

/// What became of an invite.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RecordState {
    /// Not used yet, and not turned off. Open links are still refused after `LIFETIME_SECS`.
    Open,
    /// The first chat that brought the token: who, which chat, when (Unix seconds).
    Used {
        by_account_id_hex: String,
        group_id_hex: String,
        at: u64,
    },
    /// Turned off by the inviter, when (Unix seconds).
    Off { at: u64 },
}

/// One invite.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteRecord {
    pub token: String,
    /// Unix seconds.
    pub made_at: u64,
    /// The inviter's own note of whom it is for.
    #[serde(default)]
    pub for_name: Option<String>,
    #[serde(flatten)]
    pub state: RecordState,
}
crate::ipc::redact!(InviteRecord);

impl InviteRecord {
    /// Whether the invite has run out at `now` (Unix seconds).
    pub fn expired_at(&self, now: u64) -> bool {
        now >= self.made_at.saturating_add(LIFETIME_SECS)
    }
}

/// Every account's invites, by `accountIdHex` in lowercase, the oldest first.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct StoredInvites {
    accounts: BTreeMap<String, Vec<InviteRecord>>,
}

/// Why a token in a chat does not accept it. Everything here leaves the chat an ordinary request (section 6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Not one of this account's tokens on this device.
    Unknown,
    /// Used already, by the first chat that brought it.
    Used,
    /// Turned off by the inviter.
    TurnedOff,
    /// Sent 7 days or more after the link was made, or before it.
    Expired,
    /// The chat is not a request of this account: accepted, declined, archived, left, or its sender blocked.
    NotARequest,
    /// The chat is not of two: a group.
    InAGroup,
    /// Sent by someone else than the chat's other person, the one who sent the welcome.
    NotTheOtherPerson,
}

/// Why `turn_off` did nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnOffRefusal {
    Unknown,
    /// A used link is spent.
    Used,
}

/// One writer at a time in the process: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

/// The file.
#[derive(Clone)]
pub struct InviteStore {
    path: PathBuf,
}

impl InviteStore {
    /// The file in `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    fn writer(&self) -> MutexGuard<'static, ()> {
        WRITER.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The account's invites, the newest first. An unreadable file has none.
    pub fn list(&self, account_id_hex: &str) -> Vec<InviteRecord> {
        let mut records = read(&self.path)
            .unwrap_or_default()
            .accounts
            .remove(&key(account_id_hex))
            .unwrap_or_default();
        records.reverse();
        records
    }

    /// A new open invite with a fresh token, kept before it is returned.
    pub fn make(
        &self,
        account_id_hex: &str,
        for_name: Option<String>,
        now: u64,
    ) -> io::Result<InviteRecord> {
        let account = checked_key(account_id_hex)?;
        let record = InviteRecord {
            token: Token::random().to_string(),
            made_at: now,
            for_name: for_name
                .map(|name| name.trim().to_owned())
                .filter(|name| !name.is_empty()),
            state: RecordState::Open,
        };
        self.change(|stored| {
            stored
                .accounts
                .entry(account)
                .or_default()
                .push(record.clone());
        })?;
        Ok(record)
    }

    /// Turns an open invite off. One that is off already stays as it was.
    pub fn turn_off(
        &self,
        account_id_hex: &str,
        token: &str,
        now: u64,
    ) -> io::Result<Result<InviteRecord, TurnOffRefusal>> {
        let account = checked_key(account_id_hex)?;
        let mut answer = Err(TurnOffRefusal::Unknown);
        self.change(|stored| {
            let Some(record) = find(stored, &account, token) else {
                return;
            };
            answer = match record.state {
                RecordState::Used { .. } => Err(TurnOffRefusal::Used),
                RecordState::Off { .. } => Ok(record.clone()),
                RecordState::Open => {
                    record.state = RecordState::Off { at: now };
                    Ok(record.clone())
                }
            };
        })?;
        Ok(answer)
    }

    /// Marks the account's token used by `by_account_id_hex` in `group_id_hex`, when it is open and `sent_at` (the
    /// message's time, Unix seconds) is under 7 days after it was made and not before (section 6, rules 4 and 5).
    /// Written before the chat is accepted, so that nothing is accepted twice.
    pub fn claim(
        &self,
        account_id_hex: &str,
        token: &str,
        by_account_id_hex: &str,
        group_id_hex: &str,
        sent_at: u64,
    ) -> io::Result<Result<InviteRecord, Refusal>> {
        let account = checked_key(account_id_hex)?;
        let mut answer = Err(Refusal::Unknown);
        let mut changed = false;
        let _writer = self.writer();
        let mut stored = match read(&self.path) {
            Ok(stored) => stored,
            // Nothing to claim in a file that cannot be understood; it is not replaced for a refusal.
            Err(error) if error.kind() == io::ErrorKind::InvalidData => return Ok(answer),
            Err(error) => return Err(error),
        };
        if let Some(record) = find(&mut stored, &account, token) {
            answer = match &record.state {
                // Spent on this chat by this joiner: an acceptance that was cut short goes on.
                RecordState::Used {
                    by_account_id_hex: by,
                    group_id_hex: group,
                    ..
                } if by.eq_ignore_ascii_case(by_account_id_hex)
                    && group.eq_ignore_ascii_case(group_id_hex) =>
                {
                    Ok(record.clone())
                }
                RecordState::Used { .. } => Err(Refusal::Used),
                RecordState::Off { .. } => Err(Refusal::TurnedOff),
                RecordState::Open if sent_at < record.made_at || record.expired_at(sent_at) => {
                    Err(Refusal::Expired)
                }
                RecordState::Open => {
                    record.state = RecordState::Used {
                        by_account_id_hex: by_account_id_hex.to_ascii_lowercase(),
                        group_id_hex: group_id_hex.to_ascii_lowercase(),
                        at: sent_at,
                    };
                    changed = true;
                    Ok(record.clone())
                }
            };
        }
        if changed {
            write(&self.path, &stored)?;
        }
        Ok(answer)
    }

    /// Forgets an account's invites: when it signs out and its data goes.
    pub fn clear_account(&self, account_id_hex: &str) -> io::Result<()> {
        let account = key(account_id_hex);
        self.change(|stored| {
            stored.accounts.remove(&account);
        })
    }

    fn change(&self, change: impl FnOnce(&mut StoredInvites)) -> io::Result<()> {
        let _writer = self.writer();
        // A file that cannot be understood is replaced rather than kept failing.
        let mut stored = match read(&self.path) {
            Ok(stored) => stored,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => StoredInvites::default(),
            Err(error) => return Err(error),
        };
        change(&mut stored);
        write(&self.path, &stored)
    }
}

fn key(account_id_hex: &str) -> String {
    account_id_hex.trim().to_ascii_lowercase()
}

fn checked_key(account_id_hex: &str) -> io::Result<String> {
    let key = key(account_id_hex);
    if key.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no account"));
    }
    Ok(key)
}

/// The account's record of `token`, compared in constant time.
fn find<'s>(
    stored: &'s mut StoredInvites,
    account: &str,
    token: &str,
) -> Option<&'s mut InviteRecord> {
    let records = stored.accounts.get_mut(account)?;
    let mut found = None;
    for (index, record) in records.iter().enumerate() {
        if token::same(&record.token, token) {
            found = Some(index);
        }
    }
    found.map(|index| &mut records[index])
}

fn read(path: &Path) -> io::Result<StoredInvites> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| io::ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(StoredInvites::default()),
        Err(error) => Err(error),
    }
}

/// Through a temporary file, so a reader never sees half of it.
fn write(path: &Path, stored: &StoredInvites) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let temporary = path.with_extension("json.tmp");
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(stored).map_err(io::Error::other)?,
    )?;
    fs::rename(&temporary, path)
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
