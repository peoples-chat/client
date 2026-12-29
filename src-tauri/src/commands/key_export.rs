// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift (the protected copy to a
// file) and whitenoise-ios/whitenoise-ios/Onboarding/SensitiveClipboard.swift (a copied key expires)
//! The account key as a file, which asks the save panel or the share sheet. The key on the clipboard is the core's:
//! core/crates/domain/src/api/key_export.rs. See docs/key-export.md.

pub use pc_domain::api::key_export::*;
use tauri::{AppHandle, State};
use zeroize::Zeroizing;

use crate::{
    key_export::{self, file::KeyFileOutcome},
    runtime::AppRuntime,
    subscriptions::OpenError,
};

/// Makes the protected copy (NIP-49, `ncryptsec1…`) of the account's key with `passphrase`, and saves it as a file: where
/// the computer's save panel says, or through the phone's share sheet. `fileName` is the name it is offered under (`.txt` is
/// added); `title` is the title of Android's chooser. Neither the key nor a path reaches the page.
#[tauri::command]
#[specta::specta]
pub async fn save_account_key(
    account_ref: String,
    passphrase: String,
    file_name: String,
    title: String,
    app: AppHandle,
    runtime: State<'_, AppRuntime>,
) -> Result<KeyFileOutcome, OpenError> {
    let passphrase = Zeroizing::new(passphrase);
    key_export::save_protected_copy(&app, &runtime, account_ref, passphrase, &file_name, title)
        .await
}

pc_domain::key_export_api!(table_commands $ [save_account_key, table copy_secret_text]);
