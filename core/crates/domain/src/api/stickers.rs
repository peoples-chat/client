// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/sticker.rs and message.rs (sending)
//! Sticker packs, and stickers. Every command names the scope it is for, as those in messages.rs do. See docs/stickers.md.

use super::messages::{for_user, local};
use crate::{Core, ids::group_id_from_hex, messages::newest_second};
pub use crate::{
    chats::list::StickerRef,
    ipc::U64Text,
    messages::SendSummary,
    stickers::{StickerAsset, StickerPack, StickerSyncResult},
    subscriptions::OpenError,
};

crate::api! { $ stickers as stickers_api;
    /// Sends a sticker of a pack this device knows, as an answer to `replyTo` when that names a message.
    async fn send_sticker(core, scope_id: U64Text, group_id_hex: String, sticker_ref: StickerRef,
        reply_to: Option<String>) -> Result<SendSummary, OpenError>;

    /// The packs this device knows, or only the installed ones; 50 when no limit is said.
    async fn sticker_packs(core, scope_id: U64Text, installed_only: bool, search: Option<String>, limit: Option<u32>)
        -> Result<Vec<StickerPack>, OpenError>;

    /// A pack this device knows, by its coordinate, `naddr` or link.
    async fn sticker_pack(core, scope_id: U64Text, input: String) -> Result<Option<StickerPack>, OpenError>;

    /// A link to a pack, made without the network.
    async fn sticker_pack_share_link(core, scope_id: U64Text, coordinate: String) -> Result<String, OpenError>;

    /// Reads the latest packs and the account's installed ones from relays, and publishes installs that are owed.
    async fn sync_sticker_packs(core, scope_id: U64Text) -> Result<StickerSyncResult, OpenError>;

    /// Reads a pack from relays, by its coordinate, `naddr` or link.
    async fn fetch_sticker_pack(core, scope_id: U64Text, input: String) -> Result<StickerPack, OpenError>;

    /// Installs a pack. One this device knows is installed without a connection too, and published later.
    async fn install_sticker_pack(core, scope_id: U64Text, input: String) -> Result<StickerPack, OpenError>;

    /// Removes an installed pack.
    async fn uninstall_sticker_pack(core, scope_id: U64Text, input: String) -> Result<(), OpenError>;

    /// Fetches and checks the picture of exactly this sticker, for the web view.
    async fn fetch_sticker_asset(core, scope_id: U64Text, sticker_ref: StickerRef) -> Result<StickerAsset, OpenError>;
}

pub async fn send_sticker(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    sticker_ref: StickerRef,
    reply_to: Option<String>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let message_tags = super::messages::reply_tags(reply_to)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn sticker_packs(
    core: &Core,
    scope_id: U64Text,
    installed_only: bool,
    search: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<StickerPack>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let packs = local(core.runtime(), &scope, move |open, account| {
        let limit = limit.map(|value| value as usize);
        open.app
            .sticker_packs(account, installed_only, search.as_deref(), limit)
    })
    .await?;
    Ok(packs.into_iter().map(Into::into).collect())
}

pub async fn sticker_pack(
    core: &Core,
    scope_id: U64Text,
    input: String,
) -> Result<Option<StickerPack>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let pack = local(core.runtime(), &scope, move |open, account| {
        open.app.sticker_pack(account, &input)
    })
    .await?;
    Ok(pack.map(Into::into))
}

pub async fn sticker_pack_share_link(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
) -> Result<String, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    local(core.runtime(), &scope, move |open, account| {
        open.app.sticker_pack_share_link(account, &coordinate)
    })
    .await
}

pub async fn sync_sticker_packs(
    core: &Core,
    scope_id: U64Text,
) -> Result<StickerSyncResult, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.sync_sticker_packs(account).await?.into())
}

pub async fn fetch_sticker_pack(
    core: &Core,
    scope_id: U64Text,
    input: String,
) -> Result<StickerPack, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.fetch_sticker_pack(account, &input).await?.into())
}

pub async fn install_sticker_pack(
    core: &Core,
    scope_id: U64Text,
    input: String,
) -> Result<StickerPack, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let installed = lease.app.install_sticker_pack(account, &input);
    Ok(installed.await?.into())
}

pub async fn uninstall_sticker_pack(
    core: &Core,
    scope_id: U64Text,
    input: String,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.uninstall_sticker_pack(account, &input).await?)
}

pub async fn fetch_sticker_asset(
    core: &Core,
    scope_id: U64Text,
    sticker_ref: StickerRef,
) -> Result<StickerAsset, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let asset = lease.app.fetch_sticker_asset(account, sticker_ref.into());
    Ok(StickerAsset::held(asset.await?, scope.pictures()))
}
