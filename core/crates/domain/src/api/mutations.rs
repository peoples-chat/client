// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/commands/message.rs (edits, deletions, reactions,
// expiry), timeline.rs (reactions, edit history, pages) and group.rs (the timer).
//! Edits, deletions, reactions and disappearing messages. Every command names the scope it is for, as those in messages.rs
//! do. An edit, a deletion for everyone and a reaction show in the windows of the chat from when they are asked for until
//! MDK's rows have them, and go when MDK refuses them (conversation/mutations/pending.rs). See docs/mutations.md.

use std::{collections::BTreeSet, path::Path, sync::Arc};

use tokio::sync::watch;

use super::messages::{for_user, local, message_id};
use crate::{
    Core,
    conversation::{
        hidden::HiddenMessages,
        mutations::{
            pending::{ReactionOperation, own_emojis_of},
            reactors::{self, DetailsChanges},
        },
        timeline_record,
        withheld::{HiddenChange, Withheld},
    },
    error::CommandError,
    ids::group_id_from_hex,
    mutations::sweep,
};
pub use crate::{
    api::Sink,
    conversation::TimelineMessageRecord,
    conversation::mutations::reactors::{EmojiGroup, ReactionDetails},
    ipc::{TimelineMessageQuery, U64Text},
    messages::SendSummary,
    mutations::{
        RetentionSweepReport, SecureDeleteExpiredResult, TimelineEditHistoryPage, TimelinePage,
        TimelinePosition, TimelineUserReaction,
    },
    subscriptions::{OpenError, OpenedSubscription, Opening},
};

crate::api! { $ mutations as mutations_api;
    /// Replaces the text of an own message for everybody. `InvalidEditTarget`, and nothing is sent, when it is not an available
    /// chat message of this account.
    async fn edit_message(core, scope_id: U64Text, group_id_hex: String, target_message_id_hex: String, content: String)
        -> Result<SendSummary, OpenError>;

    /// Marks a message as deleted for the whole group. Not for a send that failed: that is discarded.
    async fn delete_message(core, scope_id: U64Text, group_id_hex: String, target_message_id_hex: String)
        -> Result<SendSummary, OpenError>;

    /// Deletes a message for this account, on this device only: nothing is published, and signing out keeps it so. The
    /// windows of the chat, its search and its gallery leave it out from then on.
    async fn hide_message(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<(), OpenError>;

    /// Adds a reaction: at most 64 characters, without control characters. None, and nothing is sent, while the same one
    /// or a taking back of the message's is on its way.
    async fn react_to_message(core, scope_id: U64Text, group_id_hex: String, target_message_id_hex: String,
        emoji: String) -> Result<Option<SendSummary>, OpenError>;

    /// Takes all of the account's reactions to a message back. None, and nothing is sent, while any reaction of the account
    /// to it is on its way. `ReactionNotFound` when this device knows none: the windows then show those MDK says there are.
    async fn unreact_from_message(core, scope_id: U64Text, group_id_hex: String, target_message_id_hex: String)
        -> Result<Option<SendSummary>, OpenError>;

    /// Takes the account's reactions with exactly this emoji back. `ReactionNotFound` when this device knows none: look at the
    /// message again, since other devices may not have caught up.
    async fn unreact_from_message_matching(core, scope_id: U64Text, group_id_hex: String, target_message_id_hex: String,
        emoji: String) -> Result<SendSummary, OpenError>;

    /// Tries again to publish what the group has pending, without a new message. `published` 0: nothing was pending, or it still
    /// fails.
    async fn retry_group_convergence(core, scope_id: U64Text, group_id_hex: String) -> Result<SendSummary, OpenError>;

    /// Everybody who reacted to a message, by emoji, with the account's reactions on their way: read when it is opened, and
    /// again when MDK says the chat changed, when the account's reactions on their way change, and when the runtime runs
    /// again. Opened again, it is read again.
    async fn open_reaction_details(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String,
        channel: Sink<ReactionDetails>) -> Result<OpenedSubscription<ReactionDetails>, OpenError>;

    /// Everybody who reacted, in order of time. None for a message that is gone, hidden, deleted or did not reach the group.
    async fn message_reactions(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<Vec<TimelineUserReaction>, OpenError>;

    /// The accepted versions of an edited message, 1 to 100 of them. For older ones, both `before` fields come from the first
    /// version there is.
    async fn message_edit_history(core, scope_id: U64Text, group_id_hex: String, target_message_id_hex: String,
        before_edited_at: Option<u32>, before_message_id_hex: Option<String>, limit: u32)
        -> Result<TimelineEditHistoryPage, OpenError>;

    /// Messages that were searched for, or a page of them: the last 50 that match, or as many as `limit` says, at most 200. For
    /// screens that are not a conversation; those open a window. Without what the account does not see: page on from
    /// `oldest`.
    async fn timeline_messages(core, scope_id: U64Text, query: TimelineMessageQuery) -> Result<TimelinePage, OpenError>;

    /// One message of a chat by its id, as `timelineMessages` gives it. None when it is gone, or when the account does not
    /// see it.
    async fn timeline_message(core, scope_id: U64Text, group_id_hex: String, message_id_hex: String)
        -> Result<Option<TimelineMessageRecord>, OpenError>;

    /// Sets how long messages are kept, in seconds; 0 turns it off. For everybody in the group, and only an admin can.
    async fn update_message_retention(core, scope_id: U64Text, group_id_hex: String, disappearing_message_secs: u32)
        -> Result<SendSummary, OpenError>;

    /// Wipes what expired in a group from this device.
    async fn secure_delete_expired(core, scope_id: U64Text, group_id_hex: String)
        -> Result<SecureDeleteExpiredResult, OpenError>;

    /// Wipes what expired in all the account's groups, as the app does every 30 seconds. What is unread or only just expired
    /// waits.
    async fn sweep_expired_retention(core, scope_id: U64Text) -> Result<RetentionSweepReport, OpenError>;
}

pub async fn edit_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    content: String,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let chat = hex::encode(group.as_slice());
    let pending = scope.outbox().pending();
    pending.edit(&chat, &target, content.clone());
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .edit_message(account, &group, &target, &content)
        .await;
    if sent.is_err() {
        pending.edit_refused(&chat, &target, &content);
    }
    Ok(sent?.into())
}

pub async fn delete_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let chat = hex::encode(group.as_slice());
    let pending = scope.outbox().pending();
    pending.deleting(&chat, &target, true);
    let account = &scope.account().account_ref;
    let sent = lease.runtime.delete_message(account, &group, &target).await;
    if sent.is_err() {
        pending.deleting(&chat, &target, false);
    }
    Ok(sent?.into())
}

pub async fn hide_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<(), OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let message = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let owner = scope.account().account_id_hex.clone();
    let not_kept = |details: String| CommandError::Runtime { details };
    let folder = core
        .runtime()
        .host()
        .app_data()
        .map(Path::to_path_buf)
        .ok_or_else(|| not_kept("nowhere to keep it".to_owned()))?;
    let change = HiddenChange {
        account_id_hex: owner.clone(),
        group_id_hex: group.clone(),
    };
    let hidden = tokio::task::spawn_blocking(move || {
        HiddenMessages::in_folder(&folder).hide(&owner, &group, &message)
    });
    hidden
        .await
        .map_err(|error| not_kept(error.to_string()))?
        .map_err(|error| not_kept(error.to_string()))?;
    core.hidden_changes().tell(change);
    Ok(())
}

pub async fn react_to_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    emoji: String,
) -> Result<Option<SendSummary>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let chat = hex::encode(group.as_slice());
    let pending = scope.outbox().pending();
    let Some(begun) = pending.begin_reaction(&chat, &target, ReactionOperation::Add(emoji.clone()))
    else {
        return Ok(None);
    };
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .react_to_message(account, &group, &target, &emoji)
        .await;
    pending.end_reaction(&chat, &target, &begun, sent.is_err());
    Ok(Some(sent?.into()))
}

pub async fn unreact_from_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
) -> Result<Option<SendSummary>, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let chat = hex::encode(group.as_slice());
    let pending = scope.outbox().pending();
    let Some(begun) = pending.begin_reaction(&chat, &target, ReactionOperation::RemoveAll) else {
        return Ok(None);
    };
    let account = &scope.account().account_ref;
    let sent = lease
        .runtime
        .unreact_from_message(account, &group, &target)
        .await
        .map_err(CommandError::from);
    let not_found = matches!(sent, Err(CommandError::ReactionNotFound));
    pending.end_reaction(&chat, &target, &begun, sent.is_err() && !not_found);
    if not_found {
        // Nothing to take back on this device: MDK says which the account has, and those show.
        let (owner, id) = (scope.account().account_id_hex.clone(), target.clone());
        let group = chat.clone();
        let read = local(core.runtime(), &scope, move |open, account| {
            open.runtime.message_reactions(account, &group, &id)
        })
        .await;
        if let Ok(read) = read {
            let own: BTreeSet<String> = own_emojis_of(&read, &owner);
            pending.reconciled(&chat, &target, &own);
        }
    }
    Ok(Some(sent?.into()))
}

pub async fn unreact_from_message_matching(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    emoji: String,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let target = message_id(target_message_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let sent = lease.runtime.unreact_from_message_matching(
        &scope.account().account_ref,
        &group,
        &target,
        Some(&emoji),
    );
    Ok(sent.await?.into())
}

pub async fn retry_group_convergence(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = lease.runtime.retry_group_convergence(account, &group);
    Ok(sent.await?.into())
}

pub async fn message_reactions(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<Vec<TimelineUserReaction>, OpenError> {
    let group = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let id = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let reactions = local(core.runtime(), &scope, move |open, account| {
        open.runtime.message_reactions(account, &group, &id)
    })
    .await?;
    Ok(reactions.into_iter().map(Into::into).collect())
}

pub async fn open_reaction_details(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
    channel: Sink<ReactionDetails>,
) -> Result<OpenedSubscription<ReactionDetails>, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let id = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let ticket = core.registry().ticket(scope.id())?;
    let (details, changes) = watch::channel(ReactionDetails::Loading);
    tokio::spawn(reactors::keep(
        core.weak(),
        Arc::downgrade(&scope),
        chat,
        id,
        details,
    ));
    core.registry().open(
        ticket,
        Opening {
            source: DetailsChanges(changes),
            snapshot: ReactionDetails::Loading,
            commands: (),
            convert: |details| details,
            sink: channel,
        },
    )
}

pub async fn message_edit_history(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    target_message_id_hex: String,
    before_edited_at: Option<u32>,
    before_message_id_hex: Option<String>,
    limit: u32,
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
    let scope = core.session().scope(scope_id.into())?;
    let page = local(core.runtime(), &scope, move |open, account| {
        open.runtime
            .message_edit_history(account, &group, &target, before, limit as usize)
    })
    .await?;
    Ok(page.into())
}

pub async fn timeline_messages(
    core: &Core,
    scope_id: U64Text,
    query: TimelineMessageQuery,
) -> Result<TimelinePage, OpenError> {
    let query = query.try_into()?;
    let scope = core.session().scope(scope_id.into())?;
    let owner = scope.account().account_id_hex.clone();
    let folder = core.runtime().host().app_data().map(Path::to_path_buf);
    let page = local(core.runtime(), &scope, move |open, account| {
        let page = open.runtime.timeline_messages_with_query(account, query)?;
        let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
        // Parsing the Markdown is work for this thread too.
        Ok(TimelinePage::withholding(page, &withheld, &owner))
    })
    .await?;
    Ok(page)
}

pub async fn timeline_message(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    message_id_hex: String,
) -> Result<Option<TimelineMessageRecord>, OpenError> {
    let chat = hex::encode(group_id_from_hex(&group_id_hex)?.as_slice());
    let id = message_id(message_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let owner = scope.account().account_id_hex.clone();
    let folder = core.runtime().host().app_data().map(Path::to_path_buf);
    let row = local(core.runtime(), &scope, move |open, account| {
        let Some(row) = open.runtime.timeline_message(account, &chat, &id)? else {
            return Ok(None);
        };
        let withheld = Withheld::read(&open.runtime, account, folder.as_deref(), &owner)?;
        let hidden = withheld.hides(&row.group_id_hex, &row.message_id_hex, &row.sender);
        Ok((!hidden).then(|| timeline_record(&row, Some(&owner))))
    })
    .await?;
    Ok(row)
}

pub async fn update_message_retention(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    disappearing_message_secs: u32,
) -> Result<SendSummary, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let sent = lease.runtime.update_message_retention(
        &scope.account().account_ref,
        &group,
        u64::from(disappearing_message_secs),
    );
    Ok(sent.await?.into())
}

pub async fn secure_delete_expired(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
) -> Result<SecureDeleteExpiredResult, OpenError> {
    let group = group_id_from_hex(&group_id_hex)?;
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let deleted = lease
        .runtime
        .secure_delete_expired_plaintext(account, &group);
    Ok(deleted.await?.into())
}

pub async fn sweep_expired_retention(
    core: &Core,
    scope_id: U64Text,
) -> Result<RetentionSweepReport, OpenError> {
    let lease = core.runtime().lease()?;
    let scope = core.session().scope(scope_id.into())?;
    let account = &scope.account().account_ref;
    let swept = lease
        .runtime
        .sweep_expired_retention(account, sweep::now_ms());
    Ok(swept.await?.into())
}
