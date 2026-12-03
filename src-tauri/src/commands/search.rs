// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchEngine.search, run by FFIExecutor.runCancellable) and
// whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearchViewModel.swift (reading the corpus).
//! Searching messages in Rust: of all chats, and of one. The pages never leave this process. See docs/search.md.

use marmot_app::AppError;
use tauri::State;

use super::messages::local;
use crate::{
    error::CommandError,
    ids::group_id_from_hex,
    ipc::U64Text,
    runtime::AppRuntime,
    scope::SessionState,
    search::{self, ConversationSearchMatch, MessageSearchHit, SearchError, Searches},
    subscriptions::OpenError,
};

/// One search of all messages at a time: a new one stops the one before at its next page.
static ALL_MESSAGES: Searches = Searches::new();
/// The same for the search of a conversation.
static CONVERSATION: Searches = Searches::new();

fn group_hex(group_id_hex: &str) -> Result<String, CommandError> {
    Ok(hex::encode(group_id_from_hex(group_id_hex)?.as_slice()))
}

/// What a search answers. One that was replaced is not shown: the front end stopped waiting for it.
fn answer<T>(
    searched: Result<T, SearchError<AppError>>,
) -> Result<Result<T, CommandError>, AppError> {
    match searched {
        Ok(found) => Ok(Ok(found)),
        Err(SearchError::Read(error)) => Err(error),
        Err(SearchError::Superseded) => Ok(Err(CommandError::Runtime {
            details: SUPERSEDED.to_owned(),
        })),
    }
}

pub(crate) const SUPERSEDED: &str = "a newer search replaced this one";

/// The newest 50 messages of the chats named that have every word, in order, newest first. `words` are the query's words
/// as `tokens` in `text.ts` cuts them; none finds nothing. A search asked for after this one makes it stop with
/// `Runtime`.
#[tauri::command]
#[specta::specta]
pub async fn search_messages(
    scope_id: U64Text,
    group_ids_hex: Vec<String>,
    words: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<MessageSearchHit>, OpenError> {
    let groups = group_ids_hex
        .iter()
        .map(|group| group_hex(group))
        .collect::<Result<Vec<_>, _>>()?;
    let turn = ALL_MESSAGES.begin();
    let scope = session.scope(scope_id.into())?;
    let searched = local(&runtime, &scope, move |open, account| {
        let read = |query| open.runtime.timeline_messages_with_query(account, query);
        answer(search::search_messages(read, &turn, &groups, &words))
    });
    Ok(searched.await??)
}

/// Every message of one chat that has every word, in order, oldest first. As `search_messages` otherwise.
#[tauri::command]
#[specta::specta]
pub async fn conversation_search_matches(
    scope_id: U64Text,
    group_id_hex: String,
    words: Vec<String>,
    runtime: State<'_, AppRuntime>,
    session: State<'_, SessionState>,
) -> Result<Vec<ConversationSearchMatch>, OpenError> {
    let group = group_hex(&group_id_hex)?;
    let turn = CONVERSATION.begin();
    let scope = session.scope(scope_id.into())?;
    let searched = local(&runtime, &scope, move |open, account| {
        let read = |query| open.runtime.timeline_messages_with_query(account, query);
        answer(search::conversation_matches(read, &turn, &group, &words))
    });
    Ok(searched.await??)
}

area_commands!($ search [
    search_messages,
    conversation_search_matches,
]);
