// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/chat_window.rs, chat_list.rs,
// presentation.rs (one row), group.rs (archive) and subscriptions/chat_window.rs.
//! The chat list: windows, pins, mutes, archive. Every command names the scope or the subscription it is for, so one that
//! comes after a switch of accounts is refused instead of reaching the next account. See docs/chats.md.

use std::{path::Path, sync::Arc};

use tokio::sync::broadcast;

use marmot_app::{
    AppError, ChatListWindowError, ChatListWindowHandle, ChatListWindowSnapshot, MarmotAppRuntime,
    RuntimeChatListWindowSubscription,
};

use crate::{
    Core,
    api::{groups, messages},
    chats::{
        invites::{self, Invite},
        list::{
            ChatListDiff, ChatListFilterNode, ChatListView,
            first_days::{self, FirstDaysSource, Reads},
            notes::{self, Settled, is_note_to_self},
            saying::RowNames,
            search::{search_query, until_ready},
            with_left::{NativeWindow, Shown, WithLeft, WithLeftHandle},
        },
        people::{
            nicknames::{self, Renaming, WindowNames},
            warmup::{self, Warming},
        },
    },
    ids::group_id_from_hex,
    radio::{
        self,
        overlay::{Fed, RadioFed, Replay, RowRadio},
    },
    runtime::{AppRuntime, OpenRuntime, RuntimeLease},
    scope::{AccountScope, SessionState},
    subscriptions::{
        OpenTicket, Opening, SubscriptionHandle, SubscriptionRegistry, SubscriptionSource,
    },
};
pub use crate::{
    api::{Sink, conversation::until_scope_closes},
    chats::list::{
        ChatListPageDirection, ChatListRow, ChatListViewQuery, ChatListWindowUpdate,
        ChatNotificationSettings, ChatPinState, MuteDuration, PresentedChatRow,
        first_days::{FirstDays, PeopleCard},
        search::ChatSearchFound,
        with_left::{ChatsShown, ChatsTab},
    },
    error::CommandError,
    ipc::U64Text,
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ chats as chats_api;
    /// Opens a live window over the chats a query matches. Without `initialRows` it has 50; more than 100 or none is refused.
    /// Message text in the filter is refused: ask `chatListIds` for it.
    async fn open_chat_list_window(core, scope_id: U64Text, query: ChatListViewQuery, initial_rows: Option<u32>,
        channel: Sink<ChatListWindowUpdate>) -> Result<OpenedSubscription<ChatListWindowUpdate>, OpenError>;

    /// Opens a live window of the chat list: a tab, or what a search found, with the groups the account left among the
    /// chats (the archived ones under Archived). Its commands are those of `openChatListWindow`.
    async fn open_chats_window(core, scope_id: U64Text, shown: ChatsShown, initial_rows: Option<u32>,
        channel: Sink<ChatListWindowUpdate>) -> Result<OpenedSubscription<ChatListWindowUpdate>, OpenError>;

    /// Follows what the chat list of a new profile shows (#396): how many chats it has besides its note to self, up to
    /// three, and the card about people while it has fewer. It changes with the newest chats, the account's invites and
    /// the days an invite that is out has left.
    async fn open_first_days(core, scope_id: U64Text, channel: Sink<FirstDays>)
        -> Result<OpenedSubscription<FirstDays>, OpenError>;

    /// Adds 1 to 100 rows on one side of the window, which keeps 200 at most. The rows come over the channel; the answer is
    /// the sequence they come with.
    async fn page_chat_list_window(core, sub_id: U64Text, sequence: U64Text, direction: ChatListPageDirection,
        count: u32) -> Result<U64Text, CommandError>;

    /// Says which row the user is looking at. It has to be in the window.
    async fn set_chat_list_window_anchor(core, sub_id: U64Text, sequence: U64Text, group_id_hex: String)
        -> Result<U64Text, CommandError>;

    async fn return_chat_list_window_to_top(core, sub_id: U64Text, sequence: U64Text) -> Result<U64Text, CommandError>;

    /// Every chat a query matches, in the order of the list, also those outside any window: for select-all and for searching
    /// in messages. While MDK still prepares the list it is read again, for about 16 seconds; then it fails with
    /// `ChatPresentationNotReady` rather than answer with a part.
    async fn chat_list_ids(core, scope_id: U64Text, query: ChatListViewQuery) -> Result<Vec<String>, OpenError>;

    /// What `text` finds in the list, by the chats' names and descriptions, their people's names and their messages: the
    /// windows to open of the chats and of the groups that were left. Nothing for blank text.
    async fn search_chats(core, scope_id: U64Text, text: String) -> Result<ChatSearchFound, OpenError>;

    /// Those of `groupIds` that still match, in their order and once each. Call it right before acting on several chats.
    async fn revalidate_chat_list_ids(core, scope_id: U64Text, query: ChatListViewQuery, group_ids: Vec<String>)
        -> Result<Vec<String>, OpenError>;

    /// One chat as the list draws it, in whichever view it is. None when the account has no such chat.
    async fn presented_chat_list_row(core, scope_id: U64Text, group_id_hex: String)
        -> Result<Option<PresentedChatRow>, OpenError>;

    /// Pins a chat at the top of the pinned ones, or unpins it. An archived chat cannot be pinned (`InvalidChatPin`).
    async fn set_chat_pinned(core, scope_id: U64Text, group_id_hex: String, pinned: bool)
        -> Result<ChatPinState, OpenError>;

    /// Replaces the order of the pinned chats. It has to name each of them once (`InvalidChatPin`).
    async fn set_pinned_chat_order(core, scope_id: U64Text, ordered_group_ids: Vec<String>)
        -> Result<ChatPinState, OpenError>;

    async fn chat_notification_settings(core, scope_id: U64Text, group_id_hex: String)
        -> Result<ChatNotificationSettings, OpenError>;

    /// Mutes a chat for a while, from now by the core's clock, or until it is unmuted.
    async fn set_chat_muted(core, scope_id: U64Text, group_id_hex: String, duration: MuteDuration)
        -> Result<ChatNotificationSettings, OpenError>;

    async fn clear_chat_muted(core, scope_id: U64Text, group_id_hex: String)
        -> Result<ChatNotificationSettings, OpenError>;

    /// Read, from a chat's row: its newest message is read, which reads all before it and clears the user's own mark, or
    /// only that mark when it has no message. None when there is no such chat or nothing to mark.
    async fn mark_chat_read(core, scope_id: U64Text, group_id_hex: String) -> Result<Option<ChatListRow>, OpenError>;

    /// Sets or clears the user's own unread mark. What was read stays read.
    async fn set_chat_manually_unread(core, scope_id: U64Text, group_id_hex: String, manually_unread: bool)
        -> Result<Option<ChatListRow>, OpenError>;

    /// The first time a chat is opened: what is there already counts as read, what comes later as unread.
    async fn initialize_chat_read_state(core, scope_id: U64Text, group_id_hex: String)
        -> Result<Option<ChatListRow>, OpenError>;

    /// Archives a chat, which also unpins it, or brings it back.
    async fn set_group_archived(core, scope_id: U64Text, group_id_hex: String, archived: bool) -> Result<(), OpenError>;
}

pub async fn open_chat_list_window(
    core: &Core,
    scope_id: U64Text,
    query: ChatListViewQuery,
    initial_rows: Option<u32>,
    channel: Sink<ChatListWindowUpdate>,
) -> Result<OpenedSubscription<ChatListWindowUpdate>, OpenError> {
    let query = marmot_app::ChatListViewQuery::try_from(query)?;
    let opening = WindowOpening::new(core, scope_id)?;
    let rows = initial_rows.map(|rows| rows as usize);
    let open = opening.open(query, rows);
    let source = until_scope_closes(&opening.scope, open).await??;
    let snapshot = source.snapshot.clone();
    let commands = source.window_handle();
    opening
        .follow(core, scope_id, source, snapshot, commands, channel)
        .await
}

pub async fn open_chats_window(
    core: &Core,
    scope_id: U64Text,
    shown: ChatsShown,
    initial_rows: Option<u32>,
    channel: Sink<ChatListWindowUpdate>,
) -> Result<OpenedSubscription<ChatListWindowUpdate>, OpenError> {
    let Shown {
        chats,
        left,
        archived,
    } = shown.windows();
    let Some(left) = left else {
        // Without left groups it is a window of the chats; without either, of none.
        let none = || ChatListViewQuery {
            view: ChatListView::Chats,
            filter: vec![ChatListFilterNode::GroupIds { group_ids: vec![] }],
        };
        let chats = chats.unwrap_or_else(none);
        return open_chat_list_window(core, scope_id, chats, initial_rows, channel).await;
    };
    let left = marmot_app::ChatListViewQuery::try_from(left)?;
    let chats = chats
        .map(marmot_app::ChatListViewQuery::try_from)
        .transpose()?;
    let opening = WindowOpening::new(core, scope_id)?;
    let rows = initial_rows.map(|rows| rows as usize);
    let both = async {
        let chats = async {
            match chats {
                Some(chats) => opening.open(chats, rows).await.map(Some),
                None => Ok(None),
            }
        };
        tokio::try_join!(chats, opening.open(left, rows))
    };
    let (chats, left) = until_scope_closes(&opening.scope, both).await??;
    let side = |source: RuntimeChatListWindowSubscription| {
        let (snapshot, commands) = (source.snapshot.clone(), source.window_handle());
        (source, snapshot, commands)
    };
    let (source, snapshot, commands) = WithLeft::new(chats.map(side), side(left), archived);
    opening
        .follow(core, scope_id, source, snapshot, commands, channel)
        .await
}

pub async fn open_first_days(
    core: &Core,
    scope_id: U64Text,
    channel: Sink<FirstDays>,
) -> Result<OpenedSubscription<FirstDays>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let account = scope.account();
    let (account_ref, account_hex) = (account.account_ref.clone(), account.account_id_hex.clone());
    // Followed before anything is read, so that no change falls between.
    let invite_changes = core.invite_changes().follow();
    let lease = core.runtime().lease()?;
    let open = |view: ChatListView| {
        let (runtime, account) = (&lease.runtime, &account_ref);
        async move {
            let query = ChatListViewQuery {
                view,
                filter: Vec::new(),
            };
            let query = marmot_app::ChatListViewQuery::try_from(query)?;
            let rows = Some(first_days::COUNTED_ROWS);
            let window = runtime.open_chat_list_window(account, query, rows).await?;
            let snapshot = window.snapshot.clone();
            Ok::<_, OpenError>((window, snapshot))
        }
    };
    let both = async { tokio::try_join!(open(ChatListView::Chats), open(ChatListView::Archived)) };
    let (chats, archived) = until_scope_closes(&scope, both).await??;
    drop(lease);
    let (counting, counted_for) = (core.clone(), account_hex.clone());
    let (reading, read_for) = (core.clone(), account_hex.clone());
    let reads = Reads {
        // A row named "Note to self" is the note only when its members say so: they are read first.
        others: Arc::new(move |rows| {
            let (core, account) = (counting.clone(), counted_for.clone());
            Box::pin(async move {
                settle_notes(&core, scope_id, &account, rows.clone()).await;
                let known = core.notes_to_self();
                first_days::others(&rows, |id, name| known.is(&account, id, name))
            })
        }),
        // None when they cannot be read: the card then brings people, which is never wrong.
        invites: Arc::new(move || {
            let (core, account) = (reading.clone(), read_for.clone());
            Box::pin(async move {
                let Ok(store) = invites::store(core.runtime()) else {
                    return Vec::new();
                };
                let now = invites::now_secs();
                let records = store.list(&account).into_iter();
                records
                    .map(|record| Invite::new(record, &account, now))
                    .collect()
            })
        }),
        now: Arc::new(crate::backup::now_ms),
    };
    let (source, first) =
        FirstDaysSource::new(chats, archived, invite_changes, account_hex, reads).await;
    core.registry().open(
        ticket,
        Opening {
            snapshot: first,
            source,
            commands: (),
            convert: |days| days,
            sink: channel,
        },
    )
}

/// What every window of the chat list is opened with.
struct WindowOpening {
    scope: Arc<AccountScope>,
    account: String,
    ticket: OpenTicket,
    name_changes: broadcast::Receiver<String>,
    lease: RuntimeLease<OpenRuntime>,
}

impl WindowOpening {
    fn new(core: &Core, scope_id: U64Text) -> Result<Self, OpenError> {
        let scope = core.session().scope(scope_id.into())?;
        let account = scope.account().account_id_hex.clone();
        let ticket = core.registry().ticket(scope.id())?;
        // What the account calls people names its rows: followed before it is read, so that no change falls between.
        let name_changes = core.nickname_changes().follow();
        let lease = core.runtime().lease()?;
        Ok(Self {
            scope,
            account,
            ticket,
            name_changes,
            lease,
        })
    }

    async fn open(
        &self,
        query: marmot_app::ChatListViewQuery,
        rows: Option<usize>,
    ) -> Result<RuntimeChatListWindowSubscription, ChatListWindowError> {
        let account = &self.scope.account().account_ref;
        self.lease
            .runtime
            .open_chat_list_window(account, query, rows)
            .await
    }

    /// Sends the window's rows as the account is shown them, until it is closed.
    async fn follow<S, H>(
        self,
        core: &Core,
        scope_id: U64Text,
        source: S,
        snapshot: ChatListWindowSnapshot,
        commands: H,
        channel: Sink<ChatListWindowUpdate>,
    ) -> Result<OpenedSubscription<ChatListWindowUpdate>, OpenError>
    where
        S: SubscriptionSource<Item = ChatListWindowSnapshot>,
        H: Clone + Send + Sync + 'static,
    {
        let Self {
            scope,
            account,
            ticket,
            name_changes,
            lease,
        } = self;
        // The radio's messages lie over the rows (#1030).
        let radio = radio::scope::overlay(&scope, &lease);
        let folder = core.runtime().host().app_data().map(Path::to_path_buf);
        drop(lease);
        let names = WindowNames::new(nicknames::snapshot_of(core.runtime()).given_by(&account));
        let mut diff = ChatListDiff::default();
        // A row named "Note to self" is sent marked (#395): its members are read first.
        settle_notes(core, scope_id, &account, notes::names(&snapshot)).await;
        let mut replay = Replay::new(snapshot.clone());
        let settling = core.clone();
        let reader = account.clone();
        let source = Settled::new(source, move |rows| {
            let (core, account) = (settling.clone(), reader.clone());
            async move { settle_notes(&core, scope_id, &account, rows).await }
        });
        // The people its rows cannot name have their profiles fetched, as they are shown (#971).
        warmup::warm(core, &snapshot.rows);
        let source = Warming::new(source, core.clone());
        let source = RadioFed::new(source, Some(radio.updates()), None);
        let source = Renaming::new(source, name_changes, &account, folder, names.clone());
        let known = std::sync::Arc::clone(core.notes_to_self());
        core.registry().open(
            ticket,
            Opening {
                snapshot: Fed::Native(snapshot),
                commands,
                source,
                convert: move |item| {
                    let note = |id: &str, name: &str| known.is(&account, id, name);
                    let names = RowNames::new(&account, names.get().clone());
                    diff.update_with(replay.take(item), &radio.chats(), &note, &names)
                },
                sink: channel,
            },
        )
    }
}

pub async fn page_chat_list_window(
    core: &Core,
    sub_id: U64Text,
    sequence: U64Text,
    direction: ChatListPageDirection,
    count: u32,
) -> Result<U64Text, CommandError> {
    let command = WindowCommand::Page(sequence.0, direction.into(), count as usize);
    run_window_command(core.registry(), sub_id, command).await
}

pub async fn set_chat_list_window_anchor(
    core: &Core,
    sub_id: U64Text,
    sequence: U64Text,
    group_id_hex: String,
) -> Result<U64Text, CommandError> {
    let command = WindowCommand::Anchor(sequence.0, group_id_hex);
    run_window_command(core.registry(), sub_id, command).await
}

pub async fn return_chat_list_window_to_top(
    core: &Core,
    sub_id: U64Text,
    sequence: U64Text,
) -> Result<U64Text, CommandError> {
    run_window_command(core.registry(), sub_id, WindowCommand::Top(sequence.0)).await
}

pub async fn chat_list_ids(
    core: &Core,
    scope_id: U64Text,
    query: ChatListViewQuery,
) -> Result<Vec<String>, OpenError> {
    until_ready(|| read_chat_list_ids(core, scope_id, query.clone())).await
}

pub async fn search_chats(
    core: &Core,
    scope_id: U64Text,
    text: String,
) -> Result<ChatSearchFound, OpenError> {
    let (Some(chats), Some(left)) = (
        search_query(&text, ChatListView::Chats),
        search_query(&text, ChatListView::Left),
    ) else {
        return Ok(ChatSearchFound::NOTHING);
    };
    let (chats, left) = tokio::try_join!(
        chat_list_ids(core, scope_id, chats),
        chat_list_ids(core, scope_id, left)
    )?;
    Ok(ChatSearchFound::of(chats, left))
}

async fn read_chat_list_ids(
    core: &Core,
    scope_id: U64Text,
    query: ChatListViewQuery,
) -> Result<Vec<String>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let query = marmot_app::ChatListViewQuery::try_from(query)?;
    let lease = core.runtime().lease()?;
    Ok(lease
        .runtime
        .chat_list_ids(&scope.account().account_ref, query)
        .await?)
}

pub async fn revalidate_chat_list_ids(
    core: &Core,
    scope_id: U64Text,
    query: ChatListViewQuery,
    group_ids: Vec<String>,
) -> Result<Vec<String>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let query = marmot_app::ChatListViewQuery::try_from(query)?;
    let lease = core.runtime().lease()?;
    Ok(lease
        .runtime
        .revalidate_chat_list_ids(&scope.account().account_ref, query, group_ids)
        .await?)
}

pub async fn presented_chat_list_row(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Option<PresentedChatRow>, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let group_id_hex = normalized(&group_id_hex)?;
    let lease = core.runtime().lease()?;
    let row = lease
        .runtime
        .presented_chat_list_row(&scope.account().account_ref, &group_id_hex)
        .await?;
    let overlay = radio::scope::overlay(&scope, &lease).chat(&group_id_hex);
    drop(lease);
    let Some(row) = row else { return Ok(None) };
    let account = &scope.account().account_id_hex;
    let name = (row.row.group_id_hex.clone(), row.row.group_name.clone());
    settle_notes(core, scope_id, account, vec![name]).await;
    let last = row.row.last_message.as_ref();
    let row_radio = RowRadio::new(
        &overlay,
        last.map(|last| (last.message_id_hex.as_str(), last.timeline_at)),
        row.row.last_read_timeline_at,
    );
    let note = core
        .notes_to_self()
        .is(account, &row.row.group_id_hex, &row.row.group_name);
    let names = RowNames::new(
        account,
        nicknames::snapshot_of(core.runtime()).given_by(account),
    );
    Ok(Some(PresentedChatRow::shown(row, &row_radio, note, &names)))
}

/// Reads the members of the rows named "Note to self" (their ids and stored names) that are not known yet. What cannot
/// be read now is read again with the next state.
pub(crate) async fn settle_notes(
    core: &Core,
    scope_id: U64Text,
    account_hex: &str,
    rows: Vec<(String, String)>,
) {
    let known = core.notes_to_self();
    let ids = known.unknown(
        account_hex,
        rows.iter().map(|(id, name)| (id.as_str(), name.as_str())),
    );
    for page in ids.chunks(marmot_app::MAX_GROUP_MEMBER_IDS_PAGE_SIZE) {
        let Ok(groups) = groups::group_member_ids_page(core, scope_id, page.to_vec()).await else {
            return;
        };
        for group in groups {
            let note =
                is_note_to_self(notes::NOTE_TO_SELF_NAME, &group.member_ids_hex, account_hex);
            known.learn(account_hex, &group.group_id_hex, note);
        }
    }
}

pub async fn set_chat_pinned(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    pinned: bool,
) -> Result<ChatPinState, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let state = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.set_chat_pinned(account, &group_id_hex, pinned),
    )
    .await?;
    Ok(state.into())
}

pub async fn set_pinned_chat_order(
    core: &Core,
    scope_id: U64Text,
    ordered_group_ids: Vec<String>,
) -> Result<ChatPinState, OpenError> {
    let ordered_group_ids = ordered_group_ids
        .iter()
        .map(|id| normalized(id))
        .collect::<Result<Vec<_>, _>>()?;
    let state = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.set_pinned_chat_order(account, ordered_group_ids),
    )
    .await?;
    Ok(state.into())
}

pub async fn chat_notification_settings(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<ChatNotificationSettings, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let lease = core.runtime().lease()?;
    let settings = local_with(lease, core.session(), scope_id, move |runtime, account| {
        runtime.chat_notification_settings(account, &group_id_hex)
    })
    .await?;
    Ok(settings.into())
}

pub async fn set_chat_muted(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    duration: MuteDuration,
) -> Result<ChatNotificationSettings, OpenError> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        });
    mute_chat_until(core, scope_id, group_id_hex, duration.until(now_ms)).await
}

/// Mutes a chat until `muted_until_ms`, or until it is unmuted.
pub(crate) async fn mute_chat_until(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    muted_until_ms: Option<i64>,
) -> Result<ChatNotificationSettings, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let settings = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.set_chat_muted(account, &group_id_hex, muted_until_ms),
    )
    .await?;
    Ok(settings.into())
}

pub async fn clear_chat_muted(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<ChatNotificationSettings, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let settings = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.clear_chat_muted(account, &group_id_hex),
    )
    .await?;
    Ok(settings.into())
}

pub async fn mark_chat_read(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Option<ChatListRow>, OpenError> {
    let Some(chat) = presented_chat_list_row(core, scope_id, group_id_hex.clone()).await? else {
        return Ok(None);
    };
    if let Some(last) = chat.row.last_message {
        return messages::mark_timeline_message_read(
            core,
            scope_id,
            group_id_hex,
            last.message_id_hex,
        )
        .await;
    }
    if chat.row.manually_marked_unread {
        return set_chat_manually_unread(core, scope_id, group_id_hex, false).await;
    }
    Ok(None)
}

pub async fn set_chat_manually_unread(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    manually_unread: bool,
) -> Result<Option<ChatListRow>, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let row = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| {
            runtime.set_chat_manually_unread(account, &group_id_hex, manually_unread)
        },
    )
    .await?;
    Ok(row.map(Into::into))
}

pub async fn initialize_chat_read_state(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<Option<ChatListRow>, OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let row = local(
        core.runtime(),
        core.session(),
        scope_id,
        move |runtime, account| runtime.initialize_chat_read_state(account, &group_id_hex),
    )
    .await?;
    Ok(row.map(Into::into))
}

pub async fn set_group_archived(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    archived: bool,
) -> Result<(), OpenError> {
    let group_id_hex = normalized(&group_id_hex)?;
    let lease = core.runtime().lease_for_user().await?;
    let scope = core.session().scope(scope_id.into())?;
    // Work the account's worker accepted is finished even when the page that asked for it is gone.
    lease
        .runtime
        .set_group_archived(&scope.account().account_ref, &group_id_hex, archived)
        .await?;
    Ok(())
}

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

/// Runs a window's command and sends the window it answers with over the channel, unless the stream was first.
/// What a window's command asks, with the sequence it names.
enum WindowCommand {
    Page(u64, marmot_app::ChatListPageDirection, usize),
    Anchor(u64, String),
    Top(u64),
}

/// Runs a command of a window of the chat list: one of MDK's, or one with the left groups among the chats.
async fn run_window_command(
    registry: &SubscriptionRegistry,
    sub_id: U64Text,
    command: WindowCommand,
) -> Result<U64Text, CommandError> {
    type Native = ChatListWindowHandle;
    let id = sub_id.into();
    if let Some(handle) = registry.handle::<Native, Fed<ChatListWindowSnapshot>>(id) {
        return run_on(handle, command).await;
    }
    let handle = registry
        .handle::<WithLeftHandle<Native>, Fed<ChatListWindowSnapshot>>(id)
        .ok_or(CommandError::ChatWindowClosed)?;
    run_on(handle, command).await
}

async fn run_on<W: NativeWindow>(
    handle: SubscriptionHandle<W, Fed<ChatListWindowSnapshot>>,
    command: WindowCommand,
) -> Result<U64Text, CommandError> {
    let window = handle.commands().clone();
    let answer = async move {
        match command {
            WindowCommand::Page(sequence, direction, count) => {
                window.page(sequence, direction, count).await
            }
            WindowCommand::Anchor(sequence, group_id_hex) => {
                window.set_visible_anchor(sequence, &group_id_hex).await
            }
            WindowCommand::Top(sequence) => window.return_to_top(sequence).await,
        }
    };
    let snapshot = handle
        .until_closed(answer)
        .await
        .ok_or(CommandError::ChatWindowClosed)??;
    let sequence = U64Text(snapshot.sequence);
    handle.publish(Fed::Native(snapshot));
    Ok(sequence)
}

#[cfg(test)]
#[path = "chats_tests.rs"]
pub(crate) mod command_tests;
