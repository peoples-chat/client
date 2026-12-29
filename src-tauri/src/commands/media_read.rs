// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/attachment_access.rs, attachment_controls.rs
// and attachment_history.rs
//! Attachments: reading, downloads, history. The bytes go over the scheme `attachment`, see media/read/serve.rs. Every
//! command names the scope it is for, as those in messages.rs do. See docs/attachments.md.

use super::messages::for_user;
use crate::{
    ids::group_id_from_hex,
    media::read::{
        AttachmentHandoffOpening, auto_download::MediaNetwork, handoff, policy::AttachmentPolicy,
        protection,
    },
    runtime::AppRuntime,
    scope::SessionState,
};
pub use pc_domain::api::media_read::*;
use tauri::State;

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

pc_domain::media_read_api!(table_commands $ [
    table attachment_local_assets,
    table request_automatic_attachment,
    table request_explicit_attachment,
    table download_attachment_again,
    table control_attachment,
    table attachment_transfer_snapshot,
    table open_attachment_transfers,
    table attachment_history_page,
    table attachment_history_version,
    table reaction_attachment,
    open_attachment_handoff,
    table attachment_handoff_progress,
    table cancel_attachment_handoff,
    table release_attachment_handoff,
    table attachment_download_policy,
    table set_attachment_download_policy,
    table media_auto_download,
    table media_auto_downloads_now,
    table set_media_auto_download,
    table reset_media_auto_download,
    set_media_connectivity,
    table remote_gif,
]);
