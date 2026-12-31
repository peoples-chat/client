// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Forwarding/MessageForwardViewModel.swift (prepare, send,
// sendMedia) and whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (forwardDestinations, forwardMessages),
// over MDK v0.19.0's crates/marmot-uniffi/src/commands/local_submissions.rs (upload_media_with_client_token)
//! Forwarding: the chats a forward can go to, preparing one, and sending it. See docs/forward.md.

use std::collections::HashSet;

use super::{
    chats::{chat_list_ids, presented_chat_list_row},
    media_read::acquire_attachment,
    messages::{for_user, local_send_status, send_text_with_client_token},
    safety::get_blocked_users,
};
use crate::{
    Core,
    chats::list::{ChatListView, ChatListViewQuery},
    conversation::composer::keeper::attach::new_uuid,
    error::CommandError,
    forward::{
        self, caption_of,
        destinations::is_destination,
        plan::{self, Fetch, Prepared, Sends},
    },
    ids::group_id_from_hex,
    media::read::{AttachmentAcquisition, AttachmentDemand, AttachmentLocalTarget},
    messages::LocalSendStatus,
};
pub use crate::{
    chats::list::PresentedChatRow,
    forward::{
        ForwardedAttachment,
        plan::{ForwardResult, ForwardSource, ForwardSourceMedia, PreparedForward},
    },
    ipc::U64Text,
    messages::LocalSendAcceptance,
    subscriptions::OpenError,
};

crate::api! { $ forward as forward_api;
    /// The chats a forward can go to, in the order of the list: those where the user can write, the open one too, and no
    /// chat of two with somebody the user blocked. Fails as a whole.
    async fn forward_destinations(core, scope_id: U64Text) -> Result<Vec<PresentedChatRow>, OpenError>;
    /// Prepares a forward of `messages` of `groupIdHex`, as the window shows them, in their order: the first 30. Every
    /// attachment that is not kept here is downloaded first; what cannot be had, or makes a message carry more than 50 MiB,
    /// is named in `unavailable` and left out. Answers once every attachment is kept or cannot be had; nothing is sent.
    async fn prepare_forward(core, scope_id: U64Text, group_id_hex: String, messages: Vec<ForwardSource>)
        -> Result<PreparedForward, OpenError>;
    /// Sends a prepared forward to each of `destinations`, five at most, one after the other: text as text, attachments with
    /// the text as their caption, the bytes kept here encrypted again for that chat. A chat stops at its first failure; the
    /// others go on. Sent again, what already went into a chat is not sent twice. The forward is kept while the account is,
    /// unless the account prepared many after it (`invalidMediaReference`).
    async fn send_forward(core, scope_id: U64Text, forward_id: U64Text, destinations: Vec<String>)
        -> Result<ForwardResult, OpenError>;
}

fn refused(details: &str) -> CommandError {
    CommandError::InvalidMediaReference {
        details: details.to_owned(),
    }
}

pub async fn forward_destinations(
    core: &Core,
    scope_id: U64Text,
) -> Result<Vec<PresentedChatRow>, OpenError> {
    let query = ChatListViewQuery {
        view: ChatListView::Chats,
        filter: Vec::new(),
    };
    let ids = chat_list_ids(core, scope_id, query).await?;
    let blocked: HashSet<String> = get_blocked_users(core, scope_id)
        .await?
        .into_iter()
        .map(|user| user.public_key.to_lowercase())
        .collect();
    let mut chats = Vec::new();
    for id in ids {
        if let Some(chat) = presented_chat_list_row(core, scope_id, id).await?
            && is_destination(&chat, &blocked)
        {
            chats.push(chat);
        }
    }
    Ok(chats)
}

/// The attachments of the chat a forward comes from, downloaded when they are not kept here.
struct MdkFetch<'a> {
    core: &'a Core,
    scope_id: U64Text,
    group_id_hex: String,
}

impl Fetch for MdkFetch<'_> {
    async fn kept(&self, target: AttachmentLocalTarget) -> Option<u64> {
        let (core, scope_id, group) = (self.core, self.scope_id, self.group_id_hex.clone());
        let demand = Some(AttachmentDemand::Explicit);
        match acquire_attachment(core, scope_id, group, target, demand, None).await {
            Ok(AttachmentAcquisition::Kept { byte_count, .. }) => Some(byte_count),
            _ => None,
        }
    }
}

pub async fn prepare_forward(
    core: &Core,
    scope_id: U64Text,
    group_id_hex: String,
    messages: Vec<ForwardSource>,
) -> Result<PreparedForward, OpenError> {
    group_id_from_hex(&group_id_hex)?;
    let scope = core.session().scope(scope_id.into())?;
    let fetch = MdkFetch {
        core,
        scope_id,
        group_id_hex: group_id_hex.clone(),
    };
    let (messages, unavailable) = plan::plan(messages, &fetch).await;
    let sendable = !messages.is_empty();
    let prepared = Prepared::new(group_id_hex, messages, new_uuid);
    let forward_id = scope.forwards().keep(prepared);
    Ok(PreparedForward {
        forward_id: U64Text(forward_id),
        unavailable,
        sendable,
    })
}

/// The chats of the account, as MDK sends into them.
struct MdkSends<'a> {
    core: &'a Core,
    scope_id: U64Text,
    source: &'a str,
}

impl Sends for MdkSends<'_> {
    async fn send(&self, destination: &str, message: &plan::ForwardedMessage, token: &str) -> bool {
        let (core, scope_id, token) = (self.core, self.scope_id, token.to_owned());
        let destination = destination.to_owned();
        if message.attachments.is_empty() {
            let text = message.text.clone();
            send_text_with_client_token(core, scope_id, destination, text, Vec::new(), token)
                .await
                .is_ok()
        } else {
            let attachments = message.attachments.clone();
            let caption = caption_of(Some(message.text.clone()));
            let source = self.source.to_owned();
            forward_attachments(
                core,
                scope_id,
                source,
                attachments,
                destination,
                caption,
                token,
            )
            .await
            .is_ok()
        }
    }

    async fn taken(&self, destination: &str, token: &str) -> bool {
        let status = local_send_status(
            self.core,
            self.scope_id,
            destination.to_owned(),
            token.to_owned(),
        );
        matches!(status.await, Ok(Some(status)) if !matches!(status, LocalSendStatus::Rejected))
    }
}

pub async fn send_forward(
    core: &Core,
    scope_id: U64Text,
    forward_id: U64Text,
    destinations: Vec<String>,
) -> Result<ForwardResult, OpenError> {
    if destinations.len() > plan::MAX_DESTINATION_COUNT {
        return Err(refused("too many chats to forward to").into());
    }
    for destination in &destinations {
        group_id_from_hex(destination)?;
    }
    let scope = core.session().scope(scope_id.into())?;
    let prepared = scope
        .forwards()
        .get(forward_id.0)
        .ok_or_else(|| refused("the forward is no longer prepared"))?;
    let sends = MdkSends {
        core,
        scope_id,
        source: &prepared.source_group_id_hex,
    };
    Ok(prepared.send(&destinations, &sends).await)
}

/// Sends attachments of a message of `source_group_id_hex` into `destination_group_id_hex` as one new message, with `caption`
/// under them: the bytes kept on this device, encrypted again for that chat. 1 to 10 attachments, 50 MiB together. One that
/// is not kept here is refused (`invalidMediaReference`), and nothing is sent. MDK refuses a `client_token` it took before
/// (`runtime`). Answers once MDK stored the message.
pub async fn forward_attachments(
    core: &Core,
    scope_id: U64Text,
    source_group_id_hex: String,
    attachments: Vec<ForwardedAttachment>,
    destination_group_id_hex: String,
    caption: Option<String>,
    client_token: String,
) -> Result<LocalSendAcceptance, OpenError> {
    let source = group_id_from_hex(&source_group_id_hex)?;
    let destination = group_id_from_hex(&destination_group_id_hex)?;
    forward::check_count(&attachments)?;
    let (lease, scope) = for_user(core.runtime(), core.session(), scope_id).await?;
    let account = &scope.account().account_ref;
    let sent = forward::forward(
        &lease.runtime,
        account,
        &source,
        &destination,
        attachments,
        caption,
        client_token,
    );
    Ok(sent.await?)
}
