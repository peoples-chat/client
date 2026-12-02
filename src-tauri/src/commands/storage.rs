// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/attachment_storage.rs
//! The space attachments take on this device. Every command names the scope it is for, as those in messages.rs do. See
//! docs/storage.md.

use tauri::State;

use super::messages::for_user;
use crate::{
    ids::group_id_from_hex,
    ipc::U64Text,
    mutations::count,
    runtime::AppRuntime,
    scope::SessionState,
    storage::{
        AttachmentBodyRemovalPage, AttachmentKeepMedia, AttachmentStorageUsage, ChatStorageCursor,
        ChatStoragePage, RetainedAttachmentsCursor, RetainedAttachmentsPage,
    },
    subscriptions::OpenError,
};

/// What the account's attachments, pictures and database take. Reads no attachment.
#[tauri::command]
#[specta::specta]
pub async fn attachment_storage_usage(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentStorageUsage, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let usage = lease.runtime.attachment_storage_usage(account);
    Ok(usage.await?.into())
}

/// Chats by what their attachments take, the largest first: 1 to 256 of them.
#[tauri::command]
#[specta::specta]
pub async fn attachment_storage_by_chat(
    scope_id: U64Text,
    limit: u32,
    cursor: Option<ChatStorageCursor>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatStoragePage, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let chats = lease.runtime.attachment_storage_by_chat(
        &scope.account().account_ref,
        cursor.map(Into::into),
        limit as usize,
    );
    Ok(ChatStoragePage::new(chats.await?, limit))
}

/// Attachments, the largest first: 1 to 256 of them, of all chats or of one.
#[tauri::command]
#[specta::specta]
pub async fn largest_retained_attachments(
    scope_id: U64Text,
    group_id_hex: Option<String>,
    limit: u32,
    cursor: Option<RetainedAttachmentsCursor>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<RetainedAttachmentsPage, OpenError> {
    let group = group_id_hex.as_deref().map(group_id_from_hex).transpose()?;
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let attachments = lease.runtime.largest_retained_attachments(
        &scope.account().account_ref,
        group.as_ref(),
        cursor.map(Into::into),
        limit as usize,
    );
    Ok(RetainedAttachmentsPage::new(attachments.await?, limit))
}

/// Removes all attachments of a chat from this device, and answers with how many. They can be downloaded again.
#[tauri::command]
#[specta::specta]
pub async fn remove_chat_attachments(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let removed = lease.runtime.remove_chat_attachments(account, &group);
    Ok(count(removed.await?))
}

/// The same for messages received before a time, in Unix seconds: of all chats or of one. A call that fails may have removed
/// some.
#[tauri::command]
#[specta::specta]
pub async fn remove_attachments_older_than(
    scope_id: U64Text,
    received_before: u32,
    group_id_hex: Option<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let group = group_id_hex.as_deref().map(group_id_from_hex).transpose()?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let removed = lease.runtime.remove_attachments_older_than(
        &scope.account().account_ref,
        u64::from(received_before),
        group.as_ref(),
    );
    Ok(count(removed.await?))
}

/// How long attachments stay on this device.
#[tauri::command]
#[specta::specta]
pub async fn attachment_keep_media(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentKeepMedia, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let keep = lease.runtime.attachment_keep_media(account);
    Ok(keep.await?.into())
}

/// Sets how long attachments stay on this device, removes those that are older, and answers with how many.
#[tauri::command]
#[specta::specta]
pub async fn set_attachment_keep_media(
    scope_id: U64Text,
    keep: AttachmentKeepMedia,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let removed = lease
        .runtime
        .set_attachment_keep_media(account, keep.into());
    Ok(count(removed.await?))
}

/// What went from this device since `cursor`, 1 to 256 of them. Without a cursor, or with one that no longer counts, it only
/// says where to go on from.
#[tauri::command]
#[specta::specta]
pub async fn attachment_removals(
    scope_id: U64Text,
    cursor: Option<String>,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<AttachmentBodyRemovalPage, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let page = lease.runtime.attachment_removals(account, cursor, limit);
    Ok(page.await?.into())
}

area_commands!($ storage [
    attachment_storage_usage,
    attachment_storage_by_chat,
    largest_retained_attachments,
    remove_chat_attachments,
    remove_attachments_older_than,
    attachment_keep_media,
    set_attachment_keep_media,
    attachment_removals,
]);
