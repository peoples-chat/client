// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/MessageForwarding.swift (MessageForwardPlan.make,
// forwardedAttachment), Features/Forwarding/MessageForwardViewModel.swift (send, MessageForwardUnavailableFiles),
// Models/MessengerModels.swift (contentMediaAttachments) and whitenoise-ios/whitenoise-ios/Conversation/
// ConversationViewModel.swift (forwardMessages: one chat after the other, so that one failing cancels none of the others)
//! What a forward sends, and sending it. The messages, as a window shows them, become a plan: every attachment of theirs
//! is kept here before anything goes, and those that cannot be had are named. The plan goes to each chat with a token for
//! each message there, the same each time it is sent.

use std::{
    collections::{HashMap, VecDeque},
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{ForwardedAttachment, MAX_FORWARDED_BYTES};
use crate::{
    ipc::{U64Text, redact},
    media::read::AttachmentLocalTarget,
};

/// iOS: the most messages one forward takes. Those after them are left out.
pub const MAX_FORWARD_COUNT: usize = 30;
/// iOS: the most chats one forward goes to.
pub const MAX_DESTINATION_COUNT: usize = 5;
/// How many prepared forwards an account keeps. One is sent while its sheet is open; one whose sheet closed meanwhile is
/// not asked for again.
const KEPT: usize = 8;

/// An attachment of a message to forward, as the window shows it.
#[derive(Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSourceMedia {
    pub attachment_index: u32,
    pub file_name: String,
    pub media_type: String,
    pub dim: Option<String>,
    pub thumbhash: Option<String>,
}
redact!(ForwardSourceMedia);

/// A message to forward, as the window shows it.
#[derive(Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSource {
    pub message_id_hex: String,
    /// None while MDK does not know the message: its attachments cannot be had.
    pub source_message_id_hex: Option<String>,
    pub text: String,
    /// All its attachments, in their order; `null` for one MDK rejected.
    pub media: Vec<Option<ForwardSourceMedia>>,
    /// The places in `media` of the pictures of custom emoji drawn in its text. They are not forwarded.
    pub emoji_pictures: Vec<u32>,
}
redact!(ForwardSource);

/// One message as it is sent again: its text, and the attachments that could be had, with the text as their caption.
#[derive(Clone, PartialEq, Eq)]
pub struct ForwardedMessage {
    pub text: String,
    pub attachments: Vec<ForwardedAttachment>,
}
redact!(ForwardedMessage);

/// A prepared forward.
#[derive(Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreparedForward {
    /// What `sendForward` sends.
    pub forward_id: U64Text,
    /// The names of the files that cannot be had, in their order; `null` for one without a name. Show them before anything
    /// is sent: they are never left out silently.
    pub unavailable: Vec<Option<String>>,
    /// Whether anything is left to send without them.
    pub sendable: bool,
}
redact!(PreparedForward);

/// How a forward went: the chats that have everything, and those that do not, each in the order they were given.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForwardResult {
    pub succeeded: Vec<String>,
    pub failed: Vec<String>,
}

/// An attachment of the chat a forward comes from.
pub trait Fetch: Sync {
    /// Its size once it is kept here, downloaded first if it is not; None when it cannot be had.
    fn kept(&self, target: AttachmentLocalTarget) -> impl Future<Output = Option<u64>> + Send;
}

/// Each message of `sources` that has something to send, its attachments kept here, and the names of the files that cannot
/// be had. One message carries 50 MiB at most: what is more is not available. A message whose text is blank and whose every
/// attachment cannot be had sends nothing; a caption whose files are all gone is sent as text.
pub async fn plan(
    sources: Vec<ForwardSource>,
    fetch: &impl Fetch,
) -> (Vec<ForwardedMessage>, Vec<Option<String>>) {
    let mut messages = Vec::new();
    let mut unavailable = Vec::new();
    for source in sources.into_iter().take(MAX_FORWARD_COUNT) {
        let mut attachments = Vec::new();
        let mut bytes = 0_u64;
        for (place, media) in source.media.into_iter().enumerate() {
            if source.emoji_pictures.contains(&(place as u32)) {
                continue;
            }
            let (Some(media), Some(source_message_id_hex)) =
                (media, source.source_message_id_hex.clone())
            else {
                unavailable.push(None);
                continue;
            };
            let target = AttachmentLocalTarget {
                message_id_hex: source.message_id_hex.clone(),
                source_message_id_hex,
                attachment_index: media.attachment_index,
            };
            match fetch.kept(target.clone()).await {
                Some(count) if count > 0 && bytes + count <= MAX_FORWARDED_BYTES => {
                    bytes += count;
                    attachments.push(ForwardedAttachment {
                        target,
                        file_name: media.file_name,
                        media_type: media.media_type,
                        dim: media.dim,
                        thumbhash: media.thumbhash,
                    });
                }
                _ => unavailable.push(Some(media.file_name)),
            }
        }
        let text = source.text.trim().to_owned();
        if !text.is_empty() || !attachments.is_empty() {
            messages.push(ForwardedMessage { text, attachments });
        }
    }
    (messages, unavailable)
}

/// The chats a forward goes to.
pub trait Sends: Sync {
    /// Whether the message went into `destination` with `token`: as text, or its attachments with the text as their
    /// caption.
    fn send(
        &self,
        destination: &str,
        message: &ForwardedMessage,
        token: &str,
    ) -> impl Future<Output = bool> + Send;
    /// Whether MDK took a message with `token` although its call failed, as when it was cut off.
    fn taken(&self, destination: &str, token: &str) -> impl Future<Output = bool> + Send;
}

/// A forward that was prepared: what it sends, from which chat, and the token of each message in each chat.
pub struct Prepared {
    pub source_group_id_hex: String,
    pub messages: Vec<ForwardedMessage>,
    tokens: Mutex<HashMap<(String, usize), String>>,
    make: fn() -> String,
}
redact!(Prepared);

impl Prepared {
    /// `make` makes a new token.
    pub fn new(
        source_group_id_hex: String,
        messages: Vec<ForwardedMessage>,
        make: fn() -> String,
    ) -> Self {
        Self {
            source_group_id_hex,
            messages,
            tokens: Mutex::default(),
            make,
        }
    }

    /// The token of message `index` in `destination`: the same while the forward is kept, so that what went is not sent
    /// twice when it is sent again.
    fn token(&self, destination: &str, index: usize) -> String {
        let mut tokens = self.tokens.lock().expect("the tokens");
        tokens
            .entry((destination.to_owned(), index))
            .or_insert_with(self.make)
            .clone()
    }

    /// Sends the messages to each chat, one after the other, in their order. A chat stops at its first failure; the others
    /// go on.
    pub async fn send(&self, destinations: &[String], sends: &impl Sends) -> ForwardResult {
        let mut result = ForwardResult::default();
        for destination in destinations {
            let mut went = true;
            for (index, message) in self.messages.iter().enumerate() {
                let token = self.token(destination, index);
                if sends.send(destination, message, &token).await
                    || sends.taken(destination, &token).await
                {
                    continue;
                }
                went = false;
                break;
            }
            let list = if went {
                &mut result.succeeded
            } else {
                &mut result.failed
            };
            list.push(destination.clone());
        }
        result
    }
}

/// The latest forwards, by their ids.
#[derive(Default)]
struct Kept {
    last: u64,
    list: VecDeque<(u64, Arc<Prepared>)>,
}

/// The forwards an account prepared, the latest few.
#[derive(Default)]
pub struct Forwards {
    kept: Mutex<Kept>,
}

impl Forwards {
    /// Keeps `prepared`, and answers with its id. The oldest is forgotten once there are more than a few.
    pub fn keep(&self, prepared: Prepared) -> u64 {
        let mut kept = self.kept.lock().expect("the forwards");
        kept.last += 1;
        let id = kept.last;
        kept.list.push_back((id, Arc::new(prepared)));
        while kept.list.len() > KEPT {
            kept.list.pop_front();
        }
        id
    }

    pub fn get(&self, id: u64) -> Option<Arc<Prepared>> {
        let kept = self.kept.lock().expect("the forwards");
        kept.list
            .iter()
            .find(|(one, _)| *one == id)
            .map(|(_, prepared)| Arc::clone(prepared))
    }
}

#[cfg(test)]
#[path = "plan_tests.rs"]
mod tests;
