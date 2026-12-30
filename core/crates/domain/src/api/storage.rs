// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/attachment_storage.rs
//! The space attachments take on this device. Every command names the scope it is for, as those in messages.rs do. See
//! docs/storage.md.

use super::messages::for_user;
use crate::{Core, ids::group_id_from_hex, mutations::count};
pub use crate::{
    ipc::U64Text,
    storage::{
        AttachmentBodyRemovalPage, AttachmentKeepMedia, AttachmentStorageUsage, ChatStorageCursor,
        ChatStoragePage, RetainedAttachmentsCursor, RetainedAttachmentsPage,
    },
    subscriptions::OpenError,
};

crate::api! { $ storage as storage_api;
    /// What the account's attachments, pictures and database take. Reads no attachment.
    async fn attachment_storage_usage(core, scope_id: U64Text) -> Result<AttachmentStorageUsage, OpenError>;

    /// Chats by what their attachments take, the largest first: 1 to 256 of them.
    async fn attachment_storage_by_chat(core, scope_id: U64Text, limit: u32, cursor: Option<ChatStorageCursor>)
        -> Result<ChatStoragePage, OpenError>;

    /// Attachments, the largest first: 1 to 256 of them, of all chats or of one.
    async fn largest_retained_attachments(core, scope_id: U64Text, group_id_hex: Option<String>, limit: u32,
        cursor: Option<RetainedAttachmentsCursor>) -> Result<RetainedAttachmentsPage, OpenError>;

    /// Removes all attachments of a chat from this device, and answers with how many. They can be downloaded again.
    async fn remove_chat_attachments(core, scope_id: U64Text, group_id_hex: String) -> Result<u32, OpenError>;

    /// The same for messages received before a time, in Unix seconds: of all chats or of one. A call that fails may have removed
    /// some.
    async fn remove_attachments_older_than(core, scope_id: U64Text, received_before: u32, group_id_hex: Option<String>)
        -> Result<u32, OpenError>;

    /// How long attachments stay on this device.
    async fn attachment_keep_media(core, scope_id: U64Text) -> Result<AttachmentKeepMedia, OpenError>;

    /// Sets how long attachments stay on this device, removes those that are older, and answers with how many.
    async fn set_attachment_keep_media(core, scope_id: U64Text, keep: AttachmentKeepMedia) -> Result<u32, OpenError>;

    /// What went from this device since `cursor`, 1 to 256 of them. Without a cursor, or with one that no longer counts, it only
    /// says where to go on from.
    async fn attachment_removals(core, scope_id: U64Text, cursor: Option<String>, limit: u32)
        -> Result<AttachmentBodyRemovalPage, OpenError>;
}

pub async fn attachment_storage_usage(
    core: &Core,
    scope_id: U64Text,
) -> Result<AttachmentStorageUsage, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let usage = lease.runtime.attachment_storage_usage(account);
    Ok(usage.await?.into())
}

pub async fn attachment_storage_by_chat(
    core: &Core,
    scope_id: U64Text,
    limit: u32,
    cursor: Option<ChatStorageCursor>,
) -> Result<ChatStoragePage, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let chats = lease.runtime.attachment_storage_by_chat(
        &scope.account().account_ref,
        cursor.map(Into::into),
        limit as usize,
    );
    Ok(ChatStoragePage::new(chats.await?, limit))
}

pub async fn largest_retained_attachments(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: Option<String>,
    limit: u32,
    cursor: Option<RetainedAttachmentsCursor>,
) -> Result<RetainedAttachmentsPage, OpenError> {
    let group = group_id_hex.as_deref().map(group_id_from_hex).transpose()?;
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let attachments = lease.runtime.largest_retained_attachments(
        &scope.account().account_ref,
        group.as_ref(),
        cursor.map(Into::into),
        limit as usize,
    );
    Ok(RetainedAttachmentsPage::new(attachments.await?, limit))
}

pub async fn remove_chat_attachments(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<u32, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let removed = lease.runtime.remove_chat_attachments(account, &group);
    Ok(count(removed.await?))
}

pub async fn remove_attachments_older_than(
    core: &Core,
    scope_id: U64Text,
    received_before: u32,
    group_id_hex: Option<String>,
) -> Result<u32, OpenError> {
    let group = group_id_hex.as_deref().map(group_id_from_hex).transpose()?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let removed = lease.runtime.remove_attachments_older_than(
        &scope.account().account_ref,
        u64::from(received_before),
        group.as_ref(),
    );
    Ok(count(removed.await?))
}

pub async fn attachment_keep_media(
    core: &Core,
    scope_id: U64Text,
) -> Result<AttachmentKeepMedia, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let keep = lease.runtime.attachment_keep_media(account);
    Ok(keep.await?.into())
}

pub async fn set_attachment_keep_media(
    core: &Core,
    scope_id: U64Text,
    keep: AttachmentKeepMedia,
) -> Result<u32, OpenError> {
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let removed = lease
        .runtime
        .set_attachment_keep_media(account, keep.into());
    Ok(count(removed.await?))
}

pub async fn attachment_removals(
    core: &Core,
    scope_id: U64Text,
    cursor: Option<String>,
    limit: u32,
) -> Result<AttachmentBodyRemovalPage, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let page = lease.runtime.attachment_removals(account, cursor, limit);
    Ok(page.await?.into())
}
