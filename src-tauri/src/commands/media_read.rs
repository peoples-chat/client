// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/attachment_access.rs, attachment_controls.rs
// and attachment_history.rs
//! Attachments: reading, downloads, history. The bytes go over the scheme `attachment`, see media/read/serve.rs. Every
//! command names the scope it is for, as those in messages.rs do. See docs/attachments.md.

use marmot_app::{AppError, AttachmentAssetRef};
use tauri::State;

use super::messages::for_user;
use crate::{
    error::CommandError,
    ids::group_id_from_hex,
    ipc::U64Text,
    media::giphy::{self, RemoteGifLoad},
    media::read::{
        AttachmentControl, AttachmentDownloadPolicy, AttachmentEntry, AttachmentHandoffOpening,
        AttachmentHandoffProgress, AttachmentHandoffReleaseOutcome, AttachmentHistoryVersion,
        AttachmentLocalAsset, AttachmentLocalTarget, AttachmentPageRead,
        AttachmentTransferSnapshot, AutomaticAttachmentRequest, MediaAutoDownloadLevel,
        MediaAutoDownloadLevels, MediaAutoDownloadType,
        access::within_limit,
        auto_download::MediaNetwork,
        handoff,
        policy::{AttachmentPolicy, Limits},
        protection,
        transfers::TransferSource,
    },
    people::People,
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// Which of these attachments of a chat, 64 at most, are kept here: in the same order, repeats too. Nothing is downloaded.
#[tauri::command]
#[specta::specta]
pub async fn attachment_local_assets(
    scope_id: U64Text,
    group_id_hex: String,
    targets: Vec<AttachmentLocalTarget>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<AttachmentLocalAsset>, OpenError> {
    let targets = within_limit(targets, "asset lookups")?;
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let account = &scope.account().account_ref;
    let assets = lease
        .runtime
        .attachment_local_assets(account, &group, targets)
        .await?;
    Ok(assets.into_iter().map(Into::into).collect())
}

/// Asks for an attachment that is on the screen. It is downloaded if automatic downloads of its kind are allowed now, and
/// what was cancelled, removed or failed stays so. Asked again, it moves ahead of other automatic downloads.
#[tauri::command]
#[specta::specta]
pub async fn request_automatic_attachment(
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AutomaticAttachmentRequest, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let account = &scope.account().account_ref;
    let requested = lease
        .runtime
        .request_automatic_attachment(account, &group, target.into());
    Ok(requested.await?.into())
}

/// Downloads an attachment the user tapped. It joins a download that is under way, and does not start again what was
/// cancelled, removed or failed. Null when the attachment cannot be asked for; a reference does not say that it is there.
#[tauri::command]
#[specta::specta]
pub async fn request_explicit_attachment(
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<String>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let requested = lease
        .runtime
        .request_explicit_attachment(account, &group, target.into());
    Ok(requested.await?.map(|reference| reference.to_opaque()))
}

/// The same, and starts again what was cancelled, removed or failed. For a deliberate retry.
#[tauri::command]
#[specta::specta]
pub async fn download_attachment_again(
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<String>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let requested = lease
        .runtime
        .download_attachment_again(account, &group, target.into());
    Ok(requested.await?.map(|reference| reference.to_opaque()))
}

/// Cancels or retries a download, or removes what is kept here. False when the reference is out of date or there is
/// nothing to do.
#[tauri::command]
#[specta::specta]
pub async fn control_attachment(
    scope_id: U64Text,
    reference: String,
    control: AttachmentControl,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<bool, OpenError> {
    let reference = AttachmentAssetRef::from_opaque(&reference).map_err(AppError::from)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let controlled = lease
        .runtime
        .control_attachment(account, reference, control.into());
    Ok(controlled.await?)
}

/// How far the downloads of these attachments, 64 at most, are.
#[tauri::command]
#[specta::specta]
pub async fn attachment_transfer_snapshot(
    scope_id: U64Text,
    group_id_hex: String,
    targets: Vec<AttachmentLocalTarget>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentTransferSnapshot, OpenError> {
    let targets = within_limit(targets, "targets")?;
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let account = &scope.account().account_ref;
    let snapshot = lease
        .runtime
        .attachment_transfer_snapshot(account, &group, targets);
    Ok(snapshot.await?.into())
}

/// Follows the same: a changed state at once, progress four times a second at most. Closing it stops no download.
#[tauri::command]
#[specta::specta]
pub async fn open_attachment_transfers(
    scope_id: U64Text,
    group_id_hex: String,
    targets: Vec<AttachmentLocalTarget>,
    channel: SubscriptionChannel<AttachmentTransferSnapshot>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<AttachmentTransferSnapshot>, OpenError> {
    let targets = within_limit(targets, "targets")?;
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let native = lease
        .runtime
        .subscribe_attachment_transfers(&scope.account().account_ref, &group, targets)
        .await?;
    let (source, snapshot) = TransferSource::start(native).await?;
    drop(lease);
    registry.open(
        ticket,
        Opening {
            source,
            snapshot,
            commands: (),
            convert: AttachmentTransferSnapshot::from,
            sink: channel,
        },
    )
}

/// A chat's attachments, the newest first, 1 to 100 places at once; rejected ones have a place too. Filter by category
/// within a page: an empty one is not the end while `hasMore`. Nothing is downloaded.
#[tauri::command]
#[specta::specta]
pub async fn attachment_history_page(
    scope_id: U64Text,
    group_id_hex: String,
    limit: u32,
    cursor: Option<U64Text>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentPageRead, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let generation = runtime.state().generation;
    let history = &scope.attachments().history;
    let cursor = match cursor {
        None => None,
        Some(id) => match history.cursor(generation, id) {
            Some(cursor) => Some(cursor),
            None => return Ok(AttachmentPageRead::CursorMismatch),
        },
    };
    let account = &scope.account().account_ref;
    let page = lease
        .runtime
        .attachment_history_page(account, &group, limit as usize, cursor);
    Ok(history.page(generation, page.await?))
}

/// Whether a chat's attachments changed since a version. Compare with the one of the first page that is shown.
#[tauri::command]
#[specta::specta]
pub async fn attachment_history_version(
    scope_id: U64Text,
    group_id_hex: String,
    since: Option<U64Text>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentHistoryVersion, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let generation = runtime.state().generation;
    let account = &scope.account().account_ref;
    let current = lease
        .runtime
        .attachment_history_version(account, &group)
        .await?;
    Ok(scope
        .attachments()
        .history
        .version(generation, current, since))
}

/// The picture of a reaction with a custom emoji, by the reaction's id. Null without one: show the shortcode. Nothing is
/// downloaded.
#[tauri::command]
#[specta::specta]
pub async fn reaction_attachment(
    scope_id: U64Text,
    group_id_hex: String,
    reaction_message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<AttachmentEntry>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let account = &scope.account().account_ref;
    let entry = lease
        .runtime
        .reaction_attachment(account, &group, &reaction_message_id_hex);
    Ok(entry.await?.map(Into::into))
}

/// Makes a plaintext copy of an attachment that is kept here, for something outside the app. `handoffId` is a name of its
/// own, to cancel it. Release the lease when the copy is no longer needed.
#[tauri::command]
#[specta::specta]
pub async fn open_attachment_handoff(
    scope_id: U64Text,
    group_id_hex: String,
    target: AttachmentLocalTarget,
    handoff_id: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentHandoffOpening, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let open = crate::runtime::OpenRuntime::clone(&lease);
    // A copy can take long, and MDK ends it by itself when the runtime closes: it does not keep suspension waiting.
    drop(lease);
    let runtime = runtime.inner().clone();
    handoff::open(
        scope,
        runtime,
        open,
        group,
        target.into(),
        handoff_id,
        protection::protect,
    )
    .await
}

/// How much is copied. Null when no such copy is being made.
#[tauri::command]
#[specta::specta]
pub async fn attachment_handoff_progress(
    scope_id: U64Text,
    handoff_id: String,
    session: State<'_, SessionState>,
) -> Result<Option<AttachmentHandoffProgress>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    Ok(scope.attachments().handoffs.progress(&handoff_id))
}

/// Cancels a copy that is being made. One that is not is no error.
#[tauri::command]
#[specta::specta]
pub async fn cancel_attachment_handoff(
    scope_id: U64Text,
    handoff_id: String,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let scope = session.scope(scope_id.into())?;
    scope.attachments().handoffs.cancel(&handoff_id);
    Ok(())
}

/// Deletes a copy, and tries again for about 90 seconds when that fails. There is no need to wait for it. A lease that is
/// unknown or released already is no error.
#[tauri::command]
#[specta::specta]
pub async fn release_attachment_handoff(
    lease: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentHandoffReleaseOutcome, OpenError> {
    let handoffs = session
        .active_scope()
        .map(|scope| scope.attachments().handoffs.clone());
    Ok(handoff::release(runtime.inner().clone(), handoffs, lease).await)
}

/// The account's limits.
#[tauri::command]
#[specta::specta]
pub async fn attachment_download_policy(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentDownloadPolicy, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let account = &scope.account().account_ref;
    let policy = lease.runtime.attachment_download_policy(account);
    Ok(policy.await?.into())
}

/// Saves the account's limits. `automatic` stays on. It fails when another change of the network or of a preference came
/// meanwhile, or while the account's setup is not finished: nothing is said to be saved that may not be.
#[tauri::command]
#[specta::specta]
pub async fn set_attachment_download_policy(
    scope_id: U64Text,
    policy: AttachmentDownloadPolicy,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    attachments: State<'_, AttachmentPolicy>,
) -> Result<(), OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    drop(lease);
    let limits = Limits {
        account: scope.account().account_id_hex.clone(),
        policy,
    };
    Ok(attachments.bridge.synchronize(Some(limits)).await?)
}

/// What the account's user lets the app download by itself.
#[tauri::command]
#[specta::specta]
pub async fn media_auto_download(
    scope_id: U64Text,
    session: State<'_, SessionState>,
    attachments: State<'_, AttachmentPolicy>,
) -> Result<MediaAutoDownloadLevels, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_id_hex;
    Ok(attachments.auto_download.levels(account))
}

/// Whether this kind of attachment is downloaded by itself now, by the user's choice and the connection: what decides for
/// a picture that is not an attachment, such as a received sticker. iOS: `MediaAutoDownloadStore.shouldAutoDownload`.
/// It changes with `attachmentPermissionChanged`.
#[tauri::command]
#[specta::specta]
pub async fn media_auto_downloads_now(
    scope_id: U64Text,
    media_type: MediaAutoDownloadType,
    session: State<'_, SessionState>,
    attachments: State<'_, AttachmentPolicy>,
) -> Result<bool, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_id_hex;
    Ok(attachments.auto_download.allows_now(account, media_type))
}

/// Changes that for one kind of attachment.
#[tauri::command]
#[specta::specta]
pub async fn set_media_auto_download(
    scope_id: U64Text,
    media_type: MediaAutoDownloadType,
    level: MediaAutoDownloadLevel,
    session: State<'_, SessionState>,
    attachments: State<'_, AttachmentPolicy>,
) -> Result<MediaAutoDownloadLevels, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_id_hex;
    let levels = attachments
        .auto_download
        .set_level(account, media_type, level);
    attachments.changed();
    Ok(levels)
}

/// Back to the defaults.
#[tauri::command]
#[specta::specta]
pub async fn reset_media_auto_download(
    scope_id: U64Text,
    session: State<'_, SessionState>,
    attachments: State<'_, AttachmentPolicy>,
) -> Result<MediaAutoDownloadLevels, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let levels = attachments
        .auto_download
        .reset(&scope.account().account_id_hex);
    attachments.changed();
    Ok(levels)
}

/// The web view knows whether there is a connection. Until it says so, nothing is downloaded automatically.
#[tauri::command]
#[specta::specta]
pub async fn set_media_connectivity(
    online: bool,
    attachments: State<'_, AttachmentPolicy>,
) -> Result<(), OpenError> {
    // On Android the system says which network it is: see plugins/background.
    if !crate::plugins::background::web_view_tells_the_network() {
        return Ok(());
    }
    let networks = MediaNetwork::unknown(online);
    if attachments.auto_download.set_networks(networks) {
        attachments.changed();
    }
    Ok(())
}

/// A GIF at GIPHY that a message names, fetched by the back end: the web view loads nothing from the network. See
/// media/giphy.rs. Needs no key of GIPHY's.
#[tauri::command]
#[specta::specta]
pub async fn remote_gif(
    url: String,
    people: State<'_, People>,
) -> Result<RemoteGifLoad, CommandError> {
    Ok(giphy::load(people.transport(), &url).await)
}

area_commands!($ media_read [
    attachment_local_assets,
    request_automatic_attachment,
    request_explicit_attachment,
    download_attachment_again,
    control_attachment,
    attachment_transfer_snapshot,
    open_attachment_transfers,
    attachment_history_page,
    attachment_history_version,
    reaction_attachment,
    open_attachment_handoff,
    attachment_handoff_progress,
    cancel_attachment_handoff,
    release_attachment_handoff,
    attachment_download_policy,
    set_attachment_download_policy,
    media_auto_download,
    media_auto_downloads_now,
    set_media_auto_download,
    reset_media_auto_download,
    set_media_connectivity,
    remote_gif,
]);
