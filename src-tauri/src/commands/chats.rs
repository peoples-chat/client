// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/chat_window.rs, chat_list.rs,
// presentation.rs (one row), group.rs (archive) and subscriptions/chat_window.rs.
//! The chat list: windows, pins, mutes, archive. Every command names the scope or the subscription it is for, so one that
//! comes after a switch of accounts is refused instead of reaching the next account. See docs/chats.md.

use std::{future::Future, sync::Arc};

use marmot_app::{
    AppError, ChatListWindowError, ChatListWindowHandle, ChatListWindowSnapshot, MarmotAppRuntime,
};
use tauri::State;
use tokio::sync::oneshot;

use crate::{
    chats::{
        ChatListDiff, ChatListPageDirection, ChatListRow, ChatListViewQuery, ChatListWindowUpdate,
        ChatNotificationSettings, ChatPinState, EpochMs, PresentedChatRow,
    },
    error::CommandError,
    ids::group_id_from_hex,
    ipc::U64Text,
    radio::{
        self,
        overlay::{Fed, RadioFed, Replay, RowRadio},
    },
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{AccountScope, SessionState},
    subscriptions::{
        OpenError, OpenedSubscription, Opening, SubscriptionChannel, SubscriptionRegistry,
    },
};

/// Opens a live window over the chats a query matches. Without `initialRows` it has 50; more than 100 or none is refused.
/// Message text in the filter is refused: ask `chatListIds` for it.
#[tauri::command]
#[specta::specta]
pub async fn open_chat_list_window(
    scope_id: U64Text,
    query: ChatListViewQuery,
    initial_rows: Option<u32>,
    channel: SubscriptionChannel<ChatListWindowUpdate>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<OpenedSubscription<ChatListWindowUpdate>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let query = marmot_app::ChatListViewQuery::try_from(query)?;
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let source = until_scope_closes(
        &scope,
        lease.runtime.open_chat_list_window(
            &scope.account().account_ref,
            query,
            initial_rows.map(|rows| rows as usize),
        ),
    )
    .await??;
    // The radio's messages lie over the rows (#1030).
    let radio = radio::scope::overlay(&scope, &lease);
    drop(lease);
    let mut diff = ChatListDiff::default();
    let snapshot = source.snapshot.clone();
    let mut replay = Replay::new(snapshot.clone());
    let commands = source.window_handle();
    let source = RadioFed::new(source, Some(radio.updates()), None);
    registry.open(
        ticket,
        Opening {
            snapshot: Fed::Native(snapshot),
            commands,
            source,
            convert: move |item| diff.update_with(replay.take(item), &radio.chats()),
            sink: channel,
        },
    )
}

/// Adds 1 to 100 rows on one side of the window, which keeps 200 at most. The rows come over the channel; the answer is
/// the sequence they come with.
#[tauri::command]
#[specta::specta]
pub async fn page_chat_list_window(
    sub_id: U64Text,
    sequence: U64Text,
    direction: ChatListPageDirection,
    count: u32,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<U64Text, CommandError> {
    run_window_command(&registry, sub_id, |window| async move {
        window
            .page(sequence.0, direction.into(), count as usize)
            .await
    })
    .await
}

/// Says which row the user is looking at. It has to be in the window.
#[tauri::command]
#[specta::specta]
pub async fn set_chat_list_window_anchor(
    sub_id: U64Text,
    sequence: U64Text,
    group_id_hex: String,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<U64Text, CommandError> {
    run_window_command(&registry, sub_id, |window| async move {
        window.set_visible_anchor(sequence.0, &group_id_hex).await
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn return_chat_list_window_to_top(
    sub_id: U64Text,
    sequence: U64Text,
    registry: State<'_, SubscriptionRegistry>,
) -> Result<U64Text, CommandError> {
    run_window_command(&registry, sub_id, |window| async move {
        window.return_to_top(sequence.0).await
    })
    .await
}

/// Every chat a query matches, in the order of the list, also those outside any window: for select-all and for searching
/// in messages. Fails with `ChatPresentationNotReady` rather than answer with a part; ask again then.
#[tauri::command]
#[specta::specta]
pub async fn chat_list_ids(
    scope_id: U64Text,
    query: ChatListViewQuery,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<String>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let query = marmot_app::ChatListViewQuery::try_from(query)?;
    let lease = runtime.lease()?;
    Ok(lease
        .runtime
        .chat_list_ids(&scope.account().account_ref, query)
        .await?)
}

/// Those of `groupIds` that still match, in their order and once each. Call it right before acting on several chats.
#[tauri::command]
#[specta::specta]
pub async fn revalidate_chat_list_ids(
    scope_id: U64Text,
    query: ChatListViewQuery,
    group_ids: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<String>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let query = marmot_app::ChatListViewQuery::try_from(query)?;
    let lease = runtime.lease()?;
    Ok(lease
        .runtime
        .revalidate_chat_list_ids(&scope.account().account_ref, query, group_ids)
        .await?)
}

/// One chat as the list draws it, in whichever view it is. None when the account has no such chat.
#[tauri::command]
#[specta::specta]
pub async fn presented_chat_list_row(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<PresentedChatRow>, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let group_id_hex = normalized(&group_id_hex)?;
    let lease = runtime.lease()?;
    let row = lease
        .runtime
        .presented_chat_list_row(&scope.account().account_ref, &group_id_hex)
        .await?;
    let overlay = radio::scope::overlay(&scope, &lease).chat(&group_id_hex);
    Ok(row.map(|row| {
        let mut presented = PresentedChatRow::from(row);
        let row_radio = RowRadio::new(
            &overlay,
            presented.row.last_message_at(),
            presented.row.last_read_timeline_at,
        );
        presented.with_radio(&row_radio);
        presented
    }))
}

/// Pins a chat at the top of the pinned ones, or unpins it. An archived chat cannot be pinned (`InvalidChatPin`).
#[tauri::command]
#[specta::specta]
pub async fn set_chat_pinned(
    scope_id: U64Text,
    group_id_hex: String,
    pinned: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatPinState, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let state = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.set_chat_pinned(account, &group_id_hex, pinned)
    })
    .await?;
    Ok(state.into())
}

/// Replaces the order of the pinned chats. It has to name each of them once (`InvalidChatPin`).
#[tauri::command]
#[specta::specta]
pub async fn set_pinned_chat_order(
    scope_id: U64Text,
    ordered_group_ids: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatPinState, OpenError> {
    let ordered_group_ids = ordered_group_ids
        .iter()
        .map(|id| normalized(id))
        .collect::<Result<Vec<_>, _>>()?;
    let state = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.set_pinned_chat_order(account, ordered_group_ids)
    })
    .await?;
    Ok(state.into())
}

#[tauri::command]
#[specta::specta]
pub async fn chat_notification_settings(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatNotificationSettings, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let lease = runtime.lease()?;
    let settings = local_with(lease, &session, scope_id, move |runtime, account| {
        runtime.chat_notification_settings(account, &group_id_hex)
    })
    .await?;
    Ok(settings.into())
}

/// Mutes a chat until a time, or until it is unmuted.
#[tauri::command]
#[specta::specta]
pub async fn set_chat_muted(
    scope_id: U64Text,
    group_id_hex: String,
    muted_until_ms: Option<EpochMs>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatNotificationSettings, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let settings = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.set_chat_muted(account, &group_id_hex, muted_until_ms.map(|time| time.0))
    })
    .await?;
    Ok(settings.into())
}

#[tauri::command]
#[specta::specta]
pub async fn clear_chat_muted(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<ChatNotificationSettings, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let settings = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.clear_chat_muted(account, &group_id_hex)
    })
    .await?;
    Ok(settings.into())
}

/// Sets or clears the user's own unread mark. What was read stays read.
#[tauri::command]
#[specta::specta]
pub async fn set_chat_manually_unread(
    scope_id: U64Text,
    group_id_hex: String,
    manually_unread: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<ChatListRow>, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let row = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.set_chat_manually_unread(account, &group_id_hex, manually_unread)
    })
    .await?;
    Ok(row.map(Into::into))
}

/// The first time a chat is opened: what is there already counts as read, what comes later as unread.
#[tauri::command]
#[specta::specta]
pub async fn initialize_chat_read_state(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Option<ChatListRow>, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let row = local(&runtime, &session, scope_id, move |runtime, account| {
        runtime.initialize_chat_read_state(account, &group_id_hex)
    })
    .await?;
    Ok(row.map(Into::into))
}

/// Archives a chat, which also unpins it, or brings it back.
#[tauri::command]
#[specta::specta]
pub async fn set_group_archived(
    scope_id: U64Text,
    group_id_hex: String,
    archived: bool,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<(), OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    // Work the account's worker accepted is finished even when the page that asked for it is gone.
    lease
        .runtime
        .set_group_archived(&scope.account().account_ref, &group_id_hex, archived)
        .await?;
    Ok(())
}

area_commands!($ chats [
    open_chat_list_window,
    page_chat_list_window,
    set_chat_list_window_anchor,
    return_chat_list_window_to_top,
    chat_list_ids,
    revalidate_chat_list_ids,
    presented_chat_list_row,
    set_chat_pinned,
    set_pinned_chat_order,
    chat_notification_settings,
    set_chat_muted,
    clear_chat_muted,
    set_chat_manually_unread,
    initialize_chat_read_state,
    set_group_archived,
]);

/// A group id in lowercase hex.
fn normalized(group_id_hex: &str) -> Result<String, CommandError> {
    Ok(hex::encode(group_id_from_hex(group_id_hex)?.as_slice()))
}

/// A change the user asked for, which brings a suspended runtime back. The scope is asked for after that, which can take a
/// while: the account may have been switched since.
async fn local<T: Send + 'static>(
    runtime: &AppRuntime,
    session: &SessionState,
    scope_id: U64Text,
    call: impl FnOnce(&MarmotAppRuntime, &str) -> Result<T, AppError> + Send + 'static,
) -> Result<T, OpenError> {
    local_with(runtime.lease_for_user().await?, session, scope_id, call).await
}

/// A call of MDK's that reads or writes the database and waits for nothing else.
async fn local_with<T: Send + 'static>(
    lease: RuntimeLease<OpenRuntime>,
    session: &SessionState,
    scope_id: U64Text,
    call: impl FnOnce(&MarmotAppRuntime, &str) -> Result<T, AppError> + Send + 'static,
) -> Result<T, OpenError> {
    let scope = session.scope(scope_id.into())?;
    let native = lease.runtime.clone();
    let account_ref = scope.account().account_ref.clone();
    let answer = tokio::task::spawn_blocking(move || call(&native, &account_ref))
        .await
        .map_err(|_| CommandError::Runtime {
            details: "a chat list call stopped".to_owned(),
        })?;
    drop(lease);
    Ok(answer?)
}

/// Opening a window waits for MDK to prepare its rows, which nobody needs once the account was switched.
pub(super) async fn until_scope_closes<T>(
    scope: &Arc<AccountScope>,
    work: impl Future<Output = T>,
) -> Result<T, OpenError> {
    let (closed, closing) = oneshot::channel();
    let cancellation = scope.add_cancellation(move || {
        // Nobody listens when the work is done already.
        let _ = closed.send(());
    });
    let answer = tokio::select! {
        biased;
        _ = closing => return Err(OpenError::SCOPE_CLOSED),
        answer = work => answer,
    };
    scope.release_cancellation(cancellation);
    Ok(answer)
}

/// Runs a window's command and sends the window it answers with over the channel, unless the stream was first.
async fn run_window_command<F>(
    registry: &SubscriptionRegistry,
    sub_id: U64Text,
    command: impl FnOnce(ChatListWindowHandle) -> F,
) -> Result<U64Text, CommandError>
where
    F: Future<Output = Result<ChatListWindowSnapshot, ChatListWindowError>>,
{
    let handle = registry
        .handle::<ChatListWindowHandle, Fed<ChatListWindowSnapshot>>(sub_id.into())
        .ok_or(CommandError::ChatWindowClosed)?;
    let snapshot = handle
        .until_closed(command(handle.commands().clone()))
        .await
        .ok_or(CommandError::ChatWindowClosed)??;
    let sequence = U64Text(snapshot.sequence);
    handle.publish(Fed::Native(snapshot));
    Ok(sequence)
}

// Not in this folder: every file here is an area.
#[cfg(test)]
#[path = "../chats/command_tests.rs"]
pub(super) mod command_tests;
