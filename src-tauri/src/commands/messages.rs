// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/local_submissions.rs (sends),
// conversation_window.rs (drafts), message.rs (discarding a send) and chat_list.rs (what was read).
//! Sends, drafts and read state. Every command names the scope it is for, so one that comes after a switch of accounts is
//! refused instead of reaching the next account. See docs/messages.md.

pub use pc_domain::api::messages::*;
use tauri::State;

use crate::{
    chats::ChatListRow,
    conversation::SelectedMessageDraft,
    ids::group_id_from_hex,
    ipc::U64Text,
    messages::{
        DiscardFailedSendResult, LocalSendAcceptance, LocalSendStatus, MessageDraftAttachmentInput,
    },
    plugins::notify::LocalNotifications,
    radio::{
        self,
        overlay::{ChatOverlay, RowRadio},
    },
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{AccountScope, SessionState},
    subscriptions::OpenError,
};

/// Marks a message the user saw, and all before it, as read. One's own messages count too. None when MDK has no row for
/// the chat.
#[tauri::command]
#[specta::specta]
pub async fn mark_timeline_message_read(
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    notifications: State<'_, LocalNotifications>,
) -> Result<Option<ChatListRow>, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let mut id = message_id(message_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let lease = runtime.lease()?;
    let radio = radio::scope::overlay(&scope, &lease);
    if radio.mark_read(&group, &id) {
        // A radio row MDK doesn't have: what MDK has before it is read too.
        let before = match radio.neighbors(&id) {
            Some(around) => around.before,
            None => mdk_last_before(&lease, &scope, &group, &radio.chat(&group), &id).await,
        };
        drop(lease);
        let Some(before) = before else {
            return Ok(None);
        };
        id = before;
    } else {
        drop(lease);
    }
    let (read_group, read_id) = (group.clone(), id.clone());
    let row = local(&runtime, &scope, move |open, account| {
        open.runtime
            .mark_timeline_message_read(account, &group, &id)
    })
    .await?;
    let account = scope.account().account_ref.clone();
    let unread = row.as_ref().map(|row| row.has_unread);
    notifications.after_read(account, read_group.clone(), read_id, unread);
    let overlay = radio.chat(&read_group);
    Ok(row.map(|row| {
        let mut row = ChatListRow::from(row);
        let row_radio = RowRadio::new(&overlay, row.last_message_at(), row.last_read_timeline_at);
        row.with_radio(&row_radio);
        row
    }))
}

/// MDK's last message of the chat, when it is no newer than the radio row `id`: what a chat list's "read" over a radio
/// row reads in MDK, when no window showed the row.
async fn mdk_last_before(
    lease: &RuntimeLease<OpenRuntime>,
    scope: &AccountScope,
    group: &str,
    overlay: &ChatOverlay,
    id: &str,
) -> Option<String> {
    let at = overlay.rows.iter().find(|row| row.id == id)?.timeline_at();
    let row = lease
        .runtime
        .presented_chat_list_row(&scope.account().account_ref, group)
        .await
        .ok()??;
    row.row
        .last_message
        .filter(|last| last.timeline_at <= at)
        .map(|last| last.message_id_hex)
}

pc_domain::messages_api!(table_commands $ [
    table send_text_with_client_token,
    table reply_to_message_with_client_token,
    table edit_local_message_with_client_token,
    table send_message_draft_with_client_token,
    table local_send_status,
    table discard_failed_send,
    table selected_message_draft,
    table save_message_draft_inputs_if_revision,
    table clear_message_draft_if_revision,
    mark_timeline_message_read,
]);
