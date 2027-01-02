// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContactNicknameStore.swift, whitenoise-ios/whitenoise-ios/Core/
// AppState+Profiles.swift (contactNicknameOwner) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ContactNicknames.swift
//! Names an account gives to others. Only on this device, and never published.
//!
//! One file beside MDK's folder, as the notification choices are, so that a notification made without the page (a
//! wake, the background connection) names a sender as the user named them. Until 0.1.16 the page kept them in the web
//! view's storage (`contacts.nicknamesByContactKey`), which nothing but the page could read.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use pc_rules::text::display_name;
use tokio::sync::broadcast::{self, error::RecvError};

use crate::{
    radio::overlay::Fed,
    runtime::AppRuntime,
    subscriptions::{Received, Revision, SubscriptionSource},
};

/// The file's name, in the folder that holds MDK's.
pub const FILE_NAME: &str = "nicknames.json";

/// The key the web view's storage kept them under, as one object of `owner:contact` to name.
pub const WEB_STORAGE_KEY: &str = "contacts.nicknamesByContactKey";

/// By the account that gave the names, then by whom it named: both ids in lowercase.
pub type NicknameBook = BTreeMap<String, BTreeMap<String, String>>;

/// One id as a key: lowercase and trimmed. None for what names nobody; a separator inside would make one pair look
/// like another in what 0.1.16 kept.
fn part(raw: &str) -> Option<String> {
    let id = raw.trim().to_lowercase();
    (!id.is_empty() && !id.contains(':')).then_some(id)
}

/// What was read once. A file that cannot be read has no names: a person is then shown under their own.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NicknameSnapshot(NicknameBook);

impl NicknameSnapshot {
    /// What `owner` calls `contact`. Made safe again: what is stored could have been changed.
    pub fn of(&self, owner: &str, contact: &str) -> Option<String> {
        let name = self.0.get(&part(owner)?)?.get(&part(contact)?)?;
        display_name(Some(name))
    }

    /// What `owner` calls others, by their id in lowercase, made safe.
    pub fn given_by(&self, owner: &str) -> BTreeMap<String, String> {
        let names = part(owner).and_then(|owner| self.0.get(&owner));
        names
            .into_iter()
            .flatten()
            .filter_map(|(contact, name)| Some((contact.clone(), display_name(Some(name))?)))
            .collect()
    }

    /// Every name, made safe, without those `hidden` names: one of this device's own accounts has no nickname, whoever
    /// gave it one before it came here.
    pub fn book(&self, hidden: &[String]) -> NicknameBook {
        let hidden: Vec<_> = hidden.iter().filter_map(|id| part(id)).collect();
        let shown = |names: &BTreeMap<String, String>| -> BTreeMap<String, String> {
            names
                .iter()
                .filter(|(contact, _)| !hidden.contains(contact))
                .filter_map(|(contact, name)| Some((contact.clone(), display_name(Some(name))?)))
                .collect()
        };
        self.0
            .iter()
            .map(|(owner, names)| (owner.clone(), shown(names)))
            .filter(|(_, names)| !names.is_empty())
            .collect()
    }
}

/// An account changed the names it gives: its id in hex. Its open windows name people again.
#[derive(Clone)]
pub struct NicknameChanges(broadcast::Sender<String>);

impl Default for NicknameChanges {
    fn default() -> Self {
        Self(broadcast::channel(16).0)
    }
}

impl NicknameChanges {
    pub fn tell(&self, owner: &str) {
        // No window is open: nobody to tell.
        let _ = self.0.send(owner.to_owned());
    }

    pub fn follow(&self) -> broadcast::Receiver<String> {
        self.0.subscribe()
    }
}

/// The names one window's account gives, as its source last read them (`NicknameSnapshot::given_by`). Its conversion
/// reads them.
#[derive(Clone, Default)]
pub struct WindowNames(Arc<Mutex<BTreeMap<String, String>>>);

impl WindowNames {
    pub fn new(first: BTreeMap<String, String>) -> Self {
        Self(Arc::new(Mutex::new(first)))
    }

    pub fn get(&self) -> MutexGuard<'_, BTreeMap<String, String>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// A window's source that is given again (`Fed::Over`) when its account changes a name, after it read the names it gives
/// into `names`. A change that was missed may have been its account's: that gives it again too.
pub struct Renaming<S> {
    native: S,
    changes: Option<broadcast::Receiver<String>>,
    owner: String,
    folder: Option<PathBuf>,
    names: WindowNames,
}

impl<S> Renaming<S> {
    /// `changes` is followed before `names` was read, so that no change falls between.
    pub fn new(
        native: S,
        changes: broadcast::Receiver<String>,
        owner: &str,
        folder: Option<PathBuf>,
        names: WindowNames,
    ) -> Self {
        Self {
            native,
            changes: Some(changes),
            owner: owner.to_lowercase(),
            folder,
            names,
        }
    }

    fn read(&self) {
        *self.names.get() = self.folder.as_deref().map_or_else(BTreeMap::new, |folder| {
            Nicknames::in_folder(folder)
                .snapshot()
                .given_by(&self.owner)
        });
    }
}

impl<S, T> SubscriptionSource for Renaming<S>
where
    S: SubscriptionSource<Item = Fed<T>>,
    T: Send + 'static,
{
    type Item = Fed<T>;
    const IN_FLIGHT: usize = S::IN_FLIGHT;

    async fn recv(&mut self) -> Received<Self::Item> {
        loop {
            let Some(changes) = self.changes.as_mut() else {
                return self.native.recv().await;
            };
            let change = tokio::select! {
                biased;
                received = self.native.recv() => return received,
                change = changes.recv() => change,
            };
            match change {
                Ok(owner) if !owner.eq_ignore_ascii_case(&self.owner) => {}
                Ok(_) | Err(RecvError::Lagged(_)) => {
                    self.read();
                    return Received::Item(Fed::Over);
                }
                Err(RecvError::Closed) => self.changes = None,
            }
        }
    }

    fn revision(item: &Self::Item) -> Option<Revision> {
        S::revision(item)
    }
}

/// The names as they are now, in the folder the runtime opens. Without one there are none.
pub fn snapshot_of(runtime: &AppRuntime) -> NicknameSnapshot {
    let folder = runtime.host().app_data();
    folder.map_or_else(NicknameSnapshot::default, |folder| {
        Nicknames::in_folder(folder).snapshot()
    })
}

/// One writer at a time in the process: a change reads the file, changes it and writes it.
static WRITER: Mutex<()> = Mutex::new(());

fn writer() -> MutexGuard<'static, ()> {
    WRITER.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The file.
pub struct Nicknames {
    path: PathBuf,
}

impl Nicknames {
    /// The file in `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self {
            path: folder.join(FILE_NAME),
        }
    }

    pub fn snapshot(&self) -> NicknameSnapshot {
        NicknameSnapshot(read(&self.path).unwrap_or_default())
    }

    fn change(&self, change: impl FnOnce(&mut NicknameBook)) -> io::Result<()> {
        let _writer = writer();
        // A file that cannot be understood is replaced rather than kept failing.
        let mut book = match read(&self.path) {
            Ok(book) => book,
            Err(error) if error.kind() == io::ErrorKind::InvalidData => NicknameBook::new(),
            Err(error) => return Err(error),
        };
        let before = book.clone();
        change(&mut book);
        book.retain(|_, names| !names.is_empty());
        if book == before {
            return Ok(());
        }
        if book.is_empty() {
            return remove(&self.path);
        }
        write(&self.path, &book)
    }

    /// `owner` calls `contact` what is left of `raw` once it is made safe; nothing left removes the nickname. Answers
    /// the name that is kept.
    pub fn set(&self, owner: &str, contact: &str, raw: &str) -> io::Result<Option<String>> {
        let nobody = || io::Error::new(io::ErrorKind::InvalidInput, "names nobody");
        let (owner, contact) = (
            part(owner).ok_or_else(nobody)?,
            part(contact).ok_or_else(nobody)?,
        );
        let name = display_name(Some(raw));
        self.change(|book| match &name {
            Some(name) => {
                book.entry(owner).or_default().insert(contact, name.clone());
            }
            None => {
                if let Some(names) = book.get_mut(&owner) {
                    names.remove(&contact);
                }
            }
        })?;
        Ok(name)
    }

    /// The account is gone, and its names for others with it. What others here call it stays theirs.
    pub fn forget(&self, owner: &str) -> io::Result<()> {
        let Some(owner) = part(owner) else {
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

    /// Takes what 0.1.16 kept in the web view's storage. A pair that has a name here keeps it: handed over twice, the
    /// older value does not come back over a newer one. What cannot be read is no nicknames, as the page read it.
    pub fn import(&self, kept: &str) -> io::Result<()> {
        let names: BTreeMap<String, serde_json::Value> =
            serde_json::from_str(kept).unwrap_or_default();
        let pairs: Vec<_> = names
            .iter()
            .filter_map(|(key, name)| {
                let (owner, contact) = key.split_once(':')?;
                Some((
                    part(owner)?,
                    part(contact)?,
                    display_name(Some(name.as_str()?))?,
                ))
            })
            .collect();
        if pairs.is_empty() {
            return Ok(());
        }
        self.change(|book| {
            for (owner, contact, name) in pairs {
                book.entry(owner)
                    .or_default()
                    .entry(contact)
                    .or_insert(name);
            }
        })
    }
}

fn read(path: &Path) -> io::Result<NicknameBook> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| io::ErrorKind::InvalidData.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(NicknameBook::new()),
        Err(error) => Err(error),
    }
}

/// Through a temporary file, so a reader never sees half of it.
fn write(path: &Path, book: &NicknameBook) -> io::Result<()> {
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
    const ANA: &str = "bb22";

    /// A window that never changes by itself.
    struct Still;

    impl SubscriptionSource for Still {
        type Item = Fed<()>;
        const IN_FLIGHT: usize = 1;

        async fn recv(&mut self) -> Received<Self::Item> {
            std::future::pending().await
        }
    }

    #[tokio::test]
    async fn a_window_is_given_again_with_the_names_when_its_account_changes_one() {
        let (folder, store) = store();
        let changes = NicknameChanges::default();
        let names = WindowNames::default();
        let mut renaming = Renaming::new(
            Still,
            changes.follow(),
            &ME.to_uppercase(),
            Some(folder.path().to_path_buf()),
            names.clone(),
        );
        // Another account's names change nothing here.
        changes.tell(ANA);
        let quiet =
            tokio::time::timeout(std::time::Duration::from_millis(50), renaming.recv()).await;
        assert!(quiet.is_err());
        store.set(ME, ANA, "Ana B").expect("set");
        changes.tell(ME);
        assert!(matches!(renaming.recv().await, Received::Item(Fed::Over)));
        assert_eq!(names.get().get(ANA).map(String::as_str), Some("Ana B"));
    }

    fn store() -> (tempfile::TempDir, Nicknames) {
        let folder = tempfile::tempdir().expect("folder");
        let store = Nicknames::in_folder(folder.path());
        (folder, store)
    }

    #[test]
    fn a_name_is_kept_by_who_gave_it_and_read_by_another_reader_of_the_folder() {
        let (folder, store) = store();
        assert_eq!(store.snapshot().of(ME, ANA), None);
        assert_eq!(
            store
                .set(ME, " BB22 ", "  Ana\u{202e}  from\nwork ")
                .expect("write"),
            Some("Ana from work".to_owned()),
            "made safe, on one line"
        );
        let other = Nicknames::in_folder(folder.path()).snapshot();
        assert_eq!(other.of(" AA11", ANA).as_deref(), Some("Ana from work"));
        assert_eq!(
            other.of(ANA, ME),
            None,
            "it is one account's name for another"
        );
        assert_eq!(other.of("cc33", ANA), None);
    }

    #[test]
    fn nothing_left_of_a_name_removes_it_and_the_last_one_takes_the_file() {
        let (folder, store) = store();
        store.set(ME, ANA, "Ana").expect("write");
        store.set(ME, "cc33", "Bo").expect("write");
        assert_eq!(store.set(ME, ANA, " \u{200b} ").expect("write"), None);
        assert_eq!(store.snapshot().of(ME, ANA), None);
        assert_eq!(store.snapshot().of(ME, "cc33").as_deref(), Some("Bo"));
        store.set(ME, "cc33", "").expect("write");
        assert!(!folder.path().join(FILE_NAME).exists());
        // Removing what is not there writes nothing.
        store.set(ME, ANA, "").expect("nothing to write");
        assert!(!folder.path().join(FILE_NAME).exists());
    }

    #[test]
    fn what_names_nobody_has_no_nickname() {
        let (folder, store) = store();
        for (owner, contact) in [("", ANA), (ME, " "), ("a:b", ANA), (ME, "b:c")] {
            assert!(
                store.set(owner, contact, "Ana").is_err(),
                "{owner} {contact}"
            );
            assert_eq!(store.snapshot().of(owner, contact), None);
        }
        assert!(!folder.path().join(FILE_NAME).exists());
    }

    #[test]
    fn an_account_that_goes_takes_its_names_for_others_and_an_erase_takes_all() {
        let (folder, store) = store();
        store.set(ME, ANA, "Ana").expect("write");
        store.set(ANA, ME, "Me").expect("write");
        store.forget(" AA11 ").expect("forget");
        let left = store.snapshot();
        assert_eq!(left.of(ME, ANA), None);
        assert_eq!(left.of(ANA, ME).as_deref(), Some("Me"));
        store.clear().expect("clear");
        assert_eq!(store.snapshot(), NicknameSnapshot::default());
        assert!(!folder.path().join(FILE_NAME).exists());
        store.clear().expect("nothing to clear");
    }

    #[test]
    fn the_book_is_without_the_device_s_own_accounts_and_safe() {
        let (folder, store) = store();
        store.set(ME, ANA, "Ana").expect("write");
        store.set(ME, "cc33", "My other one").expect("write");
        store.set("cc33", ME, "Me").expect("write");
        let book = store.snapshot().book(&["CC33".to_owned(), ME.to_owned()]);
        assert_eq!(
            book,
            NicknameBook::from([(ME.to_owned(), [(ANA.to_owned(), "Ana".to_owned())].into())]),
            "an account whose every name is hidden is not in it"
        );
        // A file changed by hand is made safe when it is read.
        fs::write(
            folder.path().join(FILE_NAME),
            r#"{"aa11":{"bb22":"A\u202ena\nB","cc33":"\u200b"}}"#,
        )
        .expect("write");
        let read = store.snapshot();
        assert_eq!(read.of(ME, ANA).as_deref(), Some("Ana B"));
        assert_eq!(read.of(ME, "cc33"), None);
        assert_eq!(
            read.book(&[]),
            NicknameBook::from([(ME.to_owned(), [(ANA.to_owned(), "Ana B".to_owned())].into())])
        );
    }

    #[test]
    fn a_file_that_cannot_be_read_has_no_names_and_is_replaced_by_the_next_one() {
        let (folder, store) = store();
        fs::write(folder.path().join(FILE_NAME), "not json").expect("write");
        assert_eq!(store.snapshot(), NicknameSnapshot::default());
        store.set(ME, ANA, "Ana").expect("write");
        assert_eq!(store.snapshot().of(ME, ANA).as_deref(), Some("Ana"));
    }

    #[test]
    fn what_the_web_view_kept_is_taken_once_and_never_over_a_newer_name() {
        let (_folder, store) = store();
        let kept = r#"{"AA11:bb22":"  Ana ","aa11:cc33":"Bo","aa11":"no pair","a:b:c":"three","aa11:dd44":7,":bb22":"nobody","aa11:ee55":" "}"#;
        store.import(kept).expect("import");
        let taken = store.snapshot();
        assert_eq!(taken.of(ME, ANA).as_deref(), Some("Ana"));
        assert_eq!(taken.of(ME, "cc33").as_deref(), Some("Bo"));
        assert_eq!(taken.book(&[]).get(ME).map(BTreeMap::len), Some(2));
        assert_eq!(taken.book(&[]).len(), 1, "what names nobody is not taken");

        store.set(ME, ANA, "Ana B").expect("write");
        store.import(kept).expect("import again");
        assert_eq!(store.snapshot().of(ME, ANA).as_deref(), Some("Ana B"));

        for unreadable in ["", "not json", "[]", "null", r#""text""#] {
            store.import(unreadable).expect("nothing to take");
        }
        assert_eq!(store.snapshot().of(ME, "cc33").as_deref(), Some("Bo"));
    }
}
