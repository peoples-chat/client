// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchEngine.search, run by FFIExecutor.runCancellable) and
// whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearchViewModel.swift (reading the corpus).
//! Searching messages in Rust: of all chats, and of one. The pages never leave this process. See docs/search.md.

use std::path::{Path, PathBuf};

use marmot_app::AppError;

use super::messages::local;
use crate::{
    Core,
    conversation::withheld::Withheld,
    error::CommandError,
    ids::group_id_from_hex,
    scope::AccountScope,
    search::{self, SearchError},
};
pub use crate::{
    ipc::U64Text,
    search::{ConversationSearchMatch, MessageSearchHit},
    subscriptions::OpenError,
};

crate::api! { $ search as search_api;
    /// The newest 50 messages of the chats named that have every word, in order, newest first. `words` are the query's words
    /// as `tokens` in `text.ts` cuts them; none finds nothing. A search asked for after this one makes it stop with
    /// `Runtime`.
    async fn search_messages(core, scope_id: U64Text, group_ids_hex: Vec<String>, words: Vec<String>)
        -> Result<Vec<MessageSearchHit>, OpenError>;

    /// Every message of one chat that has every word, in order, oldest first. As `search_messages` otherwise.
    async fn conversation_search_matches(core, scope_id: U64Text, group_id_hex: String, words: Vec<String>)
        -> Result<Vec<ConversationSearchMatch>, OpenError>;
}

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

/// The account a search is for, and the folder of what it hid: neither is found (`conversation/withheld.rs`).
fn whose(core: &Core, scope: &AccountScope) -> (String, Option<PathBuf>) {
    let folder = core.runtime().host().app_data().map(Path::to_path_buf);
    (scope.account().account_id_hex.clone(), folder)
}

pub async fn search_messages(
    core: &Core,
    scope_id: U64Text,
    group_ids_hex: Vec<String>,
    words: Vec<String>,
) -> Result<Vec<MessageSearchHit>, OpenError> {
    let groups = group_ids_hex
        .iter()
        .map(|group| group_hex(group))
        .collect::<Result<Vec<_>, _>>()?;
    let turn = core.searches().all_messages.begin();
    let scope = core.session().scope(scope_id.into())?;
    let (owner, folder) = whose(core, &scope);
    let searched = local(core.runtime(), &scope, move |open, account| {
        let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
        let read = |query| open.runtime.timeline_messages_with_query(account, query);
        answer(search::search_messages(
            read, &turn, &groups, &words, &withheld,
        ))
    });
    Ok(searched.await??)
}

pub async fn conversation_search_matches(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    words: Vec<String>,
) -> Result<Vec<ConversationSearchMatch>, OpenError> {
    let group = group_hex(&group_id_hex)?;
    let turn = core.searches().conversation.begin();
    let scope = core.session().scope(scope_id.into())?;
    let (owner, folder) = whose(core, &scope);
    let searched = local(core.runtime(), &scope, move |open, account| {
        let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
        let read = |query| open.runtime.timeline_messages_with_query(account, query);
        answer(search::conversation_matches(
            read, &turn, &group, &words, &withheld,
        ))
    });
    Ok(searched.await??)
}
