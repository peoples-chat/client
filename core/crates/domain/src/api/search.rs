// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageSearchEngine.search, run by FFIExecutor.runCancellable) and
// whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearchViewModel.swift (reading the corpus).
//! Searching messages in Rust: of all chats, and of one. The pages never leave this process. See docs/search.md. Also the
//! links and the pictures and films of a chat, for its shared media and the viewer.

use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    time::Duration,
};

use marmot_app::AppError;
use serde::Serialize;
use specta::Type;

use super::{
    chats::presented_chat_list_row,
    media_read::attachment_history_page,
    messages::{local, message_id},
};
use crate::{
    Core,
    chats::list::{ChatListView, ChatListViewQuery},
    conversation::withheld::Withheld,
    error::CommandError,
    ids::group_id_from_hex,
    ipc::redact,
    media::read::{AttachmentPageRead, gallery},
    people::{directory::blocking, nicknames::Nicknames, types::cached_identities},
    scope::AccountScope,
    search::{self, MessageSearchHit, SearchError, Snippet},
};
pub use crate::{
    chats::list::PresentedChatRow, ipc::U64Text, search::ConversationSearchMatch,
    subscriptions::OpenError,
};
pub use crate::{
    media::read::MediaGalleryRead,
    search::{SharedLink, SharedLinks},
};

crate::api! { $ search as search_api;
    /// The newest 50 messages of the account's chats, those of the list and the archived ones, that have every word of
    /// `query`, in order, newest first. A search asked for after this one makes it stop with `Runtime`.
    async fn search_messages(core, scope_id: U64Text, query: String) -> Result<MessageSearch, OpenError>;

    /// Every message of one chat that has every word of `query`, in order, oldest first. As `search_messages` otherwise.
    async fn conversation_search_matches(core, scope_id: U64Text, group_id_hex: String, query: String)
        -> Result<ConversationSearch, OpenError>;

    /// The links of the messages of a chat the account sees, newest first, from its newest 2000 messages, and
    /// `truncatedAt` when the scan stopped before the oldest. A scan asked for after this one makes it stop with
    /// `Runtime`.
    async fn shared_links(core, scope_id: U64Text, group_id_hex: String) -> Result<SharedLinks, OpenError>;

    /// What the viewer pages through: the chat's pictures and films of the messages the account sees, oldest first, an
    /// album in its order. From the newest through the message `around` and one page older; without it, the newest page;
    /// with `older`, the page older than that place. `stale` when they changed while they were read: ask again around what
    /// is shown.
    async fn media_gallery(core, scope_id: U64Text, group_id_hex: String, around: Option<String>,
        older: Option<U64Text>) -> Result<MediaGalleryRead, OpenError>;
}

/// Reads of a gallery that its attachments changed under before it answers `stale`.
const GALLERY_ATTEMPTS: usize = 3;

/// What a search of all messages found.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageSearch {
    /// The query's words (`search::words`). None when it has no letter or digit: then nothing was looked for.
    pub words: Vec<String>,
    pub results: Vec<MessageSearchResult>,
}
redact!(MessageSearch);

/// A message that has the words.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MessageSearchResult {
    pub group_id_hex: String,
    pub message_id_hex: String,
    pub sender: String,
    /// What the account calls the sender, else the name known of them here. None: they are shown by a short key.
    pub sender_name: Option<String>,
    #[specta(type = u32)]
    pub timeline_at: u64,
    pub snippet: Snippet,
    /// Its chat as the list draws it; none when that cannot be read.
    pub chat: Option<PresentedChatRow>,
}
redact!(MessageSearchResult);

/// What a search of one chat found.
#[derive(Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSearch {
    /// The query's words, for marking them where a match is shown. None: nothing was looked for.
    pub words: Vec<String>,
    pub matches: Vec<ConversationSearchMatch>,
}
redact!(ConversationSearch);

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

/// The first wait for a chat list MDK still prepares; each next one is twice as long, up to the last.
const NOT_READY_FIRST: Duration = Duration::from_millis(250);
const NOT_READY_LAST: Duration = Duration::from_secs(4);
const NOT_READY_ATTEMPTS: u32 = 8;

/// The chats a search of all messages looks in: those of the list and the archived ones, each once. While MDK still
/// prepares one, the list is asked for again, later each time.
async fn visible_chats(core: &Core, scope: &AccountScope) -> Result<Vec<String>, OpenError> {
    let mut chats = Vec::new();
    let mut seen = HashSet::new();
    for view in [ChatListView::Chats, ChatListView::Archived] {
        let query = marmot_app::ChatListViewQuery::try_from(ChatListViewQuery {
            view,
            filter: Vec::new(),
        })?;
        let (mut delay, mut attempt) = (NOT_READY_FIRST, 1);
        let ids = loop {
            let lease = core.runtime().lease()?;
            let read = lease
                .runtime
                .chat_list_ids(&scope.account().account_ref, query.clone())
                .await;
            drop(lease);
            match read {
                Err(AppError::ChatPresentationNotReady) if attempt < NOT_READY_ATTEMPTS => {
                    tokio::time::sleep(delay).await;
                    delay = (delay * 2).min(NOT_READY_LAST);
                    attempt += 1;
                }
                read => break read?,
            }
        };
        chats.extend(ids.into_iter().filter(|id| seen.insert(id.clone())));
    }
    Ok(chats)
}

/// The names the senders are shown under: what the account calls another (`nicknames`), else the name known of them
/// here (`CachedIdentity::resolved_name`). A name that cannot be read is none: the search is not lost for it.
async fn sender_names(
    core: &Core,
    owner: String,
    folder: Option<PathBuf>,
    senders: Vec<String>,
) -> HashMap<String, String> {
    let Ok(lease) = core.runtime().lease() else {
        return HashMap::new();
    };
    let app = lease.app.clone();
    drop(lease);
    let read = blocking(move || {
        let nicknames = folder
            .map(|folder| Nicknames::in_folder(&folder).snapshot())
            .unwrap_or_default();
        let identities = cached_identities(&app, &senders)?;
        Ok(identities
            .into_iter()
            .filter_map(|identity| {
                let given = (identity.requested_id != owner)
                    .then(|| nicknames.of(&owner, &identity.requested_id))
                    .flatten();
                let name = given.or(identity.resolved_name)?;
                Some((identity.requested_id, name))
            })
            .collect())
    });
    read.await.unwrap_or_default()
}

pub async fn search_messages(
    core: &Core,
    scope_id: U64Text,
    query: String,
) -> Result<MessageSearch, OpenError> {
    let turn = core.searches().all_messages.begin();
    let words = search::words(&query);
    if words.is_empty() {
        return Ok(MessageSearch {
            words,
            results: Vec::new(),
        });
    }
    let scope = core.session().scope(scope_id.into())?;
    let groups = visible_chats(core, &scope).await?;
    let (owner, folder) = whose(core, &scope);
    let searched = {
        let (owner, folder, words) = (owner.clone(), folder.clone(), words.clone());
        local(core.runtime(), &scope, move |open, account| {
            let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
            let read = |query| open.runtime.timeline_messages_with_query(account, query);
            answer(search::search_messages(
                read, &turn, &groups, &words, &withheld,
            ))
        })
    };
    let hits: Vec<MessageSearchHit> = searched.await??;
    let senders: HashSet<&String> = hits.iter().map(|hit| &hit.sender).collect();
    let senders = senders.into_iter().cloned().collect();
    let names = sender_names(core, owner, folder, senders).await;
    let mut chats: HashMap<String, Option<PresentedChatRow>> = HashMap::new();
    for hit in &hits {
        if !chats.contains_key(&hit.group_id_hex) {
            let row = presented_chat_list_row(core, scope_id, hit.group_id_hex.clone()).await;
            chats.insert(hit.group_id_hex.clone(), row.ok().flatten());
        }
    }
    let results = hits
        .into_iter()
        .map(|hit| MessageSearchResult {
            snippet: search::snippet(&hit.plaintext, &words),
            sender_name: names.get(&hit.sender).cloned(),
            chat: chats.get(&hit.group_id_hex).cloned().flatten(),
            group_id_hex: hit.group_id_hex,
            message_id_hex: hit.message_id_hex,
            sender: hit.sender,
            timeline_at: hit.timeline_at,
        })
        .collect();
    Ok(MessageSearch { words, results })
}

pub async fn conversation_search_matches(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    query: String,
) -> Result<ConversationSearch, OpenError> {
    let group = group_hex(&group_id_hex)?;
    let turn = core.searches().conversation.begin();
    let words = search::words(&query);
    if words.is_empty() {
        return Ok(ConversationSearch {
            words,
            matches: Vec::new(),
        });
    }
    let scope = core.session().scope(scope_id.into())?;
    let (owner, folder) = whose(core, &scope);
    let searched = {
        let words = words.clone();
        local(core.runtime(), &scope, move |open, account| {
            let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
            let read = |query| open.runtime.timeline_messages_with_query(account, query);
            answer(search::conversation_matches(
                read, &turn, &group, &words, &withheld,
            ))
        })
    };
    let matches = searched.await??;
    Ok(ConversationSearch { words, matches })
}

pub async fn shared_links(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<SharedLinks, OpenError> {
    let group = group_hex(&group_id_hex)?;
    let turn = core.searches().links.begin();
    let scope = core.session().scope(scope_id.into())?;
    let (owner, folder) = whose(core, &scope);
    let scanned = local(core.runtime(), &scope, move |open, account| {
        let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
        let read = |query| open.runtime.timeline_messages_with_query(account, query);
        answer(search::shared_links(read, &turn, &group, &withheld))
    });
    Ok(scanned.await??)
}

pub async fn media_gallery(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    around: Option<String>,
    older: Option<U64Text>,
) -> Result<MediaGalleryRead, OpenError> {
    let shown = |entries: Vec<_>| {
        gallery::chronological(entries.into_iter().filter(gallery::in_gallery).collect())
    };
    let count = |entries: &[_]| u32::try_from(entries.len()).unwrap_or(u32::MAX);
    if older.is_some() {
        let page =
            attachment_history_page(core, scope_id, group_id_hex, gallery::PAGE_PLACES, older);
        return Ok(match page.await? {
            AttachmentPageRead::Page {
                entries,
                version,
                next_cursor,
                ..
            } => MediaGalleryRead::Gallery {
                checked: count(&entries),
                entries: shown(entries),
                older: next_cursor,
                version,
            },
            _ => MediaGalleryRead::Stale,
        });
    }
    let around = around.map(message_id).transpose()?;
    'attempt: for _ in 0..GALLERY_ATTEMPTS {
        let (mut read, mut cursor, mut first) = (Vec::new(), None, None);
        // Without a message, the newest page is enough.
        let mut passed = around.is_none();
        loop {
            let page = attachment_history_page(
                core,
                scope_id,
                group_id_hex.clone(),
                gallery::PAGE_PLACES,
                cursor,
            );
            let AttachmentPageRead::Page {
                entries,
                version,
                next_cursor,
                ..
            } = page.await?
            else {
                continue 'attempt;
            };
            let version = *first.get_or_insert(version);
            // The page after the one that has it is the last.
            let last = passed;
            passed |= around
                .as_ref()
                .is_some_and(|id| entries.iter().any(|entry| entry.message_id_hex == *id));
            read.extend(entries);
            if last || next_cursor.is_none() {
                return Ok(MediaGalleryRead::Gallery {
                    checked: count(&read),
                    entries: shown(read),
                    older: next_cursor,
                    version,
                });
            }
            cursor = next_cursor;
        }
    }
    Ok(MediaGalleryRead::Stale)
}
