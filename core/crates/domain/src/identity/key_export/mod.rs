// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift (the protected copy is
// made, then written where the save panel says), whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// KeyExportWrite.kt and whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift
//! The account key leaves the app: the protected copy as a file, and a key on the clipboard for two minutes. See
//! docs/key-export.md.

pub mod clipboard;
pub mod file;

use std::path::PathBuf;

use zeroize::Zeroizing;

use self::file::KeyFileOutcome;
use crate::{
    Core, accounts, executor,
    media::share::{SharedFile, outbound},
    ports::{desktop::DesktopShell, picker::PickerError},
    runtime::AppRuntime,
    session::desktop::download::file_display_name,
    subscriptions::OpenError,
};

/// Where copies for the share sheet are written: the app's caches.
fn share_root(core: &Core) -> PathBuf {
    core.cache_folder()
        .map_or_else(std::env::temp_dir, ToOwned::to_owned)
}

/// Deletes what a share sheet may have kept when the app ended. Whoever runs the core calls it at its start.
pub fn forget_shared_copies(core: &Core) {
    let root = share_root(core);
    executor::spawn_blocking(move || file::forget_all(&root));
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
    core: &Core,
    account_ref: String,
    passphrase: Zeroizing<String>,
    offered_name: &str,
    title: String,
) -> Result<KeyFileOutcome, OpenError> {
    let name = file::file_name(offered_name);
    let key = protected_copy(core.runtime(), account_ref, passphrase).await?;
    Ok(match core.desktop_shell() {
        Some(shell) => save_where_chosen(shell, name, key).await,
        None => share_file(core, &name, title, key).await,
    })
}

/// A computer: the save panel says where, opened in the user's documents.
async fn save_where_chosen(
    shell: &dyn DesktopShell,
    name: String,
    key: Zeroizing<String>,
) -> KeyFileOutcome {
    let Some(path) = shell.choose_file(name, shell.documents()).await else {
        return KeyFileOutcome::Cancelled;
    };
    let written = executor::spawn_blocking(move || file::write_chosen(&path, &key))
        .await
        .ok()
        .and_then(Result::ok);
    match written {
        Some(saved) => KeyFileOutcome::Saved {
            file_name: file_display_name(&saved),
        },
        None => KeyFileOutcome::Failed,
    }
}

/// A phone: hands the copy to the share sheet as a file, and deletes it once the sheet answered.
async fn share_file(
    core: &Core,
    name: &str,
    title: String,
    key: Zeroizing<String>,
) -> KeyFileOutcome {
    let root = share_root(core);
    let name = name.to_owned();
    let written = executor::spawn_blocking(move || file::write_for_sharing(&root, &name, &key))
        .await
        .ok()
        .and_then(Result::ok);
    let Some(written) = written else {
        return KeyFileOutcome::Failed;
    };
    let shared = SharedFile {
        path: written.to_string_lossy().into_owned(),
        media_type: "text/plain".to_owned(),
        file_name: file_display_name(&written),
    };
    let outcome = match outbound(None, vec![shared], title) {
        Some(request) => match core.picker().share(request).await {
            Ok(completed) => KeyFileOutcome::Shared { completed },
            Err(PickerError::NoTarget) => KeyFileOutcome::NoTarget,
            Err(_) => KeyFileOutcome::Failed,
        },
        None => KeyFileOutcome::Failed,
    };
    file::forget(&written);
    outcome
}
