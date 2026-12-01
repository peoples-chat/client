// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (edits, deletions, reactions,
// expiry), timeline.rs (reactions, edit history, pages) and group.rs (the timer).
//! Edits, deletions, reactions and disappearing messages. Every command names the scope it is for, as those in messages.rs
//! do. See docs/mutations.md.

use tauri::State;

use super::messages::{for_user, local, message_id};
use crate::{
    error::CommandError,
    ids::group_id_from_hex,
    ipc::{TimelineMessageQuery, U64Text},
    messages::SendSummary,
    mutations::{
        RetentionSweepReport, SecureDeleteExpiredResult, TimelineEditHistoryPage, TimelinePage,
        TimelineUserReaction, sweep,
    },
    runtime::AppRuntime,
    scope::SessionState,
    subscriptions::OpenError,
};

/// Replaces the text of an own message for everybody. `InvalidEditTarget`, and nothing is sent, when it is not an available
/// chat message of this account.
#[tauri::command]
#[specta::specta]
pub async fn edit_message(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    content: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .edit_message(account, &group, &target, &content);
    Ok(sent.await?.into())
}

/// Marks a message as deleted for the whole group. Not for a send that failed: that is discarded.
#[tauri::command]
#[specta::specta]
pub async fn delete_message(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease.runtime.delete_message(account, &group, &target);
    Ok(sent.await?.into())
}

/// Adds a reaction: at most 64 characters, without control characters.
#[tauri::command]
#[specta::specta]
pub async fn react_to_message(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    emoji: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .react_to_message(account, &group, &target, &emoji);
    Ok(sent.await?.into())
}

/// Takes all of the account's reactions to a message back.
#[tauri::command]
#[specta::specta]
pub async fn unreact_from_message(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .unreact_from_message(account, &group, &target);
    Ok(sent.await?.into())
}

/// Takes the account's reactions with exactly this emoji back. `ReactionNotFound` when this device knows none: look at the
/// message again, since other devices may not have caught up.
#[tauri::command]
#[specta::specta]
pub async fn unreact_from_message_matching(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    emoji: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let sent = lease.runtime.unreact_from_message_matching(
        &scope.account().account_ref,
        &group,
        &target,
        Some(&emoji),
    );
    Ok(sent.await?.into())
}

/// Tries again to publish what the group has pending, without a new message. `published` 0: nothing was pending, or it still
/// fails.
#[tauri::command]
#[specta::specta]
pub async fn retry_group_convergence(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease.runtime.retry_group_convergence(account, &group);
    Ok(sent.await?.into())
}

/// Everybody who reacted, in order of time. None for a message that is gone, hidden, deleted or did not reach the group.
#[tauri::command]
#[specta::specta]
pub async fn message_reactions(
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<TimelineUserReaction>, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let id = message_id(message_id_hex)?;
    let scope = session.scope(scope_id.into())?;
    let reactions = local(&runtime, &scope, move |open, account| {
        open.runtime.message_reactions(account, &group, &id)
    })
    .await?;
    Ok(reactions.into_iter().map(Into::into).collect())
}

/// The accepted versions of an edited message, 1 to 100 of them. For older ones, both `before` fields come from the first
/// version there is.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // the state is Tauri's
pub async fn message_edit_history(
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    before_edited_at: Option<u32>,
    before_message_id_hex: Option<String>,
    limit: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<TimelineEditHistoryPage, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let target = message_id(target_message_id_hex)?;
    let before = match (before_edited_at, before_message_id_hex) {
        (Some(at), Some(id)) => Some((u64::from(at), id)),
        (None, None) => None,
        _ => {
            return Err(CommandError::Runtime {
                details: "edit cursor requires timestamp and id".to_owned(),
            }
            .into());
        }
    };
    let scope = session.scope(scope_id.into())?;
    let page = local(&runtime, &scope, move |open, account| {
        open.runtime
            .message_edit_history(account, &group, &target, before, limit as usize)
    })
    .await?;
    Ok(page.into())
}

/// Messages that were searched for, or a page of them: the last 50 that match, or as many as `limit` says, at most 200. For
/// screens that are not a conversation; those open a window.
#[tauri::command]
#[specta::specta]
pub async fn timeline_messages(
    scope_id: U64Text,
    query: TimelineMessageQuery,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<TimelinePage, OpenError> {
    let query = query.try_into()?;
    let scope = session.scope(scope_id.into())?;
    let page = local(&runtime, &scope, move |open, account| {
        let page = open.runtime.timeline_messages_with_query(account, query)?;
        // Parsing the Markdown is work for this thread too.
        Ok(TimelinePage::from(page))
    })
    .await?;
    Ok(page)
}

/// Sets how long messages are kept, in seconds; 0 turns it off. For everybody in the group, and only an admin can.
#[tauri::command]
#[specta::specta]
pub async fn update_message_retention(
    scope_id: U64Text,
    group_id_hex: String,
    disappearing_message_secs: u32,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(&runtime, &session, scope_id).await?;
    let sent = lease.runtime.update_message_retention(
        &scope.account().account_ref,
        &group,
        u64::from(disappearing_message_secs),
    );
    Ok(sent.await?.into())
}

/// Wipes what expired in a group from this device.
#[tauri::command]
#[specta::specta]
pub async fn secure_delete_expired(
    scope_id: U64Text,
    group_id_hex: String,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<SecureDeleteExpiredResult, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let deleted = lease
        .runtime
        .secure_delete_expired_plaintext(account, &group);
    Ok(deleted.await?.into())
}

/// Wipes what expired in all the account's groups, as the app does every 30 seconds. What is unread or only just expired
/// waits.
#[tauri::command]
#[specta::specta]
pub async fn sweep_expired_retention(
    scope_id: U64Text,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<RetentionSweepReport, OpenError> {
    let lease = runtime.lease()?;
    let scope = session.scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let swept = lease
        .runtime
        .sweep_expired_retention(account, sweep::now_ms());
    Ok(swept.await?.into())
}

area_commands!($ mutations [
    edit_message,
    delete_message,
    react_to_message,
    unreact_from_message,
    unreact_from_message_matching,
    retry_group_convergence,
    message_reactions,
    message_edit_history,
    timeline_messages,
    update_message_retention,
    secure_delete_expired,
    sweep_expired_retention,
]);
