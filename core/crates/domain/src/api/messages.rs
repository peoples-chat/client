// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/local_submissions.rs (sends),
// conversation_window.rs (drafts), message.rs (discarding a send) and chat_list.rs (what was read).
//! Sends, drafts and read state. Every command names the scope it is for, so one that comes after a switch of accounts is
//! refused instead of reaching the next account. See docs/messages.md.

use std::sync::Arc;

use marmot_app::AppError;

use crate::{
    Core,
    api::conversation::until_scope_closes,
    conversation::{
        Delivery,
        composer::{
            keeper::{Composer, ComposerChanges},
            mdk::{MdkDrafts, MdkText},
            text::{TextComposer, TextComposerChanges},
        },
        content::delivery,
        read_marker::{self, Marked},
    },
    ids::{group_id_from_hex, optional_message_id_hex},
    messages::{SendSummary, newest_second, retry::attempts},
    radio::{
        self,
        overlay::{ChatOverlay, RowRadio},
    },
    runtime::{
        AppRuntime, OpenRuntime, RuntimeError, RuntimeErrorCode, RuntimeLease, RuntimePhase,
    },
    scope::{AccountScope, SessionState},
    subscriptions::{Opening, SubscriptionId},
};
pub use crate::{
    api::Sink,
    chats::list::ChatListRow,
    conversation::{
        SelectedMessageDraft,
        composer::{
            keeper::{
                ComposerEdit, ComposerState, DraftChange,
                attach::{AttachmentRejection, StagingTile},
            },
            text::{TextComposerPurpose, TextComposerState},
        },
    },
    error::CommandError,
    ipc::U64Text,
    media::write::admission::RejectionReason,
    messages::{
        DiscardFailedSendResult, LocalSendAcceptance, LocalSendStatus, MessageDraftAttachmentInput,
        retry::RetryOutcome,
    },
    subscriptions::{OpenError, OpenedSubscription},
};

crate::api! { $ messages as messages_api;
    /// Sends text. Answers once the message is stored here; MDK publishes it by itself. `clientToken` has 1 to 128 bytes and is
    /// new for each message: the conversation shows the message with it, and the same call with the same token sends nothing
    /// again. MDK makes the tags of the people the text mentions. `tags` are others: at most 64, of 16 KiB together, and no
    /// `imeta`.
    async fn send_text_with_client_token(core, scope_id: U64Text, group_id_hex: String, text: String,
        tags: Vec<Vec<String>>, client_token: String) -> Result<LocalSendAcceptance, OpenError>;

    /// Edits a text or reply that was sent with a token, also before it is published. The edit has a token of its own. It does
    /// not inherit tags; MDK makes its `e` tag and those of the people mentioned.
    async fn edit_local_message_with_client_token(core, scope_id: U64Text, group_id_hex: String,
        original_client_token: String, content: String, tags: Vec<Vec<String>>, edit_client_token: String)
        -> Result<LocalSendAcceptance, OpenError>;

    /// How far a send got, also after a restart. None when this device knows no send with the token.
    async fn local_send_status(core, scope_id: U64Text, group_id_hex: String, client_token: String)
        -> Result<Option<LocalSendStatus>, OpenError>;

    /// Removes a send that failed from this device and publishes nothing. For a message whose `invalidationStatus` is
    /// `local_publish_failed`: nobody has it, so nobody is told that it was deleted.
    async fn discard_failed_send(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<DiscardFailedSendResult, OpenError>;

    /// Tries a message of the account's that relays refused again: up to six times, 2.5 seconds apart, until relays have
    /// it. Its row in the open windows is sending meanwhile, and sent once it was delivered. `unchanged` when it is tried
    /// already or did not fail.
    async fn retry_failed_send(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<RetryOutcome, OpenError>;

    /// A conversation's draft, without the bytes of its attachments. An empty one has a revision too, to save with.
    async fn selected_message_draft(core, scope_id: U64Text, group_id_hex: String)
        -> Result<SelectedMessageDraft, OpenError>;

    /// Saves a draft if `revision` is still the current one, and answers with the new one. Attachments it does not name stay.
    async fn save_message_draft_inputs_if_revision(core, scope_id: U64Text, revision: U64Text, content: String,
        reply_to_message_id_hex: Option<String>, media_attachments: Vec<MessageDraftAttachmentInput>)
        -> Result<SelectedMessageDraft, OpenError>;

    /// Removes a draft and its attachments if `revision` is still the current one.
    async fn clear_message_draft_if_revision(core, scope_id: U64Text, revision: U64Text)
        -> Result<SelectedMessageDraft, OpenError>;

    /// A chat's composer: what is written, the draft it is kept in, who can be mentioned, and each change of them. It
    /// outlives the screen: opened again it is the same one, and reads its draft and members again. Saving, conflicts,
    /// mentions and sending are the composer's (`conversation/composer/`); the page shows it and tells it each change.
    async fn open_composer(core, scope_id: U64Text, group_id_hex: String, channel: Sink<ComposerState>)
        -> Result<OpenedSubscription<ComposerState>, OpenError>;

    /// A change the page made to a composer. `sequence` grows with each change of the page; one older than a change the
    /// composer has is not taken. The draft is saved 250 ms after the last change.
    fn edit_composer(core, scope_id: U64Text, group_id_hex: String, sequence: U64Text, edit: ComposerEdit)
        -> Result<(), OpenError>;

    /// Sends what is written in a composer, with the draft's attachments when it has some, through the outbox: the composer
    /// is empty then. False when nothing was sent: the draft is not read yet, or nothing is written. `MessageTooLong` and
    /// nothing changes when the text, with the keys of who is mentioned, is too long. Refused otherwise, what was taken is
    /// in the composer again if nothing was written since. `sequence` is that of the page's next change, as for
    /// `editComposer`: the composer's state is sent with it from then on, so that one from before the Send is told apart.
    async fn send_composer(core, scope_id: U64Text, group_id_hex: String, sequence: U64Text) -> Result<bool, OpenError>;

    /// A composer of an answer in a thread or of a new text for one of the account's own messages: what is written, who is
    /// mentioned, by the members of the chat's composer, and the Send (`conversation/composer/text.rs`). An edit opens with
    /// its message's text, as the field shows it. Each one is new: it ends with the subscription.
    async fn open_text_composer(core, scope_id: U64Text, group_id_hex: String, purpose: TextComposerPurpose,
        channel: Sink<TextComposerState>) -> Result<OpenedSubscription<TextComposerState>, OpenError>;

    /// A change the page made to a text composer, as for `editComposer`. A reply is the message an answer goes to.
    fn edit_text_composer(core, sub_id: U64Text, sequence: U64Text, edit: ComposerEdit) -> Result<(), CommandError>;

    /// Sends what is written in a text composer: an answer in its thread, empty at once and given back when it is refused
    /// and nothing was written since; an edit, which keeps its text and answers once MDK took it. False when nothing was
    /// sent. `MessageTooLong` when the text with the keys of who is mentioned is too long. `sequence` as for `sendComposer`.
    async fn send_text_composer(core, sub_id: U64Text, sequence: U64Text) -> Result<bool, OpenError>;

    /// Sends a text another feature made (a place, a person) as an answer to the message the composer answers; what is
    /// written stays. False when it is blank or the draft is not read yet. `sequence` as for `sendComposer`.
    async fn send_prepared_text(core, scope_id: U64Text, group_id_hex: String, sequence: U64Text, text: String)
        -> Result<bool, OpenError>;

    /// Ends a composer's conflict: its text is saved over the other one, or the other one is shown.
    async fn resolve_composer_conflict(core, scope_id: U64Text, group_id_hex: String, keeps_own: bool)
        -> Result<(), OpenError>;

    /// Saves what is written in a composer now, as when the app goes to the background.
    async fn flush_composer(core, scope_id: U64Text, group_id_hex: String) -> Result<(), OpenError>;

    /// Begins a change of a draft's attachments: what is written is saved first, and nothing else changes the draft until
    /// `endDraftChange` with the lease. Answers with the draft to change.
    async fn begin_draft_change(core, scope_id: U64Text, group_id_hex: String) -> Result<DraftChange, OpenError>;

    /// Ends a change of a draft: the composer reads it again.
    async fn end_draft_change(core, scope_id: U64Text, group_id_hex: String, lease: U64Text)
        -> Result<(), OpenError>;

    /// The messages of a chat on the screen while the app is in front, none when it is not. The newest of them the chat's open
    /// window has, and that can be marked, is marked as read once the scrolling stops for 100 ms, unless it is not newer than
    /// what was read; as one's own message, once it is delivered. Without an open window of the chat, nothing is marked.
    async fn mark_seen(core, scope_id: U64Text, group_id_hex: String, message_ids_hex: Vec<String>)
        -> Result<(), OpenError>;

    /// Marks a message the user saw, and all before it, as read. One's own messages count too. None when MDK has no row for
    /// the chat.
    async fn mark_timeline_message_read(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<Option<ChatListRow>, OpenError>;
}

pub async fn send_text_with_client_token(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    text: String,
    tags: Vec<Vec<String>>,
    client_token: String,
) -> Result<LocalSendAcceptance, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn edit_local_message_with_client_token(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    original_client_token: String,
    content: String,
    tags: Vec<Vec<String>>,
    edit_client_token: String,
) -> Result<LocalSendAcceptance, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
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

pub async fn local_send_status(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    client_token: String,
) -> Result<Option<LocalSendStatus>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let status = local(core.runtime(), &scope, move |open, account| {
        open.runtime
            .local_send_status(account, &group, &client_token)
    })
    .await?;
    Ok(status.map(Into::into))
}

pub async fn discard_failed_send(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<DiscardFailedSendResult, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let id = message_id(message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let discarded = lease.runtime.discard_failed_send(account, &group, &id);
    Ok(discarded.await?.into())
}

pub async fn retry_failed_send(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<RetryOutcome, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let chat = hex::encode(group.as_slice());
    let id = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let own = scope.account().account_id_hex.clone();
    let status = || {
        let (scope, chat, id, own) = (scope.clone(), chat.clone(), id.clone(), own.clone());
        async move {
            let row = local(core.runtime(), &scope, move |open, account| {
                open.runtime.timeline_message(account, &chat, &id)
            })
            .await?;
            Ok(row.map(|row| delivery(&row, Some(&own))))
        }
    };
    match status().await? {
        Some(Delivery::Failed | Delivery::Sending) => {}
        Some(_) => return Ok(RetryOutcome::Unchanged),
        None => return Ok(RetryOutcome::Gone),
    }
    let retries = scope.outbox().retries();
    if !retries.begin(&chat, &id) {
        return Ok(RetryOutcome::Unchanged);
    }
    let converge = || {
        let group = group.clone();
        async move {
            let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
            let account = &scope.account().account_ref;
            let sent = lease
                .runtime
                .retry_group_convergence(account, &group)
                .await?;
            Ok(SendSummary::from(sent).published)
        }
    };
    let outcome = attempts(converge, status).await;
    retries.end(&chat, &id, matches!(outcome, Ok(RetryOutcome::Delivered)));
    outcome
}

pub async fn selected_message_draft(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<SelectedMessageDraft, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let scope = core.session().scope(scope_id.into())?;
    let draft = local(core.runtime(), &scope, move |open, account| {
        open.app.selected_message_draft(account, &group)
    })
    .await?;
    Ok(scope.drafts().selected(draft))
}

pub async fn save_message_draft_inputs_if_revision(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
    content: String,
    reply_to_message_id_hex: Option<String>,
    media_attachments: Vec<MessageDraftAttachmentInput>,
) -> Result<SelectedMessageDraft, OpenError> {
    let reply = optional_message_id_hex(reply_to_message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let revision = scope.drafts().get(revision)?;
    let draft = local(core.runtime(), &scope, move |open, account| {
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

pub async fn clear_message_draft_if_revision(
    core: &Core,
    scope_id: U64Text,
    revision: U64Text,
) -> Result<SelectedMessageDraft, OpenError> {
    let scope = core.session().scope(scope_id.into())?;
    let revision = scope.drafts().get(revision)?;
    let draft = local(core.runtime(), &scope, move |open, account| {
        open.app.clear_message_draft_if_revision(account, &revision)
    })
    .await?;
    Ok(scope.drafts().selected(draft))
}

/// The chat's composer in the scope.
pub(crate) fn composer_of(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: &str,
) -> Result<(Arc<Composer<MdkDrafts>>, bool), OpenError> {
    let chat = hex::encode(group_id_from_hex(group_id_hex)?.as_slice());
    let scope = core.session().scope(scope_id.into())?;
    Ok(scope.composers().of(core, &scope, &chat))
}

pub async fn open_composer(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    channel: Sink<ComposerState>,
) -> Result<OpenedSubscription<ComposerState>, OpenError> {
    let (composer, made) = composer_of(core, scope_id, &group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    if !made {
        composer.opened();
    }
    let mut changes = composer.follow();
    let snapshot = changes.borrow_and_update().clone();
    core.registry().open(
        ticket,
        Opening {
            source: ComposerChanges(changes),
            snapshot,
            commands: (),
            convert: |state| state,
            sink: channel,
        },
    )
}

pub fn edit_composer(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    sequence: U64Text,
    edit: ComposerEdit,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.edit(sequence.0, edit);
    Ok(())
}

pub async fn send_composer(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    sequence: U64Text,
) -> Result<bool, OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.send(sequence.0).await
}

pub async fn open_text_composer(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    purpose: TextComposerPurpose,
    channel: Sink<TextComposerState>,
) -> Result<OpenedSubscription<TextComposerState>, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let (members, _) = composer_of(core, scope_id, &group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let editing = matches!(purpose, TextComposerPurpose::Edit { .. });
    let composer = TextComposer::new(MdkText::new(core, &scope, chat, purpose), editing);
    let mut chat_state = members.follow();
    composer.set_members(chat_state.borrow_and_update().members.clone());
    composer.load().await;
    let mut changes = composer.follow();
    let snapshot = changes.borrow_and_update().clone();
    // The chat's members, while the composer is followed.
    let weak = Arc::downgrade(&composer);
    tokio::spawn(async move {
        loop {
            let Some(composer) = weak.upgrade() else {
                return;
            };
            tokio::select! {
                changed = chat_state.changed() => {
                    if changed.is_err() {
                        return;
                    }
                    composer.set_members(chat_state.borrow_and_update().members.clone());
                }
                () = composer.closed() => return,
            }
        }
    });
    core.registry().open(
        ticket,
        Opening {
            source: TextComposerChanges(changes),
            snapshot,
            commands: composer,
            convert: |state| state,
            sink: channel,
        },
    )
}

fn text_composer(core: &Core, sub_id: U64Text) -> Result<Arc<TextComposer<MdkText>>, CommandError> {
    core.registry()
        .handle::<Arc<TextComposer<MdkText>>, TextComposerState>(SubscriptionId::from(sub_id))
        .map(|handle| handle.commands().clone())
        .ok_or(CommandError::Runtime {
            details: "the composer is not open".to_owned(),
        })
}

pub fn edit_text_composer(
    core: &Core,
    sub_id: U64Text,
    sequence: U64Text,
    edit: ComposerEdit,
) -> Result<(), CommandError> {
    text_composer(core, sub_id)?.edit(sequence.0, edit);
    Ok(())
}

pub async fn send_text_composer(
    core: &Core,
    sub_id: U64Text,
    sequence: U64Text,
) -> Result<bool, OpenError> {
    text_composer(core, sub_id)?.send(sequence.0).await
}

pub async fn send_prepared_text(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    sequence: U64Text,
    text: String,
) -> Result<bool, OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.send_prepared(sequence.0, text).await
}

pub async fn resolve_composer_conflict(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    keeps_own: bool,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.resolve_conflict(keeps_own).await
}

pub async fn flush_composer(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.flush().await;
    Ok(())
}

pub async fn begin_draft_change(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<DraftChange, OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    let (lease, draft) = composer.begin_change().await?;
    Ok(DraftChange {
        lease: U64Text(lease),
        draft,
    })
}

pub async fn end_draft_change(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    lease: U64Text,
) -> Result<(), OpenError> {
    let (composer, _) = composer_of(core, scope_id, &group_id_hex)?;
    composer.end_change(lease.0).await;
    Ok(())
}

pub async fn mark_seen(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_ids_hex: Vec<String>,
) -> Result<(), OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let scope = core.session().scope(scope_id.into())?;
    let marks = scope.read_marks().clone();
    let ids = message_ids_hex
        .into_iter()
        .map(|id| id.to_ascii_lowercase())
        .collect();
    let start = marks.with(&chat, |marker, marking| {
        let start = marker.seen(ids) && !*marking;
        *marking |= start;
        start
    });
    if start {
        let core = core.clone();
        tokio::spawn(async move {
            let marking = read_marker::marking(
                &marks,
                &chat,
                |id| {
                    let (core, chat) = (core.clone(), chat.clone());
                    async move {
                        match mark_timeline_message_read(&core, scope_id, chat, id).await {
                            Ok(_) => Marked::Done,
                            Err(OpenError::Runtime(RuntimeError {
                                code: RuntimeErrorCode::RuntimeUnavailable,
                            })) => Marked::Unavailable,
                            Err(_) => Marked::Failed,
                        }
                    }
                },
                || running(core.runtime()),
            );
            // A mark of an account that is no longer active is not made.
            if until_scope_closes(&scope, marking).await.is_err() {
                marks.with(&chat, |_, marking| *marking = false);
            }
        });
    }
    Ok(())
}

/// Until the runtime runs.
async fn running(runtime: &AppRuntime) {
    let mut states = runtime.subscribe();
    while states.borrow_and_update().phase != RuntimePhase::Running {
        if states.changed().await.is_err() {
            return;
        }
    }
}

/// The message a command is about. A blank id is `InvalidHex` too.
pub async fn mark_timeline_message_read(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<Option<ChatListRow>, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let mut id = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let lease = core.runtime().lease()?;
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
    let row = local(core.runtime(), &scope, move |open, account| {
        open.runtime
            .mark_timeline_message_read(account, &group, &id)
    })
    .await?;
    let account = scope.account().account_ref.clone();
    let unread = row.as_ref().map(|row| row.has_unread);
    // The phone's notifications of what was read go.
    core.local_notifications()
        .after_read(account, read_group.clone(), read_id, unread);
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

/// What makes a message an answer to `reply_to`: an `e` and a `q` tag naming it, as MDK's own replies have them
/// (whitenoise-mac's MessageReplyTags.swift). None when it answers nothing.
pub fn reply_tags(reply_to: Option<String>) -> Result<Vec<Vec<String>>, CommandError> {
    Ok(crate::ids::optional_message_id_hex(reply_to)?
        .map(|id| vec![vec!["e".to_owned(), id.clone()], vec!["q".to_owned(), id]])
        .unwrap_or_default())
}

pub fn message_id(message_id_hex: String) -> Result<String, CommandError> {
    optional_message_id_hex(Some(message_id_hex))?.ok_or_else(|| CommandError::InvalidHex {
        details: "message id is required".to_owned(),
    })
}

/// A call of MDK's that reads or writes the database and waits for nothing else. It does not bring a suspended runtime
/// back: saving what is typed and marking what is seen can wait until the app is in front again.
pub async fn local<T: Send + 'static>(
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

/// For what the user asked for, which brings a suspended runtime back. The scope is asked for after that, which can take a
/// while: the account may have been switched since.
pub async fn for_user(
    runtime: &AppRuntime,
    session: &SessionState,
    scope_id: U64Text,
) -> Result<(RuntimeLease<OpenRuntime>, Arc<AccountScope>), OpenError> {
    let lease = runtime.lease_for_user().await?;
    let scope = session.scope(scope_id.into())?;
    Ok((lease, scope))
}
