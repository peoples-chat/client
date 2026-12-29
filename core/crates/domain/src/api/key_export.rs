// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (a copied key expires)
//! The account key on the clipboard. The key as a file is the app's until the picker is a port: `save_account_key` in
//! src-tauri/src/commands/key_export.rs. See docs/key-export.md.

use zeroize::Zeroizing;

use crate::Core;
pub use crate::identity::key_export::clipboard::CopySecretOutcome;

crate::api! { $ key_export as key_export_api;
    /// Puts a key on the clipboard for two minutes, on this device only: kept out of clipboard history and the cloud clipboard,
    /// and taken away after `seconds` unless the user copied something else meanwhile.
    async fn copy_secret_text(core, text: String) -> CopySecretOutcome;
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
}
