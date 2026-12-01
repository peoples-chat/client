// SPDX-License-Identifier: AGPL-3.0-only
//! Debug builds on computers only: account secrets in files instead of the platform keychain, which asks for the login
//! password after every rebuild. See docs/development.md.
//!
//! Every secret MDK stores goes through one `AccountSecretStore`, keyed by account id: the signing key, the database key
//! of an account with an external signer, and that signer's session key. All other database keys are derived from the
//! signing key. The files are keyed by account id too, so MDK sees the same store as with the keychain.

use std::{
    collections::{BTreeMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use marmot_account::{
    AccountHome, AccountHomeError, AccountHomeResult, AccountSecretStore, AccountSummary,
    ExternalSecretMode, KeychainSecretStore, LocalFileSecretStore,
};
use nostr::prelude::Keys;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::storage_root;

/// In the storage root.
const DIRECTORY: &str = "development-secrets";
const JOURNAL: &str = "keychain-move.json";

// MDK's, private in its `home.rs` (3fce954). The tests compare them with what MDK does.
const DATABASE_PREFIX: &str = ".external-sqlcipher/";
const SESSION_PREFIX: &str = ".nip46-client/";
const SESSION_FILES: [&str; 2] = [".nip46-session.json", ".nip46-session-removing.json"];

/// Opens the keychain under a service name. Called when the keychain is first needed, and not before.
pub type OpenKeychain =
    Arc<dyn Fn(&str) -> AccountHomeResult<Arc<dyn AccountSecretStore>> + Send + Sync>;

/// Where a debug build on a computer writes secrets.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WriteTo {
    /// Secrets an earlier build left in the keychain move into files.
    Files,
    /// The keychain was asked for. A secret that is in a file is still read from there.
    Keychain,
}

/// What [`SecretStorage::Development`](super::SecretStorage::Development) holds.
#[derive(Clone)]
pub struct DevelopmentSecrets {
    pub write_to: WriteTo,
    pub open_keychain: OpenKeychain,
    /// Gets neither secrets nor account ids.
    pub log: Arc<dyn Fn(&str) + Send + Sync>,
}

impl DevelopmentSecrets {
    /// Over the platform keychain, logging to the terminal.
    pub fn platform(write_to: WriteTo) -> Self {
        Self {
            write_to,
            open_keychain: Arc::new(|service| Ok(Arc::new(KeychainSecretStore::new(service)?))),
            log: Arc::new(|line| eprintln!("Keys: {line}")),
        }
    }
}

/// How far the move of one secret got. A secret without a step is in its file, or in the keychain of an account that was
/// not looked at yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Step {
    /// It is in the keychain, and may be in the file: the keychain's is right.
    Moving,
    /// The file is right, or the account is gone. Only the keychain's is left to remove.
    Leftover,
    /// The keychain said that it has none.
    Absent,
}

#[derive(Default)]
struct State {
    /// While the runtime opens, the keychain is asked for what is in no file.
    searching: bool,
    /// Secrets that could not be moved in this run.
    kept: HashSet<String>,
    steps: BTreeMap<String, Step>,
    keychain: Option<Arc<dyn AccountSecretStore>>,
    moved: usize,
}

impl State {
    fn may_be_in_the_keychain(&self, id: &str) -> bool {
        match self.steps.get(id) {
            Some(Step::Moving) => true,
            Some(Step::Leftover | Step::Absent) => false,
            None => self.searching || self.kept.contains(id),
        }
    }

    /// Whether the keychain has to be cleared when the secret is replaced or removed.
    fn has_a_copy_in_the_keychain(&self, id: &str) -> bool {
        self.kept.contains(id) || matches!(self.steps.get(id), Some(Step::Moving | Step::Leftover))
    }
}

pub(super) struct DevelopmentSecretStore {
    config: DevelopmentSecrets,
    service: String,
    directory: PathBuf,
    files: Box<dyn AccountSecretStore>,
    state: Mutex<State>,
}

impl DevelopmentSecretStore {
    pub(super) fn open(root: &Path, service: String, config: DevelopmentSecrets) -> Self {
        let directory = root.join(DIRECTORY);
        let files = Box::new(LocalFileSecretStore::new(&directory));
        Self::with_files(directory, service, config, files)
    }

    fn with_files(
        directory: PathBuf,
        service: String,
        config: DevelopmentSecrets,
        files: Box<dyn AccountSecretStore>,
    ) -> Self {
        let state = State {
            searching: config.write_to == WriteTo::Files,
            steps: read_journal(&directory.join(JOURNAL)),
            ..State::default()
        };
        Self {
            config,
            service,
            directory,
            files,
            state: Mutex::new(state),
        }
    }

    /// Moves what an earlier build left in the keychain. `home` is the account home over this store. Only the owner of
    /// the storage root may call it, before the runtime starts: afterwards the keychain is asked for nothing but the
    /// secrets that could not be moved.
    pub(super) fn settle(&self, home: &AccountHome) {
        if self.config.write_to == WriteTo::Keychain {
            return;
        }
        self.finish_interrupted_moves();
        // Reading a secret moves it, and an error is logged there.
        for account in home.accounts().unwrap_or_default() {
            self.settle_session(home, &account);
            if account.local_signing {
                let _ = home.load_signing_keys(&account.label);
            } else if account.external_signing {
                let _ = home.external_database_secret(&account.label, ExternalSecretMode::Existing);
            }
        }
        // A setup that was interrupted has a secret and no record yet, and the id as its label.
        for entry in fs::read_dir(home.root().join("accounts"))
            .into_iter()
            .flatten()
            .flatten()
        {
            if let Some(label) = entry.file_name().to_str().filter(|label| is_id(label))
                && home.account(label).is_err()
            {
                let _ = self.has_secret_for_account_id(label);
            }
        }
        let mut state = self.state();
        state.searching = false;
        if state.moved > 0 {
            self.log(&format!(
                "{} secret(s) moved from the keychain into files",
                state.moved
            ));
        }
    }

    /// The session's key is looked for without MDK, which does not read it when its removal was interrupted or its record
    /// is damaged or lost. Without a record it is looked for until the database key was settled, which comes after this:
    /// an account of this build, which has its database key in a file, is not looked up.
    fn settle_session(&self, home: &AccountHome, account: &AccountSummary) {
        let directory = home.root().join("accounts").join(&account.label);
        let recorded = SESSION_FILES
            .iter()
            .any(|name| fs::symlink_metadata(directory.join(name)).is_ok());
        let database = synthetic_id(DATABASE_PREFIX, &account.label);
        let unsettled = account.external_signing
            && !self.has_file(&database).unwrap_or(false)
            && !self.state().steps.contains_key(&database);
        if !recorded && !unsettled {
            return;
        }
        let id = synthetic_id(SESSION_PREFIX, &account.label);
        if self.has_secret_for_account_id(&id).is_err() && !self.has_file(&id).unwrap_or(false) {
            // Without a record nothing else would name it at the next start.
            let mut state = self.state();
            state.steps.insert(id, Step::Moving);
            self.save_if_possible(&state);
        }
    }

    fn finish_interrupted_moves(&self) {
        let mut state = self.state();
        for (id, step) in state.steps.clone() {
            match step {
                Step::Moving => {
                    let _ = self.adopt(&mut state, &id);
                }
                Step::Leftover => {
                    if self.clear_keychain(&mut state, &id).is_err() {
                        self.log_leftover();
                    }
                }
                Step::Absent => {}
            }
        }
    }

    fn has_file(&self, id: &str) -> AccountHomeResult<bool> {
        self.files.has_secret_for_label(id)
    }

    fn load_file(&self, id: &str) -> AccountHomeResult<Keys> {
        match self.files.load_secret(&entry(id)) {
            // As the keychain says it.
            Err(AccountHomeError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                Err(AccountHomeError::SecretNotFound(id.to_owned()))
            }
            loaded => loaded,
        }
    }

    fn load(&self, id: &str) -> AccountHomeResult<Keys> {
        if self.has_file(id)? {
            return self.load_file(id);
        }
        let mut state = self.state();
        // Another thread may have moved it.
        if self.has_file(id)? {
            return self.load_file(id);
        }
        if self.config.write_to == WriteTo::Keychain {
            return self.keychain(&mut state)?.load_secret(&entry(id));
        }
        if !state.may_be_in_the_keychain(id) {
            return Err(AccountHomeError::SecretNotFound(id.to_owned()));
        }
        self.adopt(&mut state, id)
    }

    /// Reads a secret from the keychain and moves it into its file. When that fails it stays where it is, and the next
    /// read tries again.
    fn adopt(&self, state: &mut State, id: &str) -> AccountHomeResult<Keys> {
        let loaded = self
            .keychain(state)
            .and_then(|keychain| keychain.load_secret(&entry(id)));
        match loaded {
            Ok(keys) => {
                if let Err(why) = self.move_to_file(state, id, &keys) {
                    self.keep(state, id, why);
                }
                Ok(keys)
            }
            Err(AccountHomeError::SecretNotFound(_)) => {
                state.kept.remove(id);
                let here = self.has_file(id)?;
                if here {
                    // The move was interrupted after the keychain was cleared.
                    state.steps.remove(id);
                } else {
                    state.steps.insert(id.to_owned(), Step::Absent);
                }
                self.save_if_possible(state);
                self.load_file(id)
            }
            Err(error) => {
                self.keep(state, id, "the keychain did not give it");
                Err(error)
            }
        }
    }

    fn move_to_file(&self, state: &mut State, id: &str, keys: &Keys) -> Result<(), &'static str> {
        state.steps.insert(id.to_owned(), Step::Moving);
        self.save(state)
            .map_err(|_| "its move could not be written down")?;
        self.files
            .write_secret(&entry(id), keys)
            .map_err(|_| "its file could not be written")?;
        let same = self
            .load_file(id)
            .is_ok_and(|read| read.secret_key() == keys.secret_key());
        if !same {
            let _ = self.remove_file(id);
            return Err("its file did not read back the same");
        }
        state.kept.remove(id);
        state.moved += 1;
        state.steps.insert(id.to_owned(), Step::Leftover);
        self.save_if_possible(state);
        if self.clear_keychain(state, id).is_err() {
            self.log_leftover();
        }
        Ok(())
    }

    /// Removes a secret from the keychain. On an error it is tried again at the next start.
    fn clear_keychain(&self, state: &mut State, id: &str) -> AccountHomeResult<()> {
        self.keychain(state)?.remove_secret(&entry(id))?;
        state.kept.remove(id);
        state.steps.remove(id);
        self.save_if_possible(state);
        Ok(())
    }

    /// The file and everything beside it, such as what an interrupted write left.
    fn remove_file(&self, id: &str) -> AccountHomeResult<()> {
        self.files.remove_secret(&entry(id))?;
        if is_id(id) {
            match fs::remove_dir_all(self.directory.join("accounts").join(id)) {
                Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
                _ => {}
            }
        }
        Ok(())
    }

    fn keep(&self, state: &mut State, id: &str, why: &str) {
        if state.kept.insert(id.to_owned()) {
            self.log(&format!(
                "a secret stays in the keychain and is moved later: {why}"
            ));
        }
    }

    fn log_leftover(&self) {
        self.log("a secret is in its file, and its copy in the keychain could not be removed");
    }

    fn log(&self, line: &str) {
        (self.config.log)(line);
    }

    fn keychain(&self, state: &mut State) -> AccountHomeResult<Arc<dyn AccountSecretStore>> {
        if let Some(keychain) = &state.keychain {
            return Ok(keychain.clone());
        }
        let keychain = (self.config.open_keychain)(&self.service)?;
        state.keychain = Some(keychain.clone());
        Ok(keychain)
    }

    fn save(&self, state: &State) -> io::Result<()> {
        write_journal(&self.directory, &state.steps)
    }

    /// Where losing the step costs no secret, only another look into the keychain or a copy left there.
    fn save_if_possible(&self, state: &State) {
        if self.save(state).is_err() {
            self.log("the progress of the move from the keychain could not be written down");
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl AccountSecretStore for DevelopmentSecretStore {
    fn has_secret_for_label(&self, _label: &str) -> AccountHomeResult<bool> {
        // As the keychain, which knows account ids only.
        Ok(false)
    }

    fn has_secret_for_account_id(&self, account_id_hex: &str) -> AccountHomeResult<bool> {
        match self.load(account_id_hex) {
            Ok(_) => Ok(true),
            Err(AccountHomeError::SecretNotFound(_)) => Ok(false),
            Err(error) => Err(error),
        }
    }

    fn write_secret(&self, account: &AccountSummary, keys: &Keys) -> AccountHomeResult<()> {
        let id = account.account_id_hex.as_str();
        let mut state = self.state();
        if self.config.write_to == WriteTo::Keychain {
            self.keychain(&mut state)?.write_secret(&entry(id), keys)?;
            if state.steps.remove(id).is_some() {
                self.save_if_possible(&state);
            }
            return self.remove_file(id);
        }
        self.files.write_secret(&entry(id), keys)?;
        if state.has_a_copy_in_the_keychain(id) {
            state.steps.insert(id.to_owned(), Step::Leftover);
            self.save_if_possible(&state);
            if self.clear_keychain(&mut state, id).is_err() {
                self.log_leftover();
            }
        } else if state.steps.remove(id).is_some() {
            self.save_if_possible(&state);
        }
        Ok(())
    }

    fn load_secret(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        self.load(&account.account_id_hex)
    }

    fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
        let id = account.account_id_hex.as_str();
        let mut state = self.state();
        let file = self.remove_file(id);
        if self.config.write_to == WriteTo::Keychain || state.has_a_copy_in_the_keychain(id) {
            state.steps.insert(id.to_owned(), Step::Leftover);
            self.save_if_possible(&state);
            self.clear_keychain(&mut state, id)?;
        } else if state.steps.remove(id).is_some() {
            self.save_if_possible(&state);
        }
        file
    }
}

/// Names a secret in both stores: the keychain goes by the id, the files by the label.
fn entry(id: &str) -> AccountSummary {
    AccountSummary {
        label: id.to_owned(),
        account_id_hex: id.to_owned(),
        local_signing: true,
        external_signing: false,
        signed_out: false,
        unlinked: false,
    }
}

/// The id MDK gives a secret that is not an account's own key.
fn synthetic_id(prefix: &str, label: &str) -> String {
    hex::encode(Sha256::digest(format!("{prefix}{label}")))
}

fn is_id(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Nothing when it is missing or damaged: the accounts are looked at again, and a secret that is in both places is then
/// read from its file.
fn read_journal(path: &Path) -> BTreeMap<String, Step> {
    fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write_journal(directory: &Path, steps: &BTreeMap<String, Step>) -> io::Result<()> {
    storage_root::create_private(directory)?;
    let path = directory.join(JOURNAL);
    let next = directory.join(format!("{JOURNAL}.new"));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&next)?;
    serde_json::to_writer(&mut file, steps)?;
    file.sync_all()?;
    drop(file);
    fs::rename(next, path)
}

#[cfg(test)]
#[path = "development_secrets_tests.rs"]
mod tests;
