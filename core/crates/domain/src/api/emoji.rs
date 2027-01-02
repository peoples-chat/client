// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/emoji_set.rs
//! Emoji sets and installed custom emoji. Every command names the scope it is for, as those in messages.rs do. See
//! docs/stickers.md.

use std::time::Duration;

use super::messages::for_user;
use crate::{
    Core,
    emoji::library::{self as library, names_author},
    scope::AccountScope,
};
pub use crate::{
    emoji::{
        EmojiSet, EmojiSetAsset, EmojiSetInstallProgress, EmojiSetInstallResult,
        EmojiSetSyncResult, InstalledCustomEmoji, InstalledCustomEmojiAsset, UserEmojiList,
    },
    ipc::U64Text,
    subscriptions::OpenError,
};

crate::api! { $ emoji as emoji_api;
    /// The sets this device knows, or only the installed ones in the order they were installed; 50 when no limit is said.
    /// `search` looks in titles, descriptions, authors and shortcodes.
    async fn emoji_sets(core, scope_id: U64Text, installed_only: bool, search: Option<String>, limit: Option<u32>)
        -> Result<Vec<EmojiSet>, OpenError>;

    /// A set this device knows, by its coordinate or `naddr`.
    async fn emoji_set(core, scope_id: U64Text, coordinate: String) -> Result<Option<EmojiSet>, OpenError>;

    /// Reads from relays the sets of the author `search` names, when it is a whole `npub` or hex key; else the 60 latest,
    /// once a session or again when `force`d. Who asks while they are read waits for it. Text only, no picture. None when
    /// nothing was read.
    async fn sync_emoji_sets(core, scope_id: U64Text, search: String, force: bool)
        -> Result<Option<EmojiSetSyncResult>, OpenError>;

    /// Reads a set from relays, by its coordinate or `naddr`. Text only, no picture.
    async fn fetch_emoji_set(core, scope_id: U64Text, input: String) -> Result<EmojiSet, OpenError>;

    /// Reads the account's own emoji list and the sets it names from relays. Text only, no picture.
    async fn user_emoji_list(core, scope_id: U64Text) -> Result<UserEmojiList, OpenError>;

    /// Downloads and stores every emoji of the version the user was shown. Their hosts see the user's address, so only after the
    /// user asked to install. `EmojiSetChanged` when another version is known now. The library says how far it is while it
    /// runs; a second install of the set meanwhile is `Runtime`. Cancelled, it is `EmojiSetInstallCancelled`, and what was
    /// installed before stays.
    async fn install_emoji_set(core, scope_id: U64Text, coordinate: String, expected_event_id_hex: String)
        -> Result<EmojiSetInstallResult, OpenError>;

    /// Cancels the install of a set. One that is not under way is no error, and one that is storing already succeeds.
    async fn cancel_emoji_set_install(core, scope_id: U64Text, coordinate: String) -> Result<(), OpenError>;

    /// Removes an installed set and its pictures. Whether it was installed.
    async fn uninstall_emoji_set(core, scope_id: U64Text, coordinate: String) -> Result<bool, OpenError>;

    /// Fetches and checks one emoji of the version shown, for the web view. Its host sees the user's address, so only after the
    /// user opened the set. Nothing is stored.
    async fn fetch_emoji_set_asset(core, scope_id: U64Text, coordinate: String, expected_event_id_hex: String,
        shortcode: String) -> Result<EmojiSetAsset, OpenError>;

    /// The same for the set's cover. `EmojiSetNotFound` when it has none.
    async fn fetch_emoji_set_cover(core, scope_id: U64Text, coordinate: String, expected_event_id_hex: String)
        -> Result<EmojiSetAsset, OpenError>;

    /// Reads and checks the stored picture of an installed emoji, for the web view. Never the network.
    async fn read_installed_custom_emoji(core, scope_id: U64Text, coordinate: String, shortcode: String)
        -> Result<InstalledCustomEmojiAsset, OpenError>;
}

pub async fn emoji_sets(
    core: &Core,
    scope_id: U64Text,
    installed_only: bool,
    search: Option<String>,
    limit: Option<u32>,
) -> Result<Vec<EmojiSet>, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let sets = lease.app.emoji_sets(
        &scope.account().account_ref,
        installed_only,
        search.as_deref(),
        limit.map(|value| value as usize),
    );
    Ok(sets.await?.into_iter().map(Into::into).collect())
}

pub async fn emoji_set(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
) -> Result<Option<EmojiSet>, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let set = lease.app.emoji_set(account, &coordinate).await?;
    Ok(set.map(Into::into))
}

/// How often the library says how far an install is: MDK counts, and tells nobody.
const PROGRESS_EVERY: Duration = Duration::from_millis(200);

/// Reads the installed sets and emoji into the account's library, when something asked for it. A failure keeps what it
/// has.
pub(super) async fn reread_sets(core: &Core, scope: &AccountScope) {
    let Some(library) = scope.library().get() else {
        return;
    };
    let Ok(lease) = core.runtime().lease() else {
        return;
    };
    let account = &scope.account().account_ref;
    let sets = lease.app.emoji_sets(account, true, None, None).await;
    let emoji = lease.app.installed_custom_emoji(account).await;
    if let (Ok(sets), Ok(emoji)) = (sets, emoji) {
        let sets = sets.into_iter().map(Into::into).collect();
        library.set_sets(sets, emoji.into_iter().map(Into::into).collect());
    }
}

pub async fn sync_emoji_sets(
    core: &Core,
    scope_id: U64Text,
    search: String,
    force: bool,
) -> Result<Option<EmojiSetSyncResult>, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    if names_author(&search) {
        let synced = lease.app.sync_emoji_sets(account, Some(search.trim()));
        return Ok(Some(synced.await?.into()));
    }
    let library = library::service(&scope, core.attachments());
    let read = async { Ok::<_, OpenError>(lease.app.sync_emoji_sets(account, None).await?) };
    let synced = library.sync_sets(force, read).await?;
    drop(lease);
    if synced.is_some() {
        reread_sets(core, &scope).await;
    }
    Ok(synced.map(Into::into))
}

pub async fn fetch_emoji_set(
    core: &Core,
    scope_id: U64Text,
    input: String,
) -> Result<EmojiSet, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.fetch_emoji_set(account, &input).await?.into())
}

pub async fn user_emoji_list(core: &Core, scope_id: U64Text) -> Result<UserEmojiList, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    Ok(lease.app.user_emoji_list(account).await?.into())
}

pub async fn install_emoji_set(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
    expected_event_id_hex: String,
) -> Result<EmojiSetInstallResult, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let install = scope.emoji_installs().start(coordinate.clone())?;
    let control = install.control.clone();
    let cancellation = scope.add_cancellation(move || control.cancel());
    // An install can take long, and MDK ends it by itself when the runtime closes: it does not keep suspension waiting.
    let app = lease.app.clone();
    drop(lease);
    let library = library::service(&scope, core.attachments());
    let installing = app.install_emoji_set(
        &scope.account().account_ref,
        &coordinate,
        &expected_event_id_hex,
        &install.control,
    );
    tokio::pin!(installing);
    let mut ticks = tokio::time::interval(PROGRESS_EVERY);
    ticks.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let installed = loop {
        tokio::select! {
            installed = &mut installing => break installed,
            _ = ticks.tick() => library.install_progress(&coordinate, install.control.progress().into()),
        }
    };
    scope.release_cancellation(cancellation);
    if installed.is_ok() {
        reread_sets(core, &scope).await;
    }
    library.install_ended(&coordinate);
    Ok(installed?.into())
}

pub async fn cancel_emoji_set_install(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
) -> Result<(), OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    if let Some(control) = scope.emoji_installs().get(&coordinate) {
        control.cancel();
    }
    Ok(())
}

pub async fn uninstall_emoji_set(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
) -> Result<bool, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let removed = lease.app.uninstall_emoji_set(account, &coordinate).await?;
    drop(lease);
    reread_sets(core, &scope).await;
    Ok(removed)
}

pub async fn fetch_emoji_set_asset(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
    expected_event_id_hex: String,
    shortcode: String,
) -> Result<EmojiSetAsset, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn fetch_emoji_set_cover(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
    expected_event_id_hex: String,
) -> Result<EmojiSetAsset, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn read_installed_custom_emoji(
    core: &Core,
    scope_id: U64Text,
    coordinate: String,
    shortcode: String,
) -> Result<InstalledCustomEmojiAsset, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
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
