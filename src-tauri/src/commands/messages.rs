// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/local_submissions.rs (sends),
// conversation_window.rs (drafts), message.rs (discarding a send) and chat_list.rs (what was read).
//! Sends, drafts and read state. Every command names the scope it is for, so one that comes after a switch of accounts is
//! refused instead of reaching the next account. See docs/messages.md.

use std::sync::Arc;

use marmot_app::AppError;
use tauri::State;

use crate::{
    chats::ChatListRow,
    conversation::SelectedMessageDraft,
    error::CommandError,
    ids::{group_id_from_hex, optional_message_id_hex},
    ipc::U64Text,
    messages::{
        DiscardFailedSendResult, LocalSendAcceptance, LocalSendStatus, MessageDraftAttachmentInput,
        newest_second,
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

/// Sends text. Answers once the message is stored here; MDK publishes it by itself. `clientToken` has 1 to 128 bytes and is
/// new for each message: the conversation shows the message with it, and the same call with the same token sends nothing
/// again. MDK makes the tags of the people the text mentions. `tags` are others: at most 64, of 16 KiB together, and no
/// `imeta`.
#[tauri::command]
#[specta::specta]
pub async fn send_text_with_client_token(
    scope_id: U64Text,
    group_id_hex: String,
    text: String,
    tags: Vec<Vec<String>>,
    client_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LocalSendAcceptance, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let newest = newest_second(&lease, account, &group_id_hex).await;
    let radio_text = tags.is_empty().then(|| text.clone());
    let before = radio::scope::now_seconds();
    // MDK finishes what it admitted also when the page that asked for it is gone.
    let sent = scope.sends().admitted(&group_id_hex, newest, || {
        lease
            .runtime
            .submit_tagged_text(account, &group, text, tags, client_token)
    });
    let accepted = sent.await?;
    if let Some(text) = radio_text {
        let sent_between = before..=radio::scope::now_seconds();
        let group = hex::encode(group.as_slice());
        radio::scope::after_submit(&scope, &group, &accepted.message_id_hex, text, sent_between);
    }
    Ok(accepted.into())
}

/// The same for an answer to a message. MDK makes its `e` and `q` tags and refuses them in `tags`.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn reply_to_message_with_client_token(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    text: String,
    tags: Vec<Vec<String>>,
    client_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LocalSendAcceptance, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let newest = newest_second(&lease, account, &group_id_hex).await;
    let sent = scope.sends().admitted(&group_id_hex, newest, || {
        lease
            .runtime
            .submit_tagged_reply(account, &group, target, text, tags, client_token)
    });
    Ok(sent.await?.into())
}

/// Edits a text or reply that was sent with a token, also before it is published. The edit has a token of its own. It does
/// not inherit tags; MDK makes its `e` tag and those of the people mentioned.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn edit_local_message_with_client_token(
    scope_id: U64Text,
    group_id_hex: String,
    original_client_token: String,
    content: String,
    tags: Vec<Vec<String>>,
    edit_client_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LocalSendAcceptance, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let sent = lease.runtime.submit_tagged_edit_for_local_send(
        &scope.account().account_ref,
        &group,
        original_client_token,
        content,
        tags,
        edit_client_token,
    );
    Ok(sent.await?.into())
}

/// Sends the draft with this revision and clears it in the same step: do not clear it again. When another revision is the
/// current one it is `MessageDraftRevisionConflict`, and nothing is sent.
#[tauri::command]
#[specta::specta]
pub async fn send_message_draft_with_client_token(
    scope_id: U64Text,
    revision: U64Text,
    client_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<LocalSendAcceptance, OpenError> {
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let revision = scope.drafts().get(revision)?;
    let group_id_hex = revision.group_id_hex().to_owned();
    let group = group_id_from_hex(&group_id_hex)?;
    let account = &scope.account().account_ref;
    let newest = newest_second(&lease, account, &group_id_hex).await;
    // Text alone, without a reply, can go by radio too; the radio checks that MDK's id is the one a packet rebuilds.
    let radio_text = scope
        .radio()
        .current()
        .and_then(|_| {
            lease
                .app
                .selected_message_draft(account, &hex::encode(group.as_slice()))
                .ok()
        })
        .and_then(|selected| selected.draft)
        .filter(|draft| {
            draft.reply_to_message_id_hex.is_none() && draft.media_attachments.is_empty()
        })
        .map(|draft| draft.content);
    let before = radio::scope::now_seconds();
    let sent = scope.sends().admitted(&group_id_hex, newest, || {
        lease
            .runtime
            .submit_message_draft(account, &group, revision, Vec::new(), client_token)
    });
    let accepted = sent.await?;
    if let Some(text) = radio_text {
        let sent_between = before..=radio::scope::now_seconds();
        let group = hex::encode(group.as_slice());
        radio::scope::after_submit(&scope, &group, &accepted.message_id_hex, text, sent_between);
    }
    Ok(accepted.into())
}

/// How far a send got, also after a restart. None when this device knows no send with the token.
#[tauri::command]
#[specta::specta]
pub async fn local_send_status(
    scope_id: U64Text,
    group_id_hex: String,
    client_token: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<LocalSendStatus>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let status = local(&runtime, &scope, move |open, account| {
        open.runtime
            .local_send_status(account, &group, &client_token)
    })
    .await?;
    Ok(status.map(Into::into))
}

/// Removes a send that failed from this device and publishes nothing. For a message whose `invalidationStatus` is
/// `local_publish_failed`: nobody has it, so nobody is told that it was deleted.
#[tauri::command]
#[specta::specta]
pub async fn discard_failed_send(
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<DiscardFailedSendResult, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let id = message_id(message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let discarded = lease.runtime.discard_failed_send(account, &group, &id);
    Ok(discarded.await?.into())
}

/// A conversation's draft, without the bytes of its attachments. An empty one has a revision too, to save with.
#[tauri::command]
#[specta::specta]
pub async fn selected_message_draft(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SelectedMessageDraft, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let scope = session.scope(scope_id.into())?;
    let draft = local(&runtime, &scope, move |open, account| {
        open.app.selected_message_draft(account, &group)
    })
    .await?;
    Ok(scope.drafts().selected(draft))
}

/// Saves a draft if `revision` is still the current one, and answers with the new one. Attachments it does not name stay.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn save_message_draft_inputs_if_revision(
    scope_id: U64Text,
    revision: U64Text,
    content: String,
    reply_to_message_id_hex: Option<String>,
    media_attachments: Vec<MessageDraftAttachmentInput>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SelectedMessageDraft, OpenError> {
    let reply = optional_message_id_hex(reply_to_message_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let revision = scope.drafts().get(revision)?;
    let draft = local(&runtime, &scope, move |open, account| {
        open.app.save_message_draft_inputs_if_revision(
            account,
            &revision,
            &content,
            reply.as_deref(),
            media_attachments.into_iter().map(Into::into).collect(),
        )
    })
    .await?;
    Ok(scope.drafts().selected(draft))
}

/// Removes a draft and its attachments if `revision` is still the current one.
#[tauri::command]
#[specta::specta]
pub async fn clear_message_draft_if_revision(
    scope_id: U64Text,
    revision: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SelectedMessageDraft, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let revision = scope.drafts().get(revision)?;
    let draft = local(&runtime, &scope, move |open, account| {
        open.app.clear_message_draft_if_revision(account, &revision)
    })
    .await?;
    Ok(scope.drafts().selected(draft))
}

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

area_commands!($ messages [
    send_text_with_client_token,
    reply_to_message_with_client_token,
    edit_local_message_with_client_token,
    send_message_draft_with_client_token,
    local_send_status,
    discard_failed_send,
    selected_message_draft,
    save_message_draft_inputs_if_revision,
    clear_message_draft_if_revision,
    mark_timeline_message_read,
]);

/// The message a command is about. A blank id is `InvalidHex` too.
pub(super) fn message_id(message_id_hex: String) -> Result<String, CommandError> {
    optional_message_id_hex(Some(message_id_hex))?.ok_or_else(|| CommandError::InvalidHex {
        details: "message id is required".to_owned(),
    })
}

/// For what the user asked for, which brings a suspended runtime back. The scope is asked for after that, which can take a
/// while: the account may have been switched since.
pub(super) async fn for_user(
    runtime: &AppRuntime,
    session: &SessionState,
    scope_id: U64Text,
) -> Result<(RuntimeLease<OpenRuntime>, Arc<AccountScope>), OpenError> {
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    Ok((lease, scope))
}

/// A call of MDK's that reads or writes the database and waits for nothing else. It does not bring a suspended runtime
/// back: saving what is typed and marking what is seen can wait until the app is in front again.
pub(super) async fn local<T: Send + 'static>(
    runtime: &AppRuntime,
    scope: &AccountScope,
    call: impl FnOnce(&OpenRuntime, &str) -> Result<T, AppError> + Send + 'static,
) -> Result<T, OpenError> {
    let lease = runtime.lease()?;
    let open = OpenRuntime::clone(&lease);
    let account_ref = scope.account().account_ref.clone();
    let answer = tokio::task::spawn_blocking(move || call(&open, &account_ref))
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a message call stopped".to_owned(),
        })?;
    drop(lease);
    Ok(answer?)
}
