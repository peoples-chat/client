// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/sticker.rs and message.rs (sending)
//! Sticker packs, and stickers. Every command names the scope it is for, as those in messages.rs do. See docs/stickers.md.

use tauri::State;

use super::messages::{for_user, local};
use crate::{
    chats::StickerRef,
    ids::group_id_from_hex,
    ipc::U64Text,
    messages::{SendSummary, newest_second},
    runtime::AppRuntime,
    scope::SessionState,
    stickers::{StickerAsset, StickerPack, StickerSyncResult},
    subscriptions::OpenError,
};

/// Sends a sticker of a pack this device knows. `messageTags` are others, such as a reply's `e`.
#[tauri::command]
#[specta::specta]
pub async fn send_sticker(
    scope_id: U64Text,
    group_id_hex: String,
    sticker_ref: StickerRef,
    message_tags: Vec<Vec<String>>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let newest = newest_second(&lease, &scope.account().account_ref, &group_id_hex).await;
    // It answers once it was published.
    let sent = scope.sends().started(&group_id_hex, newest, || {
        lease.runtime.send_tagged_sticker(
            &scope.account().account_ref,
            &group,
            sticker_ref.into(),
            message_tags,
        )
    });
    Ok(sent.await?.into())
}

/// The packs this device knows, or only the installed ones; 50 when no limit is said.
#[tauri::command]
#[specta::specta]
pub async fn sticker_packs(
    scope_id: U64Text,
    installed_only: bool,
    search: Option<String>,
    limit: Option<u32>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<StickerPack>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let packs = local(&runtime, &scope, move |open, account| {
        let limit = limit.map(|value| value as usize);
        open.app
            .sticker_packs(account, installed_only, search.as_deref(), limit)
    })
    .await?;
    Ok(packs.into_iter().map(Into::into).collect())
}

/// A pack this device knows, by its coordinate, `naddr` or link.
#[tauri::command]
#[specta::specta]
pub async fn sticker_pack(
    scope_id: U64Text,
    input: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<StickerPack>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let pack = local(&runtime, &scope, move |open, account| {
        open.app.sticker_pack(account, &input)
    })
    .await?;
    Ok(pack.map(Into::into))
}

/// A link to a pack, made without the network.
#[tauri::command]
#[specta::specta]
pub async fn sticker_pack_share_link(
    scope_id: U64Text,
    coordinate: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<String, OpenError> {
    let scope = session.scope(scope_id.into())?;
    local(&runtime, &scope, move |open, account| {
        open.app.sticker_pack_share_link(account, &coordinate)
    })
    .await
}

/// Reads the latest packs and the account's installed ones from relays, and publishes installs that are owed.
#[tauri::command]
#[specta::specta]
pub async fn sync_sticker_packs(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<StickerSyncResult, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.sync_sticker_packs(account).await?.into())
}

/// Reads a pack from relays, by its coordinate, `naddr` or link.
#[tauri::command]
#[specta::specta]
pub async fn fetch_sticker_pack(
    scope_id: U64Text,
    input: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<StickerPack, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.fetch_sticker_pack(account, &input).await?.into())
}

/// Installs a pack. One this device knows is installed without a connection too, and published later.
#[tauri::command]
#[specta::specta]
pub async fn install_sticker_pack(
    scope_id: U64Text,
    input: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<StickerPack, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let installed = lease.app.install_sticker_pack(account, &input);
    Ok(installed.await?.into())
}

/// Removes an installed pack.
#[tauri::command]
#[specta::specta]
pub async fn uninstall_sticker_pack(
    scope_id: U64Text,
    input: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.uninstall_sticker_pack(account, &input).await?)
}

/// Fetches and checks the picture of exactly this sticker, for the web view.
#[tauri::command]
#[specta::specta]
pub async fn fetch_sticker_asset(
    scope_id: U64Text,
    sticker_ref: StickerRef,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<StickerAsset, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let asset = lease.app.fetch_sticker_asset(account, sticker_ref.into());
    Ok(StickerAsset::held(asset.await?, scope.pictures()))
}

area_commands!($ stickers [
    send_sticker,
    sticker_packs,
    sticker_pack,
    sticker_pack_share_link,
    sync_sticker_packs,
    fetch_sticker_pack,
    install_sticker_pack,
    uninstall_sticker_pack,
    fetch_sticker_asset,
]);
