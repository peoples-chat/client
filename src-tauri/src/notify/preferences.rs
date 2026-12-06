// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ChatMuteStore.swift, NotificationPreviewStore.swift and
// MutedChatMentionsStore.swift.
//! The device's notification choices, in one file beside MDK's folder so the wake collector reads what the app wrote.
//!
//! White Noise iOS keeps mutes here too. We keep a mute where MDK keeps it (`setChatMuted`, as White Noise's Mac and
//! Android apps do) and only what MDK has no place for here: "mentions only", the preview mode, and whether mentions
//! get through a mute. A chat's mode is MDK's mute first, then this file's mode. Also the accounts that turned "Notify
//! me about calls" off (board 1.8.8; White Noise has no calls): the call plugin and the missed-call notification read it.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::mode::{
    ChatNotifyMode, MENTIONS_BREAK_THROUGH_MUTE_DEFAULT, MENTIONS_BREAK_THROUGH_MUTE_UNREADABLE,
    NotificationPreviewMode,
};

/// The file's name, in the folder that holds MDK's.
pub const FILE_NAME: &str = "notification-preferences.json";

/// What the device chose. Every field has the value of a device that never chose.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoredPreferences {
    pub preview_mode: NotificationPreviewMode,
    pub mentions_break_through_mute: bool,
    /// By `accountIdHex:groupIdHex`, lowercase. Only modes other than `all`.
    pub chat_modes: BTreeMap<String, ChatNotifyMode>,
    /// The accounts (`accountIdHex`, lowercase) that turned "Notify me about calls" off. On for every other account.
    pub calls_off: BTreeSet<String>,
}

impl Default for StoredPreferences {
    fn default() -> Self {
        Self {
            preview_mode: NotificationPreviewMode::DEFAULT,
            mentions_break_through_mute: MENTIONS_BREAK_THROUGH_MUTE_DEFAULT,
            chat_modes: BTreeMap::new(),
            calls_off: BTreeSet::new(),
        }
    }
}

/// The device-wide choices, as the settings show them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationPreferences {
    pub preview_mode: NotificationPreviewMode,
    /// Whether a mention still notifies from a muted chat.
    pub mentions_break_through_mute: bool,
}

/// What a wake reads once. `None` stands for a file that could not be read: every chat then reads as muted, mentions do
/// not get through, and nothing is revealed. That fails safe where a mistake would be heard or seen.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreferencesSnapshot(pub Option<StoredPreferences>);

impl PreferencesSnapshot {
    pub fn preview_mode(&self) -> NotificationPreviewMode {
        self.0
            .as_ref()
            .map_or(NotificationPreviewMode::DEFAULT, |stored| {
                stored.preview_mode
            })
    }

    pub fn mentions_break_through_mute(&self) -> bool {
        self.0
            .as_ref()
            .map_or(MENTIONS_BREAK_THROUGH_MUTE_UNREADABLE, |stored| {
                stored.mentions_break_through_mute
            })
    }

    /// The chat's own mode, without MDK's mute.
    pub fn stored_mode(&self, account_id_hex: &str, group_id_hex: &str) -> ChatNotifyMode {
        let Some(stored) = &self.0 else {
            return ChatNotifyMode::Nothing;
        };
        chat_key(account_id_hex, group_id_hex)
            .and_then(|key| stored.chat_modes.get(&key).copied())
            .unwrap_or_default()
    }

    /// Whether the system tells the account of its calls (ringing, missed calls). An unreadable file says yes: a call is
    /// about attention, and the app rings it anyway.
    pub fn call_notifications(&self, account_id_hex: &str) -> bool {
        let Some(stored) = &self.0 else {
            return true;
        };
        account_key(account_id_hex).is_none_or(|key| !stored.calls_off.contains(&key))
    }
}

/// MDK's mute of one chat.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MdkMute {
    pub muted: bool,
    pub muted_until_ms: Option<i64>,
}

impl MdkMute {
    pub fn is_active(self, now_ms: i64) -> bool {
        self.muted && self.muted_until_ms.is_none_or(|until| until > now_ms)
    }
}

/// A chat's mode: a mute that has not run out is `nothing`; then what the chat was set to. After a mute for a while
/// runs out, "mentions only" is what it was before.
pub fn effective_mode(
    snapshot: &PreferencesSnapshot,
    account_id_hex: &str,
    group_id_hex: &str,
    mute: MdkMute,
    now_ms: i64,
) -> ChatNotifyMode {
    if mute.is_active(now_ms) {
        return ChatNotifyMode::Nothing;
    }
    snapshot.stored_mode(account_id_hex, group_id_hex)
}

/// `account:group`, lowercase and trimmed. None for a blank part or one with a `:`, so one account can never address
/// another's chats.
pub fn chat_key(account_id_hex: &str, group_id_hex: &str) -> Option<String> {
    let part = |raw: &str| {
        let trimmed = raw.trim().to_lowercase();
        (!trimmed.is_empty() && !trimmed.contains(':')).then_some(trimmed)
    };
    Some(format!("{}:{}", part(account_id_hex)?, part(group_id_hex)?))
}

/// An account's key in `calls_off`: lowercase and trimmed; None for a blank one or one with a `:`.
fn account_key(account_id_hex: &str) -> Option<String> {
    let trimmed = account_id_hex.trim().to_lowercase();
    (!trimmed.is_empty() && !trimmed.contains(':')).then_some(trimmed)
}

/// One writer at a time in the process, whichever store it uses: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

/// The file.
pub struct PreferencesStore {
    path: PathBuf,
}

impl PreferencesStore {
    /// The file in `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    fn writer(&self) -> MutexGuard<'static, ()> {
        WRITER.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// No file yet is a device that never chose; a file that cannot be read or understood is `None`.
    pub fn snapshot(&self) -> PreferencesSnapshot {
        PreferencesSnapshot(read(&self.path).ok())
    }

    /// For the settings: an unreadable file shows the defaults, as White Noise's settings do.
    pub fn preferences(&self) -> NotificationPreferences {
        let stored = read(&self.path).unwrap_or_default();
        NotificationPreferences {
            preview_mode: stored.preview_mode,
            mentions_break_through_mute: stored.mentions_break_through_mute,
        }
    }

    fn change(&self, change: impl FnOnce(&mut StoredPreferences)) -> io::Result<StoredPreferences> {
        let _writer = self.writer();
        // A file that cannot be understood is replaced rather than kept failing.
        let mut stored = match read(&self.path) {
            Ok(stored) => stored,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => {
                StoredPreferences::default()
            }
            Err(error) => return Err(error),
        };
        change(&mut stored);
        write(&self.path, &stored)?;
        Ok(stored)
    }

    pub fn set_preview_mode(
        &self,
        mode: NotificationPreviewMode,
    ) -> io::Result<NotificationPreferences> {
        self.change(|stored| stored.preview_mode = mode)?;
        Ok(self.preferences())
    }

    pub fn set_mentions_break_through_mute(
        &self,
        enabled: bool,
    ) -> io::Result<NotificationPreferences> {
        self.change(|stored| stored.mentions_break_through_mute = enabled)?;
        Ok(self.preferences())
    }

    /// Stores a chat's own mode. `nothing` is MDK's mute, so here it is `all`: unmuting brings every message back, as
    /// White Noise's "Mute" then "Unmute" does.
    pub fn set_chat_mode(
        &self,
        account_id_hex: &str,
        group_id_hex: &str,
        mode: ChatNotifyMode,
    ) -> io::Result<()> {
        let key = chat_key(account_id_hex, group_id_hex)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no chat"))?;
        self.change(|stored| match mode {
            ChatNotifyMode::MentionsOnly => {
                stored.chat_modes.insert(key, mode);
            }
            ChatNotifyMode::All | ChatNotifyMode::Nothing => {
                stored.chat_modes.remove(&key);
            }
        })?;
        Ok(())
    }

    /// "Notify me about calls" for one account. Answers what is now stored.
    pub fn set_call_notifications(&self, account_id_hex: &str, enabled: bool) -> io::Result<bool> {
        let key = account_key(account_id_hex)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no account"))?;
        let stored = self.change(|stored| {
            if enabled {
                stored.calls_off.remove(&key);
            } else {
                stored.calls_off.insert(key.clone());
            }
        })?;
        Ok(!stored.calls_off.contains(&key))
    }

    /// Forgets every chat mode of an account, and its choice about calls: when it signs out and its data goes.
    pub fn clear_account(&self, account_id_hex: &str) -> io::Result<()> {
        let (Some(prefix), Some(account)) = (
            chat_key(account_id_hex, "x").map(|key| key[..key.len() - 1].to_owned()),
            account_key(account_id_hex),
        ) else {
            return Ok(());
        };
        self.change(|stored| {
            stored.chat_modes.retain(|key, _| !key.starts_with(&prefix));
            stored.calls_off.remove(&account);
        })?;
        Ok(())
    }
}

fn read(path: &Path) -> io::Result<StoredPreferences> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| io::ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(StoredPreferences::default()),
        Err(error) => Err(error),
    }
}

/// Through a temporary file, so a reader never sees half of it.
fn write(path: &Path, stored: &StoredPreferences) -> io::Result<()> {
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
mod tests {
    use super::*;

    const ACCOUNT: &str = "AA11";

    fn store() -> (tempfile::TempDir, PreferencesStore) {
        let folder = tempfile::tempdir().expect("folder");
        let store = PreferencesStore::in_folder(folder.path());
        (folder, store)
    }

    #[test]
    fn a_device_that_never_chose_hides_previews_lets_mentions_through_and_notifies_every_chat() {
        let (_folder, store) = store();
        let snapshot = store.snapshot();
        assert_eq!(snapshot.preview_mode(), NotificationPreviewMode::Generic);
        assert!(snapshot.mentions_break_through_mute());
        assert_eq!(snapshot.stored_mode(ACCOUNT, "g1"), ChatNotifyMode::All);
        assert_eq!(
            store.preferences(),
            NotificationPreferences {
                preview_mode: NotificationPreviewMode::Generic,
                mentions_break_through_mute: true
            }
        );
    }

    #[test]
    fn choices_are_kept_and_read_back_by_another_reader_of_the_folder() {
        let (folder, store) = store();
        store
            .set_preview_mode(NotificationPreviewMode::SenderOnly)
            .expect("write");
        store.set_mentions_break_through_mute(false).expect("write");
        store
            .set_chat_mode(ACCOUNT, "G1", ChatNotifyMode::MentionsOnly)
            .expect("write");
        let other = PreferencesStore::in_folder(folder.path()).snapshot();
        assert_eq!(other.preview_mode(), NotificationPreviewMode::SenderOnly);
        assert!(!other.mentions_break_through_mute());
        assert_eq!(
            other.stored_mode(" aa11 ", "g1"),
            ChatNotifyMode::MentionsOnly,
            "keys ignore case and spaces"
        );
        assert_eq!(other.stored_mode(ACCOUNT, "g2"), ChatNotifyMode::All);
    }

    #[test]
    fn muting_is_left_to_mdk_and_unmuting_brings_every_message_back() {
        let (_folder, store) = store();
        store
            .set_chat_mode(ACCOUNT, "g1", ChatNotifyMode::MentionsOnly)
            .expect("write");
        store
            .set_chat_mode(ACCOUNT, "g1", ChatNotifyMode::Nothing)
            .expect("write");
        assert_eq!(
            store.snapshot().stored_mode(ACCOUNT, "g1"),
            ChatNotifyMode::All
        );
    }

    #[test]
    fn a_mute_wins_until_it_runs_out_and_then_the_chat_s_own_mode_is_back() {
        let (_folder, store) = store();
        store
            .set_chat_mode(ACCOUNT, "g1", ChatNotifyMode::MentionsOnly)
            .expect("write");
        let snapshot = store.snapshot();
        let for_a_while = MdkMute {
            muted: true,
            muted_until_ms: Some(1_000),
        };
        assert_eq!(
            effective_mode(&snapshot, ACCOUNT, "g1", for_a_while, 999),
            ChatNotifyMode::Nothing
        );
        assert_eq!(
            effective_mode(&snapshot, ACCOUNT, "g1", for_a_while, 1_000),
            ChatNotifyMode::MentionsOnly
        );
        let until_unmuted = MdkMute {
            muted: true,
            muted_until_ms: None,
        };
        assert_eq!(
            effective_mode(&snapshot, ACCOUNT, "g2", until_unmuted, i64::MAX),
            ChatNotifyMode::Nothing
        );
        assert_eq!(
            effective_mode(&snapshot, ACCOUNT, "g2", MdkMute::default(), 0),
            ChatNotifyMode::All
        );
    }

    #[test]
    fn an_unreadable_file_reads_as_muted_private_and_without_mentions_and_is_replaced_by_the_next_choice()
     {
        let (folder, store) = store();
        fs::write(folder.path().join(FILE_NAME), b"{ not json").expect("write");
        let snapshot = store.snapshot();
        assert_eq!(snapshot.0, None);
        assert_eq!(snapshot.stored_mode(ACCOUNT, "g1"), ChatNotifyMode::Nothing);
        assert_eq!(snapshot.preview_mode(), NotificationPreviewMode::Generic);
        assert!(!snapshot.mentions_break_through_mute());
        assert_eq!(
            store.preferences().preview_mode,
            NotificationPreviewMode::Generic
        );

        store
            .set_preview_mode(NotificationPreviewMode::SenderAndMessage)
            .expect("replace");
        assert_eq!(
            store.snapshot().preview_mode(),
            NotificationPreviewMode::SenderAndMessage
        );
    }

    #[test]
    fn keys_refuse_blank_parts_and_separators_so_accounts_cannot_collide() {
        assert_eq!(chat_key("aa:bb", "cc"), None);
        assert_eq!(chat_key("aa", "bb:cc"), None);
        assert_eq!(chat_key(" ", "cc"), None);
        assert_eq!(chat_key(" AA ", "Bb").as_deref(), Some("aa:bb"));
        let (_folder, store) = store();
        assert!(
            store
                .set_chat_mode("", "g1", ChatNotifyMode::MentionsOnly)
                .is_err()
        );
        assert_eq!(
            store.snapshot().stored_mode("aa:bb", "cc"),
            ChatNotifyMode::All
        );
    }

    #[test]
    fn calls_notify_every_account_until_one_turns_them_off_and_signing_out_forgets_that() {
        let (folder, store) = store();
        assert!(
            store.snapshot().call_notifications(ACCOUNT),
            "on by default"
        );
        assert!(
            !store
                .set_call_notifications(" AA11 ", false)
                .expect("write")
        );
        let other = PreferencesStore::in_folder(folder.path()).snapshot();
        assert!(!other.call_notifications("aa11"), "kept, whatever the case");
        assert!(other.call_notifications("bb22"), "only that account");
        assert!(store.set_call_notifications(ACCOUNT, true).expect("write"));
        assert!(store.snapshot().call_notifications(ACCOUNT));
        store.set_call_notifications(ACCOUNT, false).expect("write");
        store.clear_account(ACCOUNT).expect("clear");
        assert!(store.snapshot().call_notifications(ACCOUNT));
        assert!(store.set_call_notifications(" ", false).is_err());
    }

    #[test]
    fn an_unreadable_file_lets_calls_notify() {
        let (folder, store) = store();
        fs::write(folder.path().join(FILE_NAME), b"{ not json").expect("write");
        assert!(store.snapshot().call_notifications(ACCOUNT));
    }

    #[test]
    fn signing_out_forgets_that_account_s_chats_only() {
        let (_folder, store) = store();
        store
            .set_chat_mode("aa", "g1", ChatNotifyMode::MentionsOnly)
            .expect("write");
        store
            .set_chat_mode("aab", "g1", ChatNotifyMode::MentionsOnly)
            .expect("write");
        store.clear_account("AA").expect("clear");
        let snapshot = store.snapshot();
        assert_eq!(snapshot.stored_mode("aa", "g1"), ChatNotifyMode::All);
        assert_eq!(
            snapshot.stored_mode("aab", "g1"),
            ChatNotifyMode::MentionsOnly
        );
    }
}
