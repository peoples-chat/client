// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift (the protected copy is
// made, then written where the save panel says), whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// KeyExportWrite.kt and whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift
//! The account key leaves the app: the protected copy as a file, and a key on the clipboard for two minutes. See
//! docs/key-export.md.

pub mod clipboard;
pub mod file;

use std::path::PathBuf;

use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

use crate::{accounts, runtime::AppRuntime, subscriptions::OpenError};
use clipboard::CopySecretOutcome;
use file::KeyFileOutcome;

/// Where copies for the share sheet are written: the app's caches.
fn share_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
}

/// Deletes what a share sheet may have kept when the app ended, and keeps the computer's clipboard.
pub(crate) fn launch(app: &AppHandle) {
    let root = share_root(app);
    tauri::async_runtime::spawn_blocking(move || file::forget_all(&root));
    #[cfg(desktop)]
    app.manage(clipboard::desktop());
}

/// The app ends: a key it copied, and that is still there, goes with it.
pub(crate) fn exit(app: &AppHandle) {
    #[cfg(desktop)]
    if let Some(clipboard) = app.try_state::<clipboard::DesktopSecretClipboard>() {
        clipboard.clear_now();
    }
    let _ = app;
}

/// The protected copy (NIP-49, `ncryptsec1…`), made by MDK. Refused before anything is asked or written: an unknown account,
/// an empty password.
pub(crate) async fn protected_copy(
    runtime: &AppRuntime,
    account_ref: String,
    passphrase: Zeroizing<String>,
) -> Result<Zeroizing<String>, OpenError> {
    let lease = runtime.lease_for_user().await?;
    let key = accounts::export_encrypted_secret_key(&lease, account_ref, passphrase).await?;
    Ok(key.0)
}

/// Makes the protected copy (NIP-49) of the account's key with `passphrase` and puts it in a file: where the computer's save
/// panel says, or through the phone's share sheet. `offered_name` is what the file is offered as;
/// `title`, the title of Android's chooser.
pub(crate) async fn save_protected_copy(
    app: &AppHandle,
    runtime: &AppRuntime,
    account_ref: String,
    passphrase: Zeroizing<String>,
    offered_name: &str,
    title: String,
) -> Result<KeyFileOutcome, OpenError> {
    let name = file::file_name(offered_name);
    let key = protected_copy(runtime, account_ref, passphrase).await?;
    #[cfg(desktop)]
    {
        let _ = title;
        let open_in = app.path().document_dir().ok();
        let Some(path) = crate::desktop::choose_file(app, name, open_in).await else {
            return Ok(KeyFileOutcome::Cancelled);
        };
        let written = tauri::async_runtime::spawn_blocking(move || file::write_chosen(&path, &key))
            .await
            .ok()
            .and_then(Result::ok);
        Ok(match written {
            Some(saved) => KeyFileOutcome::Saved {
                file_name: saved
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
            },
            None => KeyFileOutcome::Failed,
        })
    }
    #[cfg(mobile)]
    {
        Ok(share_file(app, &name, title, key).await)
    }
}

/// Hands the copy to the share sheet as a file, and deletes it once the sheet answered.
#[cfg(mobile)]
async fn share_file(
    app: &AppHandle,
    name: &str,
    title: String,
    key: Zeroizing<String>,
) -> KeyFileOutcome {
    use tauri_plugin_share::{Error, ShareExt};

    use crate::plugins::share::{SharedFile, outbound};

    let root = share_root(app);
    let name = name.to_owned();
    let written =
        tauri::async_runtime::spawn_blocking(move || file::write_for_sharing(&root, &name, &key))
            .await
            .ok()
            .and_then(Result::ok);
    let Some(written) = written else {
        return KeyFileOutcome::Failed;
    };
    let shared = SharedFile {
        path: written.to_string_lossy().into_owned(),
        media_type: "text/plain".to_owned(),
        file_name: written
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
    };
    let outcome = match outbound(None, vec![shared], title) {
        Some(request) => match app.share().share(request).await {
            Ok(completed) => KeyFileOutcome::Shared { completed },
            Err(Error::NoTarget) => KeyFileOutcome::NoTarget,
            Err(_) => KeyFileOutcome::Failed,
        },
        None => KeyFileOutcome::Failed,
    };
    file::forget(&written);
    outcome
}

/// Puts a key on the clipboard for two minutes, on this device only.
pub(crate) async fn copy_secret(app: &AppHandle, text: Zeroizing<String>) -> CopySecretOutcome {
    if text.trim().is_empty() {
        return CopySecretOutcome::Failed;
    }
    #[cfg(desktop)]
    {
        let Some(board) = app.try_state::<clipboard::DesktopSecretClipboard>() else {
            return CopySecretOutcome::Failed;
        };
        clipboard::copy_for_a_while(&board, text, clipboard::SECRET_LIFETIME).await
    }
    #[cfg(mobile)]
    {
        use tauri_plugin_phone::PhoneExt;
        match app
            .phone()
            .copy_secret(text.to_string(), clipboard::SECRET_LIFETIME.as_secs())
            .await
        {
            Ok(()) => CopySecretOutcome::copied(),
            Err(_) => CopySecretOutcome::Failed,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use marmot_account::AccountHome;
    use nostr::prelude::{EncryptedSecretKey, FromBech32, Keys};
    use serde_json::json;

    use super::*;
    use crate::runtime::{
        MarmotHost, RuntimeOwner,
        testing::{self, MemorySecretStore},
    };

    #[test]
    fn the_saved_file_opens_with_the_password_and_is_the_account() {
        let _turn = crate::accounts::testing::TURN.blocking_lock();
        let app_data = tempfile::tempdir().expect("temporary directory");
        let secrets = MemorySecretStore::default();
        let owner: AppRuntime = RuntimeOwner::new(MarmotHost::new(
            Some(app_data.path().to_owned()),
            testing::config(Vec::new(), secrets.clone()),
        ));
        tauri::async_runtime::block_on(owner.start()).expect("start");
        let home =
            AccountHome::open_with_secret_store(app_data.path().join("Marmot"), Arc::new(secrets));
        let alice = home.create_account("alice").expect("create").account_id_hex;

        let copy = |account: &str, password: &str| {
            tauri::async_runtime::block_on(protected_copy(
                &owner,
                account.to_owned(),
                Zeroizing::new(password.to_owned()),
            ))
        };
        let refused = |result: Result<Zeroizing<String>, OpenError>| {
            serde_json::to_value(result.expect_err("refused")).expect("JSON")
        };
        assert_eq!(
            refused(copy("alice", "")),
            json!({ "code": "EmptyPassphrase" })
        );
        assert_eq!(
            refused(copy("nobody", "twelve chars!")),
            json!({ "code": "UnknownAccount", "accountRef": "nobody" })
        );

        let key = copy("alice", "correct horse battery").expect("copy");
        let folder = tempfile::tempdir().expect("folder");
        let saved = file::write_chosen(&folder.path().join("key.txt"), &key).expect("saved");
        let text = std::fs::read_to_string(saved).expect("read");
        assert!(text.starts_with("ncryptsec1") && text.ends_with('\n'));
        let encrypted = EncryptedSecretKey::from_bech32(text.trim()).expect("NIP-49");
        assert!(encrypted.decrypt("wrong password").is_err());
        let secret = encrypted.decrypt("correct horse battery").expect("opens");
        assert_eq!(Keys::new(secret).public_key().to_hex(), alice);
    }
}
