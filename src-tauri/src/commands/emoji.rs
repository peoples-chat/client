// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/emoji_set.rs
//! Emoji sets and installed custom emoji. Every command names the scope it is for, as those in messages.rs do. See
//! docs/stickers.md.

use tauri::State;

use super::messages::for_user;
use crate::{
    emoji::{
        EmojiSet, EmojiSetAsset, EmojiSetInstallProgress, EmojiSetInstallResult,
        EmojiSetSyncResult, InstalledCustomEmoji, InstalledCustomEmojiAsset, UserEmojiList,
    },
    ipc::U64Text,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// The sets this device knows, or only the installed ones in the order they were installed; 50 when no limit is said.
/// `search` looks in titles, descriptions, authors and shortcodes.
#[tauri::command]
#[specta::specta]
pub async fn emoji_sets(
    scope_id: U64Text,
    installed_only: bool,
    search: Option<String>,
    limit: Option<u32>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<EmojiSet>, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let sets = lease.app.emoji_sets(
        &scope.account().account_ref,
        installed_only,
        search.as_deref(),
        limit.map(|value| value as usize),
    );
    Ok(sets.await?.into_iter().map(Into::into).collect())
}

/// A set this device knows, by its coordinate or `naddr`.
#[tauri::command]
#[specta::specta]
pub async fn emoji_set(
    scope_id: U64Text,
    coordinate: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<EmojiSet>, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let set = lease.app.emoji_set(account, &coordinate).await?;
    Ok(set.map(Into::into))
}

/// Reads the 60 latest sets from relays, or those of the author `search` names. Text only, no picture.
#[tauri::command]
#[specta::specta]
pub async fn sync_emoji_sets(
    scope_id: U64Text,
    search: Option<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<EmojiSetSyncResult, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let synced = lease.app.sync_emoji_sets(account, search.as_deref());
    Ok(synced.await?.into())
}

/// Reads a set from relays, by its coordinate or `naddr`. Text only, no picture.
#[tauri::command]
#[specta::specta]
pub async fn fetch_emoji_set(
    scope_id: U64Text,
    input: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<EmojiSet, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.fetch_emoji_set(account, &input).await?.into())
}

/// Reads the account's own emoji list and the sets it names from relays. Text only, no picture.
#[tauri::command]
#[specta::specta]
pub async fn user_emoji_list(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<UserEmojiList, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.user_emoji_list(account).await?.into())
}

/// Downloads and stores every emoji of the version the user was shown. Their hosts see the user's address, so only after the
/// user asked to install. `EmojiSetChanged` when another version is known now. `installId` is a name of this install's own,
/// for its progress and to cancel it: it is `EmojiSetInstallCancelled` then, and what was installed before stays.
#[tauri::command]
#[specta::specta]
pub async fn install_emoji_set(
    scope_id: U64Text,
    install_id: String,
    coordinate: String,
    expected_event_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<EmojiSetInstallResult, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let install = scope.emoji_installs().start(install_id)?;
    let control = install.control.clone();
    let cancellation = scope.add_cancellation(move || control.cancel());
    // An install can take long, and MDK ends it by itself when the runtime closes: it does not keep suspension waiting.
    let app = lease.app.clone();
    drop(lease);
    let installed = app
        .install_emoji_set(
            &scope.account().account_ref,
            &coordinate,
            &expected_event_id_hex,
            &install.control,
        )
        .await;
    scope.release_cancellation(cancellation);
    Ok(installed?.into())
}

/// How far an install is. None when it is not under way.
#[tauri::command]
#[specta::specta]
pub async fn emoji_set_install_progress(
    scope_id: U64Text,
    install_id: String,
    session: State<'_, SessionState>,
) -> Result<Option<EmojiSetInstallProgress>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let control = scope.emoji_installs().get(&install_id);
    Ok(control.map(|control| control.progress().into()))
}

/// Cancels an install. One that is not under way is no error, and one that is storing already succeeds.
#[tauri::command]
#[specta::specta]
pub async fn cancel_emoji_set_install(
    scope_id: U64Text,
    install_id: String,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let scope = session.scope(scope_id.into())?;
    if let Some(control) = scope.emoji_installs().get(&install_id) {
        control.cancel();
    }
    Ok(())
}

/// Removes an installed set and its pictures. Whether it was installed.
#[tauri::command]
#[specta::specta]
pub async fn uninstall_emoji_set(
    scope_id: U64Text,
    coordinate: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.uninstall_emoji_set(account, &coordinate).await?)
}

/// Fetches and checks one emoji of the version shown, for the web view. Its host sees the user's address, so only after the
/// user opened the set. Nothing is stored.
#[tauri::command]
#[specta::specta]
pub async fn fetch_emoji_set_asset(
    scope_id: U64Text,
    coordinate: String,
    expected_event_id_hex: String,
    shortcode: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<EmojiSetAsset, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let asset = lease.app.fetch_emoji_set_asset(
        &scope.account().account_ref,
        &coordinate,
        &expected_event_id_hex,
        &shortcode,
    );
    let asset = asset.await?;
    Ok(EmojiSetAsset {
        set_coordinate: asset.set_coordinate,
        shortcode: Some(asset.shortcode),
        mime: asset.mime.clone(),
        width: asset.width,
        height: asset.height,
        frames: asset.frames,
        picture_id: scope.pictures().hold(asset.sha256, asset.mime, asset.bytes),
    })
}

/// The same for the set's cover. `EmojiSetNotFound` when it has none.
#[tauri::command]
#[specta::specta]
pub async fn fetch_emoji_set_cover(
    scope_id: U64Text,
    coordinate: String,
    expected_event_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<EmojiSetAsset, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let cover = lease
        .app
        .fetch_emoji_set_cover(account, &coordinate, &expected_event_id_hex);
    let cover = cover.await?;
    Ok(EmojiSetAsset {
        set_coordinate: cover.set_coordinate,
        shortcode: None,
        mime: cover.mime.clone(),
        width: cover.width,
        height: cover.height,
        frames: cover.frames,
        picture_id: scope.pictures().hold(cover.sha256, cover.mime, cover.bytes),
    })
}

/// Every installed emoji, for a picker.
#[tauri::command]
#[specta::specta]
pub async fn installed_custom_emoji(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<InstalledCustomEmoji>, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let emoji = lease.app.installed_custom_emoji(account).await?;
    Ok(emoji.into_iter().map(Into::into).collect())
}

/// Reads and checks the stored picture of an installed emoji, for the web view. Never the network.
#[tauri::command]
#[specta::specta]
pub async fn read_installed_custom_emoji(
    scope_id: U64Text,
    coordinate: String,
    shortcode: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<InstalledCustomEmojiAsset, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let asset = lease
        .app
        .read_installed_custom_emoji(account, &coordinate, &shortcode);
    let asset = asset.await?;
    let picture_id = scope.pictures().hold(
        asset.emoji.sha256.clone(),
        asset.emoji.mime.clone(),
        asset.bytes,
    );
    Ok(InstalledCustomEmojiAsset {
        emoji: asset.emoji.into(),
        picture_id,
    })
}

area_commands!($ emoji [
    emoji_sets,
    emoji_set,
    sync_emoji_sets,
    fetch_emoji_set,
    user_emoji_list,
    install_emoji_set,
    emoji_set_install_progress,
    cancel_emoji_set_install,
    uninstall_emoji_set,
    fetch_emoji_set_asset,
    fetch_emoji_set_cover,
    installed_custom_emoji,
    read_installed_custom_emoji,
]);
