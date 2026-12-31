// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/subscriptions/conversation_window.rs (commands,
// deadlines) and commands/conversation_window.rs (opening).
//! Conversation windows. See docs/conversation.md.

use std::{collections::BTreeMap, future::Future, path::Path, sync::Arc, time::Duration};

use marmot_app::{
    ConversationOpenQuery, ConversationWindowError, ConversationWindowHandle,
    ConversationWindowSnapshot,
};
use tokio::sync::oneshot;

use crate::{
    Core,
    chats::people::nicknames::{Nicknames, WindowNames},
    conversation::{
        ConversationCommands, ConversationDiff, OnItsWay,
        hidden::HiddenMessages,
        outgoing::{Outgoing, Uploading},
        read_marker::WindowPlaces,
        target_message,
        withheld::{WindowWithheld, Withheld, Withholding},
    },
    ids::group_id_from_hex,
    radio::{
        self,
        overlay::{Fed, RadioFed, Replay},
    },
    runtime::OpenRuntime,
    scope::AccountScope,
    subscriptions::{Opening, SubscriptionRegistry},
};
pub use crate::{
    api::Sink,
    conversation::{
        ConversationOpenTarget, ConversationPageDirection, ConversationWindowRevision,
        ConversationWindowUpdate,
    },
    error::CommandError,
    ipc::U64Text,
    subscriptions::{OpenError, OpenedSubscription},
};

const FIRST_ROWS: u32 = 50;
const DEFAULT_TIMEOUT_MS: u32 = 30_000;

crate::api! { $ conversation as conversation_api;
    /// Opens a live window over a conversation: 1 to 200 messages, or null for 50. It marks nothing as read. Its first state
    /// is the local one, without the group's live state.
    async fn open_conversation_window(core, scope_id: U64Text, group_id_hex: String, target: ConversationOpenTarget,
        initial_rows: Option<u32>, timeout_ms: u32, channel: Sink<ConversationWindowUpdate>)
        -> Result<OpenedSubscription<ConversationWindowUpdate>, OpenError>;

    /// Adds 1 to 200 messages on one side of the window, which keeps 200 at most. They come over the channel; the answer is
    /// the revision they come with. A full window can stay as it is: say first which message is visible.
    async fn page_conversation_window(core, sub_id: U64Text, revision: ConversationWindowRevision,
        direction: ConversationPageDirection, count: u32, timeout_ms: u32)
        -> Result<ConversationWindowRevision, CommandError>;

    /// Says which message the user is looking at. It has to be in the window. It marks nothing as read.
    async fn set_conversation_window_anchor(core, sub_id: U64Text, revision: ConversationWindowRevision,
        message_id_hex: String, timeout_ms: u32) -> Result<ConversationWindowRevision, CommandError>;

    /// Follows new messages again. The window keeps its size.
    async fn return_conversation_window_to_latest(core, sub_id: U64Text, revision: ConversationWindowRevision,
        timeout_ms: u32) -> Result<ConversationWindowRevision, CommandError>;

    /// Moves the window to a message, or refuses and stays when it is no longer there.
    async fn jump_conversation_window_to_message(core, sub_id: U64Text, revision: ConversationWindowRevision,
        message_id_hex: String, timeout_ms: u32) -> Result<ConversationWindowRevision, CommandError>;
}

pub async fn open_conversation_window(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target: ConversationOpenTarget,
    initial_rows: Option<u32>,
    timeout_ms: u32,
    channel: Sink<ConversationWindowUpdate>,
) -> Result<OpenedSubscription<ConversationWindowUpdate>, OpenError> {
    let (runtime, registry) = (core.runtime(), core.registry());
    let scope = core.session().scope(scope_id.into())?;
    let group = group_id_from_hex(&group_id_hex)?;
    let chat = hex::encode(group.as_slice());
    // What the account does not see of the chat, followed while the window is open: the people it blocked, and what it
    // deleted for itself. Followed before it is read, so that no change falls between.
    let hidden_changes = core.hidden_changes().follow();
    let name_changes = core.nickname_changes().follow();
    let owner = scope.account().account_id_hex.clone();
    let folder = runtime.host().app_data().map(Path::to_path_buf);
    let (blocks, withheld) = {
        let (owner, folder, chat) = (owner.clone(), folder.clone(), chat.clone());
        super::messages::local(runtime, &scope, move |open, account| {
            let blocks = open.runtime.subscribe_blocked_users(account)?;
            let hidden = folder.map_or_else(Default::default, |folder| {
                HiddenMessages::in_folder(&folder).of(&owner, &chat)
            });
            let blocked = blocks
                .snapshot
                .users
                .iter()
                .map(|user| user.public_key.clone());
            let withheld = Withheld::new(BTreeMap::from([(chat, hidden)]), blocked);
            Ok((blocks, withheld))
        })
        .await?
    };
    let withheld = WindowWithheld::new(withheld);
    let query = ConversationOpenQuery {
        target: target.try_into()?,
        limit: initial_rows.unwrap_or(FIRST_ROWS) as usize,
    };
    let ticket = registry.ticket(scope.id())?;
    let lease = runtime.lease()?;
    let source = Box::pin(until_scope_closes(
        &scope,
        deadline(
            timeout_ms,
            lease
                .runtime
                .open_conversation_window(&scope.account().account_ref, &group, query),
        ),
    ))
    .await??;
    // The radio's messages of the chat lie over MDK's rows (#1030).
    let radio = radio::scope::overlay(&scope, &lease);
    // And the account's media messages on their way, followed before they are read.
    let outbox_changes = scope.outbox().follow();
    let outbox = super::media_write::outbox_of(core, &scope, &OpenRuntime::clone(&lease));
    drop(lease);
    let uploads = scope.attachments().uploads.clone();
    let retries = scope.outbox().retries();
    let pending = scope.outbox().pending();
    let mut places = WindowPlaces::open(scope.read_marks().clone(), chat.clone());
    let uploading = Uploading::default();
    let mut diff = ConversationDiff::new(scope.drafts().clone(), owner.clone());
    let commands = ConversationCommands {
        window: source.window_handle(),
        generation: source.snapshot.revision.generation.clone(),
        radio: Some(radio.clone()),
    };
    let snapshot = source.snapshot.clone();
    let mut replay = Replay::new(snapshot.clone());
    // What the account calls people, read after it is followed, as what is withheld.
    let names = WindowNames::new(folder.as_deref().map_or_else(Default::default, |folder| {
        Nicknames::in_folder(folder).snapshot().given_by(&owner)
    }));
    let source = Withholding::new(
        RadioFed::new(source, Some(radio.updates()), Some(chat.clone())),
        blocks,
        hidden_changes,
        (owner, chat.clone()),
        folder,
        withheld.clone(),
    )
    .naming(name_changes, names.clone())
    .closing(diff.polls().follow())
    .outgoing(uploading.follow(outbox_changes, chat.clone()));
    registry.open(
        ticket,
        Opening {
            snapshot: Fed::Native(snapshot),
            commands,
            source,
            convert: move |item| {
                let outgoing: Vec<Outgoing> = outbox
                    .list(&chat)
                    .into_iter()
                    .map(|media| Outgoing {
                        progress: uploads
                            .progress(&media.id)
                            .and_then(|progress| progress.fraction),
                        media,
                    })
                    .collect();
                uploading.set(outgoing.iter().any(Outgoing::uploading));
                let mine = OnItsWay {
                    outgoing,
                    retries: Arc::clone(&retries),
                    pending: Arc::clone(&pending),
                };
                let update = diff.update_with(
                    replay.take(item),
                    &radio.chat(&chat),
                    &withheld.get(),
                    &names.get(),
                    &mine,
                );
                radio.shown(&chat, diff.neighbors().clone());
                places.shown(&update);
                update
            },
            sink: channel,
        },
    )
}

pub async fn page_conversation_window(
    core: &Core,
    sub_id: U64Text,
    revision: ConversationWindowRevision,
    direction: ConversationPageDirection,
    count: u32,
    timeout_ms: u32,
) -> Result<ConversationWindowRevision, CommandError> {
    let open = OpenWindow::find(core.registry(), sub_id, revision)?;
    let direction = direction.into();
    open.run(timeout_ms, |window, revision| async move {
        window.page(&revision, direction, count as usize).await
    })
    .await
}

pub async fn set_conversation_window_anchor(
    core: &Core,
    sub_id: U64Text,
    revision: ConversationWindowRevision,
    message_id_hex: String,
    timeout_ms: u32,
) -> Result<ConversationWindowRevision, CommandError> {
    let open = OpenWindow::find(core.registry(), sub_id, revision)?;
    let id = open.native_id(target_message(message_id_hex)?);
    open.run(timeout_ms, |window, revision| async move {
        window.set_visible_anchor(&revision, &id).await
    })
    .await
}

pub async fn return_conversation_window_to_latest(
    core: &Core,
    sub_id: U64Text,
    revision: ConversationWindowRevision,
    timeout_ms: u32,
) -> Result<ConversationWindowRevision, CommandError> {
    let open = OpenWindow::find(core.registry(), sub_id, revision)?;
    open.run(timeout_ms, |window, revision| async move {
        window.return_to_latest(&revision).await
    })
    .await
}

pub async fn jump_conversation_window_to_message(
    core: &Core,
    sub_id: U64Text,
    revision: ConversationWindowRevision,
    message_id_hex: String,
    timeout_ms: u32,
) -> Result<ConversationWindowRevision, CommandError> {
    let open = OpenWindow::find(core.registry(), sub_id, revision)?;
    let id = open.native_id(target_message(message_id_hex)?);
    open.run(timeout_ms, |window, revision| async move {
        window.jump_to_message(&revision, &id).await
    })
    .await
}

/// Zero is 30 seconds. MDK finishes a command it accepted also after that: its result comes over the channel.
pub async fn deadline<T>(
    timeout_ms: u32,
    work: impl Future<Output = Result<T, ConversationWindowError>>,
) -> Result<T, CommandError> {
    let timeout_ms = if timeout_ms == 0 {
        DEFAULT_TIMEOUT_MS
    } else {
        timeout_ms
    };
    tokio::time::timeout(Duration::from_millis(timeout_ms.into()), work)
        .await
        .map_err(|_| CommandError::ConversationWindowTimedOut)?
        .map_err(Into::into)
}

/// An open window, and the state of it that a command is for.
pub struct OpenWindow {
    handle: crate::subscriptions::SubscriptionHandle<
        ConversationCommands,
        Fed<ConversationWindowSnapshot>,
    >,
    revision: marmot_app::ConversationWindowRevision,
}

impl OpenWindow {
    fn native_id(&self, id: String) -> String {
        self.handle.commands().native_id(id)
    }

    pub fn find(
        registry: &SubscriptionRegistry,
        sub_id: U64Text,
        revision: ConversationWindowRevision,
    ) -> Result<Self, CommandError> {
        let handle = registry
            .handle::<ConversationCommands, Fed<ConversationWindowSnapshot>>(sub_id.into())
            .ok_or(CommandError::ConversationWindowClosed)?;
        let revision = handle.commands().revision(revision)?;
        Ok(Self { handle, revision })
    }

    /// Runs a command and sends the window it answers with over the channel, unless the stream was first.
    pub async fn run<F>(
        self,
        timeout_ms: u32,
        command: impl FnOnce(ConversationWindowHandle, marmot_app::ConversationWindowRevision) -> F,
    ) -> Result<ConversationWindowRevision, CommandError>
    where
        F: Future<Output = Result<ConversationWindowSnapshot, ConversationWindowError>>,
    {
        let work = command(self.handle.commands().window.clone(), self.revision);
        let snapshot = self
            .handle
            .until_closed(deadline(timeout_ms, work))
            .await
            .ok_or(CommandError::ConversationWindowClosed)??;
        let revision = snapshot.revision.clone().into();
        self.handle.publish(Fed::Native(snapshot));
        Ok(revision)
    }
}

/// Opening a window waits for MDK to prepare its rows, which nobody needs once the account was switched.
pub async fn until_scope_closes<T>(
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

#[cfg(test)]
#[path = "conversation_tests.rs"]
pub(crate) mod command_tests;
