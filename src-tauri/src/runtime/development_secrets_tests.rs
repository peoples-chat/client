// SPDX-License-Identifier: AGPL-3.0-only
//! The files and the move out of the keychain, over a keychain double. Nothing here opens the platform keychain.

use marmot_account::{Nip46Removal, Nip46SessionRecord};
use tempfile::TempDir;

use super::*;
use crate::runtime::testing::MemorySecretStore;

#[derive(Default)]
struct Script {
    /// Every call, opening the keychain included.
    calls: usize,
    declines: bool,
    keeps_everything: bool,
}

/// A keychain that counts, and refuses what it is told to.
#[derive(Clone, Default)]
struct Keychain {
    secrets: MemorySecretStore,
    script: Arc<Mutex<Script>>,
}

impl Keychain {
    fn script(&self) -> MutexGuard<'_, Script> {
        self.script.lock().expect("script")
    }

    fn call(&self) -> AccountHomeResult<()> {
        let mut script = self.script();
        script.calls += 1;
        if script.declines {
            return Err(AccountHomeError::SecretStore("declined".to_owned()));
        }
        Ok(())
    }

    fn holds(&self, id: &str) -> bool {
        self.secrets.has_secret_for_account_id(id).expect("look up")
    }

    fn take_calls(&self) -> usize {
        std::mem::take(&mut self.script().calls)
    }
}

impl AccountSecretStore for Keychain {
    fn has_secret_for_label(&self, _label: &str) -> AccountHomeResult<bool> {
        Ok(false)
    }

    fn has_secret_for_account_id(&self, id: &str) -> AccountHomeResult<bool> {
        self.call()?;
        self.secrets.has_secret_for_account_id(id)
    }

    fn write_secret(&self, account: &AccountSummary, keys: &Keys) -> AccountHomeResult<()> {
        self.call()?;
        self.secrets.write_secret(account, keys)
    }

    fn load_secret(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        self.call()?;
        self.secrets.load_secret(account)
    }

    fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
        self.call()?;
        if self.script().keeps_everything {
            return Err(AccountHomeError::SecretStore("kept".to_owned()));
        }
        self.secrets.remove_secret(account)
    }
}

/// Files whose content comes back changed.
struct ChangedFiles(LocalFileSecretStore);

impl AccountSecretStore for ChangedFiles {
    fn has_secret_for_label(&self, label: &str) -> AccountHomeResult<bool> {
        self.0.has_secret_for_label(label)
    }

    fn write_secret(&self, account: &AccountSummary, _keys: &Keys) -> AccountHomeResult<()> {
        self.0.write_secret(account, &Keys::generate())
    }

    fn load_secret(&self, account: &AccountSummary) -> AccountHomeResult<Keys> {
        self.0.load_secret(account)
    }

    fn remove_secret(&self, account: &AccountSummary) -> AccountHomeResult<()> {
        self.0.remove_secret(account)
    }
}

/// A storage root and the keychain beside it, over several starts of the app.
struct Computer {
    root: TempDir,
    keychain: Keychain,
    log: Arc<Mutex<Vec<String>>>,
}

impl Computer {
    fn new() -> Self {
        Self {
            root: tempfile::tempdir().expect("temporary directory"),
            keychain: Keychain::default(),
            log: Arc::default(),
        }
    }

    /// The account home of an earlier debug build, over the keychain alone.
    fn earlier_build(&self) -> AccountHome {
        AccountHome::open_with_secret_store(self.root.path(), Arc::new(self.keychain.clone()))
    }

    /// An account an earlier debug build made.
    fn earlier_account(&self) -> (String, Keys) {
        let home = self.earlier_build();
        let account = home.create_nostr_account().expect("create");
        let keys = home.load_signing_keys(&account.label).expect("keys");
        self.keychain.take_calls();
        (account.account_id_hex, keys)
    }

    /// An account with an external signer and its session, made by an earlier debug build: the user, the database key
    /// and the session's key.
    fn earlier_external_account(&self) -> (String, [u8; 32], Keys) {
        let home = self.earlier_build();
        let user = Keys::generate().public_key().to_hex();
        let client = Keys::generate();
        home.add_external_signer_account(&user).expect("add");
        let database = home
            .external_database_secret(&user, ExternalSecretMode::Create)
            .expect("create");
        home.store_nip46_session(&user, &client, &session(&user, &client))
            .expect("store");
        for prefix in [DATABASE_PREFIX, SESSION_PREFIX] {
            let id = synthetic_id(prefix, &user);
            assert!(self.keychain.holds(&id), "MDK names {prefix} otherwise");
        }
        self.keychain.take_calls();
        (user, *database, client)
    }

    /// Neither place has a secret of the removed account, and no start asks the keychain.
    fn assert_removed(&self, user: &str) {
        assert!(!self.keychain.holds(user));
        for prefix in [DATABASE_PREFIX, SESSION_PREFIX] {
            let id = synthetic_id(prefix, user);
            assert!(!self.keychain.holds(&id), "{prefix} in the keychain");
            assert!(!self.file(&id).exists(), "{prefix} in a file");
        }
        self.keychain.take_calls();
        self.start();
        assert_eq!(self.keychain.take_calls(), 0);
    }

    fn secrets(&self, write_to: WriteTo) -> DevelopmentSecrets {
        let (keychain, log) = (self.keychain.clone(), self.log.clone());
        DevelopmentSecrets {
            write_to,
            open_keychain: Arc::new(move |service| {
                assert_eq!(service, "the service");
                keychain.call()?;
                Ok(Arc::new(keychain.clone()))
            }),
            log: Arc::new(move |line| log.lock().expect("log").push(line.to_owned())),
        }
    }

    fn store(&self, write_to: WriteTo) -> DevelopmentSecretStore {
        DevelopmentSecretStore::open(
            self.root.path(),
            "the service".to_owned(),
            self.secrets(write_to),
        )
    }

    fn settled(&self, store: DevelopmentSecretStore) -> AccountHome {
        let store = Arc::new(store);
        let home = AccountHome::open_with_secret_store(self.root.path(), store.clone());
        store.settle(&home);
        home
    }

    /// A start of this build.
    fn start(&self) -> AccountHome {
        self.settled(self.store(WriteTo::Files))
    }

    fn start_with_the_keychain(&self) -> AccountHome {
        self.settled(self.store(WriteTo::Keychain))
    }

    fn directory(&self) -> PathBuf {
        self.root.path().join(DIRECTORY)
    }

    fn file(&self, id: &str) -> PathBuf {
        self.directory()
            .join("accounts")
            .join(id)
            .join("secret.json")
    }

    fn write_steps(&self, steps: &[(&str, Step)]) {
        let steps = steps
            .iter()
            .map(|(id, step)| ((*id).to_owned(), *step))
            .collect();
        write_journal(&self.directory(), &steps).expect("write the journal");
    }

    fn steps(&self) -> BTreeMap<String, Step> {
        read_journal(&self.directory().join(JOURNAL))
    }

    fn take_log(&self) -> Vec<String> {
        std::mem::take(&mut *self.log.lock().expect("log"))
    }

    /// No start and no use of the account needs the keychain any more.
    fn assert_settled(&self, id: &str, keys: &Keys) {
        self.keychain.take_calls();
        let home = self.start();
        assert_eq!(&home.load_signing_keys(id).expect("load"), keys);
        assert_eq!(self.keychain.take_calls(), 0);
        assert!(self.file(id).exists());
        assert!(!self.keychain.holds(id));
        assert!(self.steps().is_empty());
    }
}

fn session(user: &str, client: &Keys) -> Nip46SessionRecord {
    Nip46SessionRecord {
        version: 1,
        user_public_key: user.to_owned(),
        remote_signer_public_key: Keys::generate().public_key().to_hex(),
        client_public_key: client.public_key().to_hex(),
        relays: vec!["ws://127.0.0.1:9".to_owned()],
        name: "signer".to_owned(),
        permission_version: 1,
        permissions: vec!["sign_event".to_owned()],
    }
}

#[test]
fn without_earlier_accounts_the_keychain_is_never_opened() {
    let computer = Computer::new();
    let home = computer.start();
    let alice = home.create_nostr_account().expect("create").label;
    home.load_signing_keys(&alice).expect("load");
    let bob = Keys::generate();
    let nsec = bob.secret_key().to_secret_hex();
    home.import_nostr_account_idempotent(&nsec).expect("import");
    let bob = bob.public_key().to_hex();

    let home = computer.start();
    home.set_account_signed_out(&alice, true).expect("sign out");
    home.load_signing_keys(&alice).expect("a signed-out key");
    home.remove_account(&alice).expect("remove");
    home.remove_account(&bob).expect("remove");
    assert!(home.load_signing_keys(&alice).is_err());
    assert!(!computer.file(&alice).exists());
    assert!(!computer.file(&bob).exists());

    computer.start();
    assert_eq!(computer.keychain.take_calls(), 0);
    assert!(computer.take_log().is_empty());
}

#[test]
fn an_earlier_accounts_key_moves_once_and_leaves_the_keychain() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    let (signed_out, other) = computer.earlier_account();
    computer
        .earlier_build()
        .set_account_signed_out(&signed_out, true)
        .expect("sign out");

    let home = computer.start();
    // Opened once, and each read and removed once: one prompt for each, at most.
    assert_eq!(computer.keychain.take_calls(), 5);
    assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    computer.assert_settled(&alice, &keys);
    computer.assert_settled(&signed_out, &other);
    assert_eq!(
        computer.take_log(),
        ["2 secret(s) moved from the keychain into files"]
    );
}

#[cfg(unix)]
#[test]
fn only_the_user_can_read_the_files() {
    use std::os::unix::fs::PermissionsExt;
    let computer = Computer::new();
    let (alice, _) = computer.earlier_account();
    computer.keychain.script().keeps_everything = true;
    computer.start();
    let mode = |path: &Path| fs::metadata(path).expect("stat").permissions().mode() & 0o777;
    let file = computer.file(&alice);
    assert_eq!(mode(&file), 0o600);
    for folder in file.ancestors().skip(1).take(3) {
        assert_eq!(mode(folder), 0o700, "{}", folder.display());
    }
    assert_eq!(mode(&computer.directory().join(JOURNAL)), 0o600);

    // Without a move there is no journal, and MDK's writer makes the folders.
    let computer = Computer::new();
    let home = computer.start();
    let bob = home.create_nostr_account().expect("create").label;
    assert!(!computer.directory().join(JOURNAL).exists());
    let file = computer.file(&bob);
    assert_eq!(mode(&file), 0o600);
    for folder in file.ancestors().skip(1).take(3) {
        assert_eq!(mode(folder), 0o700, "{}", folder.display());
    }
}

#[test]
fn an_external_signers_secrets_move_too_and_go_with_the_account() {
    let computer = Computer::new();
    let (user, database, client) = computer.earlier_external_account();
    computer.start();
    assert_eq!(
        computer.keychain.take_calls(),
        5,
        "opened, and two of each read and removed"
    );
    let home = computer.start();
    let mode = ExternalSecretMode::Existing;
    let moved = home.external_database_secret(&user, mode).expect("load");
    assert_eq!(*moved, database);
    let (session, _) = home
        .load_nip46_session(&user)
        .expect("load")
        .expect("a session");
    assert_eq!(session, client);

    home.remove_account(&user).expect("remove");
    let left = fs::read_dir(computer.directory().join("accounts")).expect("list");
    assert_eq!(left.count(), 0, "a secret is left");
    assert_eq!(computer.keychain.take_calls(), 0);
}

#[test]
fn a_session_whose_removal_the_keychain_refused_in_an_earlier_build_goes_with_the_account() {
    for declined in [false, true] {
        let computer = Computer::new();
        let (user, _, _) = computer.earlier_external_account();
        computer.keychain.script().keeps_everything = true;
        assert!(computer.earlier_build().remove_account(&user).is_err());
        let session = synthetic_id(SESSION_PREFIX, &user);
        assert!(computer.keychain.holds(&session));
        computer.keychain.script().keeps_everything = false;

        computer.keychain.script().declines = declined;
        let home = computer.start();
        assert_eq!(computer.keychain.holds(&session), declined);
        computer.keychain.script().declines = false;
        computer.keychain.take_calls();
        home.remove_account(&user).expect("remove");
        if !declined {
            assert_eq!(computer.keychain.take_calls(), 0);
        }
        computer.assert_removed(&user);
    }
}

#[test]
fn a_session_whose_record_is_damaged_or_lost_moves_and_is_removed() {
    for (lost, declined) in [(false, false), (false, true), (true, false), (true, true)] {
        let computer = Computer::new();
        let (user, _, _) = computer.earlier_external_account();
        let directory = computer.earlier_build().account_dir(&user);
        let record = directory.join(SESSION_FILES[0]);
        if lost {
            fs::remove_file(record).expect("lose");
        } else {
            fs::write(record, "{").expect("damage");
        }
        let session = synthetic_id(SESSION_PREFIX, &user);
        computer.keychain.script().declines = declined;
        let home = computer.start();
        computer.keychain.script().declines = false;
        // With the database key in its file, only the journal names the session of a lost record.
        let mode = ExternalSecretMode::Existing;
        home.external_database_secret(&user, mode).expect("load");

        let home = computer.start();
        assert!(!computer.keychain.holds(&session));
        assert!(computer.file(&session).exists());
        computer.keychain.take_calls();
        home.remove_nip46_session(&user, Nip46Removal::IncludingOrphaned)
            .expect("remove the session");
        home.remove_account(&user).expect("remove");
        assert_eq!(computer.keychain.take_calls(), 0);
        computer.assert_removed(&user);
    }
}

#[test]
fn an_external_signers_account_of_this_build_is_never_looked_up() {
    let computer = Computer::new();
    let home = computer.start();
    let user = Keys::generate().public_key().to_hex();
    let client = Keys::generate();
    home.add_external_signer_account(&user).expect("add");
    home.external_database_secret(&user, ExternalSecretMode::Create)
        .expect("create");
    computer.start();
    home.store_nip46_session(&user, &client, &session(&user, &client))
        .expect("store");
    computer.start();
    home.remove_nip46_session(&user, Nip46Removal::IncludingOrphaned)
        .expect("remove the session");
    computer.start();
    home.remove_account(&user).expect("remove");
    computer.start();
    assert_eq!(computer.keychain.take_calls(), 0);
}

#[test]
fn a_setup_that_was_interrupted_before_its_record_moves_too() {
    let computer = Computer::new();
    let home = computer.earlier_build();
    let account = home.create_nostr_account_for_setup().expect("create");
    let keys = home.load_signing_keys(&account.label).expect("keys");
    fs::remove_file(home.account_dir(&account.label).join("account.json")).expect("no record");

    let home = computer.start();
    computer.keychain.take_calls();
    let resumed = home
        .resumable_generated_account_setup()
        .expect("resume")
        .expect("the setup");
    assert_eq!(resumed.label, account.label);
    computer.assert_settled(&account.label, &keys);
}

#[test]
fn a_declined_prompt_leaves_the_key_and_a_later_start_moves_it() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    computer.keychain.script().declines = true;
    let home = computer.start();
    assert!(matches!(
        home.load_signing_keys(&alice),
        Err(AccountHomeError::SecretStore(_))
    ));
    assert!(computer.keychain.holds(&alice));
    assert!(!computer.file(&alice).exists());
    assert_eq!(
        computer.take_log(),
        ["a secret stays in the keychain and is moved later: the keychain did not give it"]
    );

    // Other accounts have nothing to do with it.
    computer.keychain.take_calls();
    let bob = home.create_nostr_account().expect("create").label;
    home.load_signing_keys(&bob).expect("load");
    home.remove_account(&bob).expect("remove");
    assert_eq!(computer.keychain.take_calls(), 0);

    computer.keychain.script().declines = false;
    computer.start();
    computer.assert_settled(&alice, &keys);
}

#[test]
fn a_prompt_allowed_after_it_was_declined_gives_the_key() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    computer.keychain.script().declines = true;
    let home = computer.start();
    computer.keychain.script().declines = false;
    assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    computer.assert_settled(&alice, &keys);
}

#[test]
fn an_account_whose_file_cannot_be_written_works_from_the_keychain() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    fs::write(computer.directory(), "in the way").expect("write");
    let home = computer.start();
    for _ in 0..2 {
        assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    }
    assert!(computer.keychain.holds(&alice));
    let log = computer.take_log();
    assert_eq!(log.len(), 1, "{log:?}");
    assert!(log[0].contains("stays in the keychain"), "{log:?}");

    fs::remove_file(computer.directory()).expect("remove");
    computer.start();
    computer.assert_settled(&alice, &keys);
}

#[test]
fn a_file_that_reads_back_differently_is_not_kept() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    let directory = computer.directory();
    let files = Box::new(ChangedFiles(LocalFileSecretStore::new(&directory)));
    let home = computer.settled(DevelopmentSecretStore::with_files(
        directory,
        "the service".to_owned(),
        computer.secrets(WriteTo::Files),
        files,
    ));
    assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    assert!(computer.keychain.holds(&alice));
    assert!(!computer.file(&alice).exists());
    assert_eq!(
        computer.take_log(),
        ["a secret stays in the keychain and is moved later: its file did not read back the same"]
    );
    computer.start();
    computer.assert_settled(&alice, &keys);
}

/// Every point at which the process can end during a move.
#[test]
fn a_move_that_was_interrupted_is_finished_at_the_next_start() {
    for file in ["none", "the same", "another", "damaged"] {
        let computer = Computer::new();
        let (alice, keys) = computer.earlier_account();
        computer.write_steps(&[(&alice, Step::Moving)]);
        let files = LocalFileSecretStore::new(computer.directory());
        match file {
            "none" => {}
            "another" => files
                .write_secret(&entry(&alice), &Keys::generate())
                .expect("write"),
            _ => files.write_secret(&entry(&alice), &keys).expect("write"),
        }
        if file == "damaged" {
            fs::write(computer.file(&alice), "").expect("damage");
        }
        let home = computer.start();
        assert_eq!(home.load_signing_keys(&alice).expect(file), keys, "{file}");
        computer.assert_settled(&alice, &keys);
    }

    // After the file was read back, and after the keychain was cleared.
    for (step, cleared) in [
        (Step::Leftover, false),
        (Step::Leftover, true),
        (Step::Moving, true),
    ] {
        let computer = Computer::new();
        let (alice, keys) = computer.earlier_account();
        computer.start();
        if !cleared {
            let keychain = &computer.keychain.secrets;
            keychain.write_secret(&entry(&alice), &keys).expect("write");
        }
        computer.write_steps(&[(&alice, step)]);
        computer.start();
        computer.assert_settled(&alice, &keys);
    }
}

#[test]
fn an_interrupted_move_whose_prompt_is_declined_works_from_the_file() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    LocalFileSecretStore::new(computer.directory())
        .write_secret(&entry(&alice), &keys)
        .expect("write");
    computer.write_steps(&[(&alice, Step::Moving)]);
    computer.keychain.script().declines = true;
    let home = computer.start();
    assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    assert!(computer.keychain.holds(&alice));
    computer.keychain.script().declines = false;
    computer.start();
    computer.assert_settled(&alice, &keys);
}

#[test]
fn a_lost_journal_loses_no_key() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    computer.keychain.script().keeps_everything = true;
    computer.start();
    for damage in ["", "{", "null"] {
        fs::write(computer.directory().join(JOURNAL), damage).expect("damage");
        let home = computer.start();
        assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    }
}

#[test]
fn a_copy_the_keychain_would_not_remove_is_removed_at_a_later_start() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    computer.keychain.script().keeps_everything = true;
    let home = computer.start();
    assert_eq!(home.load_signing_keys(&alice).expect("load"), keys);
    assert!(computer.keychain.holds(&alice));
    assert_eq!(
        computer.take_log(),
        [
            "a secret is in its file, and its copy in the keychain could not be removed",
            "1 secret(s) moved from the keychain into files",
        ]
    );
    computer.keychain.script().keeps_everything = false;
    computer.start();
    computer.assert_settled(&alice, &keys);
}

#[test]
fn removing_an_account_that_could_not_be_moved_removes_it_from_the_keychain() {
    let computer = Computer::new();
    let (alice, _) = computer.earlier_account();
    fs::write(computer.directory(), "in the way").expect("write");
    let home = computer.start();
    fs::remove_file(computer.directory()).expect("remove");
    home.remove_account(&alice).expect("remove");
    assert!(!computer.keychain.holds(&alice));
    computer.keychain.take_calls();
    computer.start();
    assert_eq!(computer.keychain.take_calls(), 0);
}

#[test]
fn a_removal_the_keychain_refused_is_finished_at_the_next_start() {
    let computer = Computer::new();
    let (alice, _) = computer.earlier_account();
    computer.keychain.script().keeps_everything = true;
    let home = computer.start();
    assert!(home.remove_account(&alice).is_err(), "as with the keychain");
    assert!(!computer.file(&alice).exists());
    computer.keychain.script().keeps_everything = false;
    computer.start();
    assert!(!computer.keychain.holds(&alice));
    computer.keychain.take_calls();
    computer.start();
    assert_eq!(computer.keychain.take_calls(), 0);
}

#[test]
fn removing_a_file_takes_what_an_interrupted_write_left_beside_it() {
    let computer = Computer::new();
    let home = computer.start();
    let alice = home.create_nostr_account().expect("create").label;
    let folder = computer.file(&alice).with_file_name("");
    fs::write(folder.join(".secret.json.tmp.1.0"), "secret").expect("write");
    home.remove_account(&alice).expect("remove");
    assert!(!folder.exists());
}

#[test]
fn a_key_that_is_nowhere_is_looked_for_once() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    let keychain = &computer.keychain.secrets;
    keychain.remove_secret(&entry(&alice)).expect("remove");
    computer.start();
    assert_eq!(computer.keychain.take_calls(), 2, "opened, and one look");
    let home = computer.start();
    assert!(matches!(
        home.load_signing_keys(&alice),
        Err(AccountHomeError::SecretNotFound(_))
    ));
    assert_eq!(computer.keychain.take_calls(), 0);

    // Signing in with the key repairs it.
    let nsec = keys.secret_key().to_secret_hex();
    home.import_account_idempotent(&alice, &nsec)
        .expect("import");
    computer.assert_settled(&alice, &keys);
}

#[test]
fn an_account_another_build_makes_later_moves_then() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    computer.start();
    let (bob, other) = computer.earlier_account();
    computer.start();
    computer.assert_settled(&alice, &keys);
    computer.assert_settled(&bob, &other);
}

#[test]
fn asked_for_the_keychain_new_keys_go_there_and_files_still_work() {
    let computer = Computer::new();
    let home = computer.start();
    let alice = home.create_nostr_account().expect("create").label;
    let alices = home.load_signing_keys(&alice).expect("load");

    let home = computer.start_with_the_keychain();
    assert_eq!(home.load_signing_keys(&alice).expect("load"), alices);
    let bob = home.create_nostr_account().expect("create").label;
    let bobs = home.load_signing_keys(&bob).expect("load");
    assert!(computer.keychain.holds(&bob));
    assert!(!computer.file(&bob).exists());
    let carol = home.create_nostr_account().expect("create").label;
    home.remove_account(&carol).expect("remove");
    assert!(!computer.keychain.holds(&carol));

    computer.start();
    computer.assert_settled(&bob, &bobs);
    let home = computer.start_with_the_keychain();
    home.remove_account(&alice).expect("remove");
    assert!(!computer.file(&alice).exists());
}

#[test]
fn the_log_names_no_secret_and_no_account() {
    let computer = Computer::new();
    let (alice, keys) = computer.earlier_account();
    computer.keychain.script().declines = true;
    let home = computer.start();
    computer.keychain.script().declines = false;
    computer.keychain.script().keeps_everything = true;
    home.load_signing_keys(&alice).expect("load");
    let log = computer.take_log().join("\n");
    assert!(!log.is_empty());
    assert!(!log.contains(&alice));
    assert!(!log.contains(&keys.secret_key().to_secret_hex()));
}

/// The whole app back end: start, account creation, sign-out and removal.
#[tokio::test(flavor = "multi_thread")]
async fn a_start_and_the_life_of_an_account_make_no_keychain_call() {
    use crate::{
        accounts::{Accounts, tests::TURN},
        runtime::{
            AppRuntime, MarmotHost, OpenRuntime, RuntimeConfig, RuntimeLease, RuntimeOwner,
            SecretStorage, testing,
        },
        scope::SessionState,
        subscriptions::SubscriptionRegistry,
    };

    let _turn = TURN.lock().await;
    let app_data = tempfile::tempdir().expect("temporary directory");
    let computer = Computer::new();
    let earlier = AccountHome::open_with_secret_store(
        app_data.path().join("Marmot"),
        Arc::new(computer.keychain.clone()),
    );
    let moved = earlier.create_account("alice").expect("create");
    computer.keychain.take_calls();

    let start = async || -> AppRuntime {
        let mut config: RuntimeConfig = testing::config(
            vec!["ws://127.0.0.1:9".to_owned()],
            MemorySecretStore::default(),
        );
        config.deployment.keychain_service = "the service".to_owned();
        config.secrets = SecretStorage::Development(computer.secrets(WriteTo::Files));
        let owner = RuntimeOwner::new(MarmotHost::new(Some(app_data.path().to_owned()), config));
        owner.start().await.expect("start");
        owner
    };
    let runtime = start().await;
    assert!(computer.keychain.take_calls() > 0);
    assert!(!computer.keychain.holds(&moved.account_id_hex));
    runtime.shut_down().await;

    let runtime = start().await;
    let session = SessionState::new(SubscriptionRegistry::new(runtime.subscribe()));
    let accounts = Accounts::new(Arc::new(|_| {}));
    let created = accounts
        .create(&runtime, &session, None)
        .await
        .expect("create")
        .account
        .account_id_hex;
    let file = |id: &str| {
        let secrets = app_data.path().join("Marmot").join(DIRECTORY);
        secrets.join("accounts").join(id).join("secret.json")
    };
    assert!(file(&created).exists());
    accounts
        .sign_out(&runtime, &session, &created)
        .await
        .expect("sign out");
    assert!(file(&created).exists(), "a sign-out keeps the key");
    runtime.shut_down().await;

    let runtime = start().await;
    for id in [&created, &moved.account_id_hex] {
        let gone = accounts
            .remove(&runtime, &session, id)
            .await
            .expect("remove");
        assert!(gone.removed);
        assert!(!file(id).exists());
    }
    let lease: RuntimeLease<OpenRuntime> = runtime.lease().expect("lease");
    assert!(
        lease
            .app
            .account_unread_summary()
            .expect("read the accounts")
            .is_empty()
    );
    drop(lease);
    runtime.shut_down().await;
    assert_eq!(computer.keychain.take_calls(), 0);
}
