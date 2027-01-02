// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/SignUpDraftStore.swift. The invite is ours (UI
// spec P0, card 9): White Noise has no invite links.
//! The journal of a sign-up that did not finish: what was entered, the account it made and how far it got. Never a key,
//! and never what MDK keeps itself. It is one file beside MDK's folder; 0.1.16 kept it in the web view's storage
//! (`onboarding.signUpDraft`, W-15), which it is imported from once.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{accounts::UserProfile, ipc::redact};

const FILE_NAME: &str = "sign-up.json";
/// What the web view's storage kept it under.
pub const WEB_STORAGE_KEY: &str = "onboarding.signUpDraft";
/// A photo is in it, as base64.
pub const MAX_LENGTH: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SignUpStage {
    Editing,
    Creating,
    Setup,
    Uploading,
    Publishing,
    Completed,
    Resetting,
}

/// A photo ready to be uploaded.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePhoto {
    /// Base64.
    pub data: String,
    pub media_type: String,
    pub dim: String,
}
redact!(ProfilePhoto);

/// The one-time invite link opened before there was a profile: the sign-up leads to the inviter's chat.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SignUpInvite {
    pub npub: String,
    pub token: String,
}
redact!(SignUpInvite);

/// The journal as it is written. A journal of an earlier version can have `about` too; the form has no About any more,
/// and it is not read.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignUpJournal {
    pub version: u8,
    pub id: String,
    pub revision: u64,
    pub display_name: String,
    pub photo: Option<ProfilePhoto>,
    pub uploaded_photo_url: Option<String>,
    pub account_ref: Option<String>,
    pub account_id_hex: Option<String>,
    /// The accounts there were before this one was created.
    pub baseline_account_ids: Option<Vec<String>>,
    pub stage: SignUpStage,
    /// A journal of an earlier version has none.
    #[serde(default)]
    pub invite: Option<SignUpInvite>,
}
redact!(SignUpJournal);

/// A journal's own name: nobody else's, as a UUID was on the page.
fn new_id() -> String {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).expect("the system's randomness");
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl SignUpJournal {
    pub fn new(invite: Option<SignUpInvite>) -> Self {
        Self {
            version: 1,
            id: new_id(),
            revision: 0,
            display_name: String::new(),
            photo: None,
            uploaded_photo_url: None,
            account_ref: None,
            account_id_hex: None,
            baseline_account_ids: None,
            stage: SignUpStage::Editing,
            invite,
        }
    }

    /// Whether it was submitted. A form that was only filled in is not kept.
    pub fn requires_recovery(&self) -> bool {
        self.stage != SignUpStage::Editing
            || self.baseline_account_ids.is_some()
            || self.account_id_hex.is_some()
    }

    /// Whether it is kept over a restart: once it was submitted, or while it holds an invite, so that a restart keeps
    /// that.
    pub fn is_kept(&self) -> bool {
        self.requires_recovery() || self.invite.is_some()
    }

    /// The identity's first profile. A photo needs the account to upload, so it follows in a later one.
    pub fn initial_profile(&self) -> Option<UserProfile> {
        let name = pc_rules::text::display_name(Some(&self.display_name))?;
        Some(UserProfile {
            name: Some(name.clone()),
            display_name: Some(name),
            about: None,
            picture: None,
            banner: None,
            nip05: None,
            lud16: None,
        })
    }

    pub fn matches_published_profile(&self, profile: &UserProfile) -> bool {
        let name = pc_rules::text::display_name(Some(&self.display_name));
        profile.name == name
            && profile.display_name == name
            && profile.picture == self.uploaded_photo_url
    }
}

/// Why a journal cannot be gone on with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JournalError {
    /// It is there and cannot be read. It stays.
    Unreadable,
    /// The account it names is not on this device, signed in.
    AccountUnavailable,
    /// An account came after it that it does not name: it can have been imported after creation failed.
    AmbiguousAccount,
    WriteFailed,
}

/// An account on this device, as the sign-up needs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignUpAccount {
    pub account_ref: String,
    pub account_id_hex: String,
    pub signed_out: bool,
}

/// The account this journal created, among those on the device.
pub fn recovered_account(
    journal: &SignUpJournal,
    accounts: &[SignUpAccount],
) -> Result<Option<SignUpAccount>, JournalError> {
    let mut signed_in = accounts.iter().filter(|account| !account.signed_out);
    if let Some(id) = &journal.account_id_hex {
        if let Some(account) = signed_in.find(|account| account.account_id_hex == *id) {
            return Ok(Some(account.clone()));
        }
        return if journal.stage == SignUpStage::Resetting {
            Ok(None)
        } else {
            Err(JournalError::AccountUnavailable)
        };
    }
    let Some(before) = &journal.baseline_account_ids else {
        return Ok(None);
    };
    if signed_in.all(|account| before.contains(&account.account_id_hex)) {
        return Ok(None);
    }
    // A new account, even the only one, is not proof that it is ours.
    Err(JournalError::AmbiguousAccount)
}

fn read(text: &[u8]) -> Result<SignUpJournal, JournalError> {
    if text.len() > MAX_LENGTH {
        return Err(JournalError::Unreadable);
    }
    let journal: SignUpJournal =
        serde_json::from_slice(text).map_err(|_| JournalError::Unreadable)?;
    if journal.version != 1 {
        return Err(JournalError::Unreadable);
    }
    Ok(journal)
}

/// Where the journal is kept: a file, or memory where the core has no folder.
trait Place: Send {
    fn get(&self) -> io::Result<Option<Vec<u8>>>;
    fn put(&mut self, bytes: &[u8]) -> io::Result<()>;
    fn remove(&mut self) -> io::Result<()>;
}

struct File(PathBuf);

impl Place for File {
    fn get(&self) -> io::Result<Option<Vec<u8>>> {
        match fs::read(&self.0) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Through a temporary file, so a reader never sees half of it.
    fn put(&mut self, bytes: &[u8]) -> io::Result<()> {
        if let Some(folder) = self.0.parent() {
            fs::create_dir_all(folder)?;
        }
        let temporary = self.0.with_extension("json.tmp");
        fs::write(&temporary, bytes)?;
        fs::rename(&temporary, &self.0)
    }

    fn remove(&mut self) -> io::Result<()> {
        match fs::remove_file(&self.0) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

/// Where the core has no folder, and a test's, which can refuse to write. Its clones share what it holds.
#[derive(Clone, Default)]
pub struct Memory {
    bytes: Arc<Mutex<Option<Vec<u8>>>>,
    refuses: Arc<AtomicBool>,
}

impl Memory {
    pub fn text(&self) -> Option<String> {
        let bytes = self.bytes.lock().unwrap_or_else(PoisonError::into_inner);
        bytes
            .as_ref()
            .map(|it| String::from_utf8_lossy(it).into_owned())
    }

    pub fn set_text(&self, text: Option<&str>) {
        *self.bytes.lock().unwrap_or_else(PoisonError::into_inner) =
            text.map(|it| it.as_bytes().to_vec());
    }

    pub fn refuse(&self, refuses: bool) {
        self.refuses.store(refuses, Ordering::SeqCst);
    }
}

impl Place for Memory {
    fn get(&self) -> io::Result<Option<Vec<u8>>> {
        Ok(self
            .bytes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone())
    }

    fn put(&mut self, bytes: &[u8]) -> io::Result<()> {
        if self.refuses.load(Ordering::SeqCst) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        *self.bytes.lock().unwrap_or_else(PoisonError::into_inner) = Some(bytes.to_vec());
        Ok(())
    }

    fn remove(&mut self) -> io::Result<()> {
        if self.refuses.load(Ordering::SeqCst) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        *self.bytes.lock().unwrap_or_else(PoisonError::into_inner) = None;
        Ok(())
    }
}

struct Inner {
    place: Box<dyn Place>,
    last_revision: Option<u64>,
    current_id: Option<String>,
    closed: Vec<String>,
}

/// One journal. Unlike the settings, a refused write must be known: an account follows it.
pub struct JournalStore {
    inner: Mutex<Inner>,
}

impl JournalStore {
    fn with(place: Box<dyn Place>) -> Self {
        Self {
            inner: Mutex::new(Inner {
                place,
                last_revision: None,
                current_id: None,
                closed: Vec::new(),
            }),
        }
    }

    /// The file in `folder`, which is the folder MDK's own folder is in.
    pub fn in_folder(folder: &Path) -> Self {
        Self::with(Box::new(File(folder.join(FILE_NAME))))
    }

    pub fn in_memory(memory: Memory) -> Self {
        Self::with(Box::new(memory))
    }

    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The journal there is. One that cannot be read is an error, and stays.
    pub fn load(&self) -> Result<Option<SignUpJournal>, JournalError> {
        let mut inner = self.inner();
        let bytes = inner.place.get().map_err(|_| JournalError::Unreadable)?;
        let Some(bytes) = bytes else { return Ok(None) };
        let journal = read(&bytes)?;
        inner.current_id = Some(journal.id.clone());
        inner.last_revision = Some(
            inner
                .last_revision
                .map_or(journal.revision, |it| it.max(journal.revision)),
        );
        if journal.is_kept() {
            return Ok(Some(journal));
        }
        // One that is not kept goes; one that cannot be removed is not read again.
        let _ = Self::clear_in(&mut inner, &journal.id);
        Ok(None)
    }

    /// An older revision, one of a cleared journal, or one not kept is not written.
    pub fn save(&self, journal: &SignUpJournal) -> Result<(), JournalError> {
        let mut inner = self.inner();
        if !journal.is_kept() || inner.closed.contains(&journal.id) {
            return Ok(());
        }
        if inner.current_id.as_deref() == Some(&journal.id)
            && inner
                .last_revision
                .is_some_and(|last| journal.revision <= last)
        {
            return Ok(());
        }
        let bytes = serde_json::to_vec(journal).map_err(|_| JournalError::WriteFailed)?;
        if bytes.len() > MAX_LENGTH {
            return Err(JournalError::WriteFailed);
        }
        inner
            .place
            .put(&bytes)
            .map_err(|_| JournalError::WriteFailed)?;
        inner.current_id = Some(journal.id.clone());
        inner.last_revision = Some(journal.revision);
        Ok(())
    }

    pub fn clear(&self, id: &str) -> Result<(), JournalError> {
        Self::clear_in(&mut self.inner(), id)
    }

    fn clear_in(inner: &mut Inner, id: &str) -> Result<(), JournalError> {
        if inner
            .current_id
            .as_deref()
            .is_some_and(|current| current != id)
        {
            return Ok(());
        }
        inner
            .place
            .remove()
            .map_err(|_| JournalError::WriteFailed)?;
        inner.closed.push(id.to_owned());
        inner.current_id = None;
        inner.last_revision = None;
        Ok(())
    }

    /// The one that could not be read.
    pub fn discard_unrestorable(&self) -> Result<(), JournalError> {
        let mut inner = self.inner();
        let id = inner.current_id.clone().unwrap_or_else(new_id);
        Self::clear_in(&mut inner, &id)
    }

    /// Whatever there is, readable or not.
    pub fn discard_all(&self) -> Result<(), JournalError> {
        let mut inner = self.inner();
        inner
            .place
            .remove()
            .map_err(|_| JournalError::WriteFailed)?;
        inner.current_id = None;
        inner.last_revision = None;
        Ok(())
    }

    /// Takes over what the web view kept, unless there is one here already. True when it is here now.
    pub fn import(&self, value: &str) -> bool {
        let mut inner = self.inner();
        if matches!(inner.place.get(), Ok(Some(_))) {
            return true;
        }
        // One that cannot be read is kept as it is: restoring it says so, and only discarding it goes on.
        inner.place.put(value.as_bytes()).is_ok()
    }
}
