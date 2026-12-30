// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift (the protected copy to a
// file) and whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (a copied key expires)
//! The account key as a file, which asks the save panel or the share sheet, and the key on the clipboard. See
//! docs/key-export.md.

use zeroize::Zeroizing;

use crate::Core;
pub use crate::{
    identity::key_export::{clipboard::CopySecretOutcome, file::KeyFileOutcome},
    subscriptions::OpenError,
};

crate::api! { $ key_export as key_export_api;
    /// Makes the protected copy (NIP-49, `ncryptsec1…`) of the account's key with `passphrase`, and saves it as a file: where
    /// the computer's save panel says, or through the phone's share sheet. `fileName` is the name it is offered under (`.txt` is
    /// added); `title` is the title of Android's chooser. Neither the key nor a path reaches the page.
    async fn save_account_key(core, account_ref: String, passphrase: String, file_name: String, title: String) -> Result<KeyFileOutcome, OpenError>;
    /// Puts a key on the clipboard for two minutes, on this device only: kept out of clipboard history and the cloud clipboard,
    /// and taken away after `seconds` unless the user copied something else meanwhile.
    async fn copy_secret_text(core, text: String) -> CopySecretOutcome;
}

pub async fn save_account_key(
    core: &Core,
    account_ref: String,
    passphrase: String,
    file_name: String,
    title: String,
) -> Result<KeyFileOutcome, OpenError> {
    let passphrase = Zeroizing::new(passphrase);
    crate::identity::key_export::save_protected_copy(
        core,
        account_ref,
        passphrase,
        &file_name,
        title,
    )
    .await
}

pub async fn copy_secret_text(core: &Core, text: String) -> CopySecretOutcome {
    let text = Zeroizing::new(text);
    if text.trim().is_empty() {
        return CopySecretOutcome::Failed;
    }
    match core.secret_clipboard() {
        Some(clipboard) => clipboard.copy(text).await,
        None => CopySecretOutcome::Failed,
    }
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, Mutex},
        time::Duration,
    };

    use async_trait::async_trait;

    use super::*;
    use crate::{
        api::app::AppInfo,
        identity::key_export::clipboard::SecretCopies,
        ports::{Board, CoreEvent, ExpiringClipboard},
        runtime::{
            MarmotHost, RuntimeOwner,
            testing::{self, MemorySecretStore},
        },
    };

    /// A core that asks nothing of its runtime, with this clipboard.
    fn core(clipboard: Option<SecretCopies>) -> Core {
        let config = testing::config(Vec::new(), MemorySecretStore::default());
        let about = AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        };
        Core::builder(
            RuntimeOwner::new(MarmotHost::new(None, config)),
            about,
            Arc::new(|_: CoreEvent| {}),
        )
        .secret_clipboard(clipboard)
        .build()
    }

    /// A computer's clipboard in memory.
    #[derive(Clone, Default)]
    struct Memory(Arc<Mutex<Option<String>>>);

    impl Memory {
        fn holds(&self) -> Option<String> {
            self.0.lock().expect("clipboard").clone()
        }
    }

    impl Board for Memory {
        fn put(&mut self, text: &str) -> bool {
            *self.0.lock().expect("clipboard") = Some(text.to_owned());
            true
        }
        fn text(&mut self) -> Option<String> {
            self.holds()
        }
        fn clear(&mut self) {
            *self.0.lock().expect("clipboard") = None;
        }
    }

    fn on(board: &Memory) -> Option<SecretCopies> {
        let board = board.clone();
        Some(SecretCopies::board(move || {
            Some(Box::new(board.clone()) as Box<dyn Board>)
        }))
    }

    #[tokio::test]
    async fn a_key_goes_on_the_core_s_clipboard_for_two_minutes_and_leaves_with_the_app() {
        let board = Memory::default();
        let core = core(on(&board));
        assert_eq!(
            copy_secret_text(&core, "nsec1secret".to_owned()).await,
            CopySecretOutcome::Copied { seconds: 120 }
        );
        assert_eq!(board.holds().as_deref(), Some("nsec1secret"));
        // The app ends before the two minutes are over.
        assert!(core.secret_clipboard().expect("a clipboard").clear_now());
        assert_eq!(board.holds(), None);
    }

    #[tokio::test]
    async fn nothing_is_copied_of_an_empty_text_or_without_a_clipboard() {
        let board = Memory::default();
        let with = core(on(&board));
        for empty in ["", "  \n"] {
            assert_eq!(
                copy_secret_text(&with, empty.to_owned()).await,
                CopySecretOutcome::Failed
            );
        }
        assert_eq!(board.holds(), None);

        let without = core(None);
        assert_eq!(
            copy_secret_text(&without, "nsec1secret".to_owned()).await,
            CopySecretOutcome::Failed
        );
    }

    /// A phone's system: it is handed the secret and its lifetime.
    #[derive(Default)]
    struct Phone {
        refuses: bool,
        given: Mutex<Vec<(String, Duration)>>,
    }

    #[async_trait]
    impl ExpiringClipboard for Phone {
        async fn copy(&self, text: Zeroizing<String>, lifetime: Duration) -> bool {
            if self.refuses {
                return false;
            }
            self.given
                .lock()
                .expect("given")
                .push((text.to_string(), lifetime));
            true
        }
    }

    #[tokio::test]
    async fn a_phone_s_system_is_given_the_key_and_its_two_minutes() {
        let phone = Arc::new(Phone::default());
        let core_with = core(Some(SecretCopies::System(phone.clone())));
        assert_eq!(
            copy_secret_text(&core_with, "nsec1secret".to_owned()).await,
            CopySecretOutcome::Copied { seconds: 120 }
        );
        assert_eq!(
            *phone.given.lock().expect("given"),
            [("nsec1secret".to_owned(), Duration::from_secs(120))]
        );
        // The system keeps the time itself: there is nothing for the core to clear when the app ends.
        assert!(
            !core_with
                .secret_clipboard()
                .expect("a clipboard")
                .clear_now()
        );

        let refusing = Arc::new(Phone {
            refuses: true,
            ..Phone::default()
        });
        let core_refused = core(Some(SecretCopies::System(refusing)));
        assert_eq!(
            copy_secret_text(&core_refused, "nsec1secret".to_owned()).await,
            CopySecretOutcome::Failed
        );
    }

    /// An app with one account, as `the_saved_file…` needs it: a started runtime over a folder of its own.
    struct WithAccount {
        runtime: crate::runtime::AppRuntime,
        account_id_hex: String,
        _app_data: tempfile::TempDir,
    }

    async fn with_account() -> WithAccount {
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let runtime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), secrets.clone()),
        ));
        runtime.start().await.expect("start");
        let home = marmot_account::AccountHome::open_with_secret_store(
            app_data.path().join("Marmot"),
            Arc::new(secrets),
        );
        let account_id_hex = home.create_account("alice").expect("create").account_id_hex;
        WithAccount {
            runtime,
            account_id_hex,
            _app_data: app_data,
        }
    }

    fn about() -> AppInfo {
        AppInfo {
            version: "1.0.0".to_owned(),
            mdk_version: "1.0.0".to_owned(),
            mdk_commit: "0000000".to_owned(),
        }
    }

    async fn save(core: &Core, account: &str, password: &str) -> Result<KeyFileOutcome, OpenError> {
        save_account_key(
            core,
            account.to_owned(),
            password.to_owned(),
            "../my key".to_owned(),
            "Save the key".to_owned(),
        )
        .await
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn on_a_computer_the_saved_file_opens_with_the_password_and_is_the_account() {
        use nostr::prelude::{EncryptedSecretKey, FromBech32, Keys};
        use serde_json::json;

        use crate::ports::desktop::testing::Scripted;

        let _turn = crate::accounts::testing::TURN.lock().await;
        let app = with_account().await;
        let documents = tempfile::tempdir().expect("folder");
        let computer = |file: Option<&str>| {
            let shell = Arc::new(Scripted {
                documents: Some(documents.path().to_owned()),
                file: file.map(std::path::PathBuf::from),
                ..Scripted::default()
            });
            let core = Core::builder(app.runtime.clone(), about(), Arc::new(|_: CoreEvent| {}))
                .desktop_shell(shell.clone())
                .build();
            (core, shell)
        };

        // Refused before the panel opens: an empty password, one that is too short, an unknown account.
        let (core, shell) = computer(Some("chosen.txt"));
        let refused = |result: Result<KeyFileOutcome, OpenError>| {
            serde_json::to_value(result.expect_err("refused")).expect("JSON")
        };
        assert_eq!(
            refused(save(&core, "alice", "").await),
            json!({ "code": "EmptyPassphrase" })
        );
        assert_eq!(
            refused(save(&core, "alice", "eleven char").await),
            json!({ "code": "PassphraseTooShort", "minimum": 12 })
        );
        assert_eq!(
            refused(save(&core, "nobody", "twelve chars!").await),
            json!({ "code": "UnknownAccount", "accountRef": "nobody" })
        );
        assert!(shell.asked().is_empty());

        // The panel offers a safe name that ends in `.txt`, in the user's documents; the file is written where it says.
        let saved = save(&core, "alice", "correct horse battery").await;
        assert_eq!(
            saved.expect("saved"),
            KeyFileOutcome::Saved {
                file_name: "chosen.txt".to_owned()
            }
        );
        assert_eq!(
            shell.asked(),
            [format!(
                "save panel my key.txt in {}",
                documents.path().display()
            )]
        );
        let text = std::fs::read_to_string(documents.path().join("chosen.txt")).expect("read");
        assert!(text.starts_with("ncryptsec1") && text.ends_with('\n'));
        let encrypted = EncryptedSecretKey::from_bech32(text.trim()).expect("NIP-49");
        assert!(encrypted.decrypt("wrong password").is_err());
        let secret = encrypted.decrypt("correct horse battery").expect("opens");
        assert_eq!(Keys::new(secret).public_key().to_hex(), app.account_id_hex);

        // A closed panel writes nothing.
        let (core, _) = computer(None);
        assert_eq!(
            save(&core, "alice", "correct horse battery")
                .await
                .expect("answered"),
            KeyFileOutcome::Cancelled
        );
        assert_eq!(
            std::fs::read_dir(documents.path()).expect("list").count(),
            1
        );
        app.runtime.shut_down().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn on_a_phone_the_file_goes_to_the_share_sheet_and_is_deleted_when_the_sheet_answers() {
        use crate::ports::picker::{PickerError, testing::Scripted};

        let _turn = crate::accounts::testing::TURN.lock().await;
        let app = with_account().await;
        let caches = tempfile::tempdir().expect("folder");
        let phone = |shared: Result<bool, PickerError>| {
            let picker = Arc::new(Scripted {
                shared,
                ..Scripted::default()
            });
            let core = Core::builder(app.runtime.clone(), about(), Arc::new(|_: CoreEvent| {}))
                .picker(picker.clone())
                .cache_folder(Some(caches.path().to_owned()))
                .build();
            (core, picker)
        };
        let left = || {
            std::fs::read_dir(caches.path().join("key-export"))
                .map(Iterator::count)
                .unwrap_or(0)
        };

        let (core, picker) = phone(Ok(true));
        assert_eq!(
            save(&core, "alice", "correct horse battery")
                .await
                .expect("answered"),
            KeyFileOutcome::Shared { completed: true }
        );
        // One plain-text file under the offered name, in a folder of its own in the app's caches.
        let asked = picker.asked();
        assert_eq!(asked.len(), 1, "{asked:?}");
        let prefix = format!(
            "share text/plain {}",
            caches.path().join("key-export").display()
        );
        assert!(
            asked[0].starts_with(&prefix) && asked[0].ends_with("/my key.txt"),
            "{asked:?}"
        );
        assert_eq!(left(), 0, "the copy is gone once the sheet answered");

        for (answer, outcome) in [
            (Ok(false), KeyFileOutcome::Shared { completed: false }),
            (Err(PickerError::NoTarget), KeyFileOutcome::NoTarget),
            (Err(PickerError::Native), KeyFileOutcome::Failed),
        ] {
            let (core, _) = phone(answer);
            assert_eq!(
                save(&core, "alice", "correct horse battery")
                    .await
                    .expect("answered"),
                outcome
            );
            assert_eq!(left(), 0);
        }
        app.runtime.shut_down().await;
    }
}
