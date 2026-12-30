// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/MessageHideStore.swift
//! Messages the user deleted for themselves: kept on this device, for each account and chat, and never published.
//!
//! One file beside MDK's folder, as the nicknames are. Until 0.1.16 the page kept them in the web view's storage
//! (`messages.hiddenMessageIdsByConversation`), and took them out of the window, the search and the gallery itself.

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

/// The file's name, in the folder that holds MDK's.
pub const FILE_NAME: &str = "hidden-messages.json";

/// The key the web view's storage kept them under: an object of `<length>:<account>:<chat>` to ids.
pub const WEB_STORAGE_KEY: &str = "messages.hiddenMessageIdsByConversation";

/// By account, then by chat, the ids: all in lowercase hex.
pub type HiddenBook = BTreeMap<String, BTreeMap<String, BTreeSet<String>>>;

fn account(raw: &str) -> Option<String> {
    let id = raw.trim().to_lowercase();
    (!id.is_empty()).then_some(id)
}

fn chat(raw: &str) -> Option<String> {
    let id = raw.trim().to_lowercase();
    (!id.is_empty()
        && id.len().is_multiple_of(2)
        && id.bytes().all(|byte| byte.is_ascii_hexdigit()))
    .then_some(id)
}

/// A message's id: 32 bytes in hex.
fn message(raw: &str) -> Option<String> {
    let id = raw.trim().to_lowercase();
    (id.len() == 64 && id.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(id)
}

/// One writer at a time in the process: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

fn writer() -> MutexGuard<'static, ()> {
    WRITER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The file.
pub struct HiddenMessages {
    path: PathBuf,
}

impl HiddenMessages {
    /// The file in `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    /// What `owner` hid in every chat. A file that cannot be read hides nothing.
    pub fn of_account(&self, owner: &str) -> BTreeMap<String, BTreeSet<String>> {
        account(owner)
            .and_then(|owner| read(&self.path).ok()?.remove(&owner))
            .unwrap_or_default()
    }

    /// What `owner` hid in one chat.
    pub fn of(&self, owner: &str, group_id_hex: &str) -> BTreeSet<String> {
        chat(group_id_hex)
            .and_then(|group| self.of_account(owner).remove(&group))
            .unwrap_or_default()
    }

    fn change(&self, change: impl FnOnce(&mut HiddenBook)) -> io::Result<()> {
        let _writer = writer();
        // A file that cannot be understood is replaced rather than kept failing.
        let mut book = match read(&self.path) {
            Ok(book) => book,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => HiddenBook::new(),
            Err(error) => return Err(error),
        };
        let before = book.clone();
        change(&mut book);
        for chats in book.values_mut() {
            chats.retain(|_, ids| !ids.is_empty());
        }
        book.retain(|_, chats| !chats.is_empty());
        if book == before {
            return Ok(());
        }
        if book.is_empty() {
            return remove(&self.path);
        }
        write(&self.path, &book)
    }

    /// `owner` no longer sees the message in the chat. Answers whether it was not hidden before.
    pub fn hide(&self, owner: &str, group_id_hex: &str, message_id_hex: &str) -> io::Result<bool> {
        let (Some(owner), Some(group), Some(id)) =
            (account(owner), chat(group_id_hex), message(message_id_hex))
        else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "names no message",
            ));
        };
        let mut added = false;
        self.change(|book| {
            added = book
                .entry(owner)
                .or_default()
                .entry(group)
                .or_default()
                .insert(id);
        })?;
        Ok(added)
    }

    /// Only when the account is wiped. Signing out keeps them for when it is signed in again.
    pub fn forget(&self, owner: &str) -> io::Result<()> {
        let Some(owner) = account(owner) else {
            return Ok(());
        };
        self.change(|book| {
            book.remove(&owner);
        })
    }

    /// Everything goes: the app's data is erased.
    pub fn clear(&self) -> io::Result<()> {
        let _writer = writer();
        remove(&self.path)
    }

    /// Takes what 0.1.16 kept in the web view's storage, added to what is here, and answers the accounts and chats it
    /// hid something in. What cannot be read is nothing hidden, as the page read it.
    pub fn import(&self, kept: &str) -> io::Result<Vec<(String, String)>> {
        let entries: BTreeMap<String, serde_json::Value> =
            serde_json::from_str(kept).unwrap_or_default();
        let taken: Vec<_> = entries
            .iter()
            .filter_map(|(key, ids)| {
                let (owner, group) = web_key(key)?;
                let ids: BTreeSet<_> = ids
                    .as_array()?
                    .iter()
                    .filter_map(|id| message(id.as_str()?))
                    .collect();
                Some((owner, group, ids))
            })
            .collect();
        let chats: Vec<_> = taken
            .iter()
            .filter(|(_, _, ids)| !ids.is_empty())
            .map(|(owner, group, _)| (owner.clone(), group.clone()))
            .collect();
        if chats.is_empty() {
            return Ok(chats);
        }
        self.change(|book| {
            for (owner, group, ids) in taken {
                book.entry(owner)
                    .or_default()
                    .entry(group)
                    .or_default()
                    .extend(ids);
            }
        })?;
        Ok(chats)
    }
}

/// `<length>:<account>:<chat>`: the length says where the account ends, whatever it holds.
fn web_key(key: &str) -> Option<(String, String)> {
    let (length, rest) = key.split_once(':')?;
    let length: usize = length.parse().ok()?;
    let owner = rest.get(..length)?;
    let group = rest.get(length..)?.strip_prefix(':')?;
    Some((account(owner)?, chat(group)?))
}

fn read(path: &Path) -> io::Result<HiddenBook> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| io::ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(HiddenBook::new()),
        Err(error) => Err(error),
    }
}

/// Through a temporary file, so a reader never sees half of it.
fn write(path: &Path, book: &HiddenBook) -> io::Result<()> {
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
mod tests {
    use super::*;

    const ME: &str = "aa11";
    const CHAT: &str = "c0ffee";

    fn id(n: u8) -> String {
        format!("{n:02x}").repeat(32)
    }

    fn store() -> (tempfile::TempDir, HiddenMessages) {
        let folder = tempfile::tempdir().expect("folder");
        let store = HiddenMessages::in_folder(folder.path());
        (folder, store)
    }

    #[test]
    fn a_message_is_hidden_for_one_account_in_one_chat_and_read_by_another_reader() {
        let (folder, store) = store();
        assert!(store.of(ME, CHAT).is_empty());
        assert!(
            store
                .hide(" AA11 ", "C0FFEE", &id(1).to_uppercase())
                .expect("write")
        );
        assert!(!store.hide(ME, CHAT, &id(1)).expect("write"), "once");
        let other = HiddenMessages::in_folder(folder.path());
        assert_eq!(other.of(ME, CHAT), BTreeSet::from([id(1)]));
        assert!(other.of("bb22", CHAT).is_empty());
        assert!(other.of(ME, "beef").is_empty());
    }

    #[test]
    fn what_names_no_message_is_refused() {
        let (folder, store) = store();
        for (owner, group, message) in [
            ("", CHAT, id(1)),
            (ME, "c0ffe", id(1)),
            (ME, "zz", id(1)),
            (ME, CHAT, "ab".to_owned()),
            (ME, CHAT, "zz".repeat(32)),
        ] {
            assert!(
                store.hide(owner, group, &message).is_err(),
                "{owner} {group} {message}"
            );
        }
        assert!(!folder.path().join(FILE_NAME).exists());
    }

    #[test]
    fn a_wiped_account_takes_what_it_hid_and_an_erase_takes_all() {
        let (folder, store) = store();
        store.hide(ME, CHAT, &id(1)).expect("write");
        store.hide("bb22", CHAT, &id(2)).expect("write");
        store.forget(" AA11").expect("forget");
        assert!(store.of(ME, CHAT).is_empty());
        assert_eq!(store.of("bb22", CHAT), BTreeSet::from([id(2)]));
        store.clear().expect("clear");
        assert!(store.of("bb22", CHAT).is_empty());
        assert!(!folder.path().join(FILE_NAME).exists());
        store.clear().expect("nothing to clear");
    }

    #[test]
    fn a_file_that_cannot_be_read_hides_nothing_and_is_replaced_by_the_next_one() {
        let (folder, store) = store();
        fs::write(folder.path().join(FILE_NAME), "not json").expect("write");
        assert!(store.of(ME, CHAT).is_empty());
        store.hide(ME, CHAT, &id(1)).expect("write");
        assert_eq!(store.of(ME, CHAT), BTreeSet::from([id(1)]));
    }

    #[test]
    fn what_the_web_view_kept_is_added_to_what_is_here() {
        let (_folder, store) = store();
        store.hide(ME, CHAT, &id(3)).expect("write");
        let kept = format!(
            r#"{{"4:AA11:C0FFEE":["{one}","nope",7,"{two}"],"4:aa11:beef":["{one}"],"9:aa11:beef":["{one}"],"aa11:beef":["{one}"],"4:bb22:c0ffee":"{one}","2:cc:dd":[]}}"#,
            one = id(1),
            two = id(2).to_uppercase(),
        );
        let chats = store.import(&kept).expect("import");
        let mine = |group: &str| (ME.to_owned(), group.to_owned());
        assert_eq!(
            chats,
            [mine(CHAT), mine("beef")],
            "where something was hidden, in the order of the keys"
        );
        assert_eq!(store.of(ME, CHAT), BTreeSet::from([id(1), id(2), id(3)]));
        assert_eq!(store.of(ME, "beef"), BTreeSet::from([id(1)]));
        assert!(store.of("bb22", CHAT).is_empty());
        assert_eq!(
            store.of_account(ME).len(),
            2,
            "a key without its length is not taken"
        );
        store.import(&kept).expect("again");
        assert_eq!(store.of(ME, CHAT).len(), 3);
        for unreadable in ["", "not json", "[]", "null", r#""text""#] {
            assert!(
                store
                    .import(unreadable)
                    .expect("nothing to take")
                    .is_empty()
            );
        }
        assert_eq!(store.of(ME, CHAT).len(), 3);
    }
}
