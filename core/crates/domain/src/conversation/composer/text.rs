// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (EditSession, beginEdit,
// editSubmissionEnabled, the Send tap while editing) and whitenoise-linux/app/threads.odin (the send of a thread message)
//! A composer of a text that MDK keeps no draft of: an answer in a thread, or a new text for one's own message. What is
//! written, who is mentioned and the Send are the core's, as for a chat's composer (`keeper.rs`), with the chat's members.

use std::{
    future::Future,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::sync::watch;

use super::{
    keeper::{ComposerEdit, overage, too_long},
    mentions::{MentionMember, MentionText, canonical, displayed, picked, reconciled, trimmed},
};
use crate::{
    ipc::{U64Text, redact},
    subscriptions::{OpenError, Received, SubscriptionSource},
};

/// What a text composer writes.
#[derive(Clone, Deserialize, Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum TextComposerPurpose {
    /// An answer in a thread, to the message the composer answers (`ComposerEdit::Reply`): the root of the open thread.
    Thread,
    /// A new text for one of the account's own messages.
    Edit { message_id_hex: String },
}
redact!(TextComposerPurpose);

/// A text composer as the page shows it.
#[derive(Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TextComposerState {
    /// What the field holds, as the composer has it: names where people are mentioned.
    pub text: String,
    /// Changes when the composer set the text itself. The page puts `text` in its field then, once `sequence` is that of its
    /// last change.
    pub text_revision: u32,
    /// The page's last change the composer has.
    pub sequence: U64Text,
    /// An edit's message as it was, as the field showed it first. None for an answer, and until the message is read.
    pub original: Option<String>,
    /// The message of an edit is not there to change: it was not found, or is no longer the account's to change.
    pub missing: bool,
    /// Whether a Send would send: something is written, and an edit changes the text.
    pub can_send: bool,
    /// By how many characters the text, as it would be sent with the keys of who is mentioned, is too long.
    pub overage: Option<u32>,
    /// It is being sent. An edit keeps its text meanwhile, and takes no change.
    pub sending: bool,
}
redact!(TextComposerState);

/// Where a text composer's text goes.
pub trait TextTarget: Send + Sync + 'static {
    /// The text an edit changes, as it is stored; none when there is nothing to change. Not asked for an answer.
    fn original(&self) -> impl Future<Output = Result<Option<String>, OpenError>> + Send;
    /// Sends the text, as it is stored, and answers once MDK took it. `parent`: what an answer goes to.
    fn send(
        &self,
        text: String,
        parent: Option<String>,
    ) -> impl Future<Output = Result<(), OpenError>> + Send;
}

#[derive(Default)]
struct Inner {
    shown: MentionText,
    text_revision: u32,
    sequence: u64,
    members: Option<Vec<MentionMember>>,
    /// What an answer goes to.
    parent: Option<String>,
    /// An edit's text as it is stored, once it is read.
    original: Option<String>,
    missing: bool,
    sending: bool,
}

impl Inner {
    fn outgoing(&self) -> String {
        canonical(&trimmed(&self.shown), self.members.as_deref())
    }

    fn show(&mut self, stored: &str) {
        let members = self.members.clone().unwrap_or_default();
        self.shown = displayed(stored, |npub| {
            members
                .iter()
                .find(|member| member.npub == npub)
                .map(|member| member.display_name.clone())
        });
        self.text_revision += 1;
    }

    fn state(&self, editing: bool) -> TextComposerState {
        let outgoing = self.outgoing();
        let changes = !editing
            || self
                .original
                .as_ref()
                .is_some_and(|original| *original != outgoing);
        TextComposerState {
            text: self.shown.text.clone(),
            text_revision: self.text_revision,
            sequence: U64Text(self.sequence),
            original: self.original.as_ref().map(|original| {
                let members = self.members.clone().unwrap_or_default();
                displayed(original, |npub| {
                    members
                        .iter()
                        .find(|member| member.npub == npub)
                        .map(|member| member.display_name.clone())
                })
                .text
            }),
            missing: self.missing,
            can_send: !outgoing.is_empty() && changes && !self.missing,
            overage: overage(&outgoing),
            sending: self.sending,
        }
    }
}

pub struct TextComposer<T> {
    target: T,
    editing: bool,
    inner: Mutex<Inner>,
    state: watch::Sender<TextComposerState>,
}

impl<T: TextTarget> TextComposer<T> {
    pub fn new(target: T, editing: bool) -> Arc<Self> {
        let inner = Inner::default();
        let (state, _) = watch::channel(inner.state(editing));
        Arc::new(Self {
            target,
            editing,
            inner: Mutex::new(inner),
            state,
        })
    }

    pub fn follow(&self) -> watch::Receiver<TextComposerState> {
        self.state.subscribe()
    }

    /// Ends once nobody follows the composer.
    pub fn closed(&self) -> impl Future<Output = ()> + '_ {
        self.state.closed()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn publish(&self, inner: &Inner) {
        self.state.send_replace(inner.state(self.editing));
    }

    /// Reads what an edit changes, and shows it unless the page changed the text first.
    pub async fn load(&self) {
        if !self.editing {
            return;
        }
        let read = self.target.original().await;
        let mut inner = self.lock();
        match read {
            Ok(Some(original)) => {
                if inner.sequence == 0 {
                    inner.show(&original);
                }
                inner.original = Some(original);
            }
            Ok(None) | Err(_) => inner.missing = true,
        }
        self.publish(&inner);
    }

    /// Who can be mentioned, as the chat's composer knows them. An edit's text is shown again with their names while the
    /// page has not changed it.
    pub fn set_members(&self, members: Option<Vec<MentionMember>>) {
        let mut inner = self.lock();
        if inner.members == members {
            return;
        }
        inner.members = members;
        if let Some(original) = inner.original.clone()
            && inner.sequence == 0
        {
            inner.show(&original);
        }
        self.publish(&inner);
    }

    /// A change the page made. One older than a change the composer has is not taken, nor one while an edit is sent. A reply
    /// is the message an answer goes to; an edit has none.
    pub fn edit(&self, sequence: u64, edit: ComposerEdit) {
        let mut inner = self.lock();
        if sequence <= inner.sequence || (self.editing && inner.sending) {
            return;
        }
        inner.sequence = sequence;
        match edit {
            ComposerEdit::Text { text } => {
                if text != inner.shown.text {
                    inner.shown = MentionText {
                        mentions: reconciled(&inner.shown.mentions, &inner.shown.text, &text),
                        text,
                    };
                }
            }
            ComposerEdit::Mention { account_id_hex } => {
                let member = inner
                    .members
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .find(|member| member.account_id_hex == account_id_hex)
                    .cloned();
                if let Some(member) = member {
                    inner.shown = picked(&inner.shown, &member);
                    inner.text_revision += 1;
                }
            }
            ComposerEdit::Reply { message_id_hex } => {
                if !self.editing {
                    inner.parent = message_id_hex.map(|id| id.to_ascii_lowercase());
                }
            }
        }
        self.publish(&inner);
    }

    /// Sends what is written. False when nothing was sent: nothing is written, an edit changes nothing, an answer has nothing
    /// to go to, or a Send is under way. `MessageTooLong`, and nothing changes, when the text with the keys of who is mentioned is too long. An answer
    /// empties the composer at once, and is in it again when it is refused and nothing was written since; an edit keeps its
    /// text. `sequence` is that of the page's next change, as for `edit`.
    pub async fn send(&self, sequence: u64) -> Result<bool, OpenError> {
        let (outgoing, parent, typed) = {
            let mut inner = self.lock();
            // The page shows what is here from its Send on, also when nothing is sent.
            inner.sequence = inner.sequence.max(sequence);
            let unanswered = !self.editing && inner.parent.is_none();
            if inner.sending || unanswered || !inner.state(self.editing).can_send {
                self.publish(&inner);
                return Ok(false);
            }
            let outgoing = inner.outgoing();
            if overage(&outgoing).is_some() {
                self.publish(&inner);
                return Err(too_long());
            }
            inner.sending = true;
            let typed = inner.shown.clone();
            if !self.editing {
                inner.shown = MentionText::default();
                inner.text_revision += 1;
            }
            self.publish(&inner);
            (outgoing, inner.parent.clone(), typed)
        };
        let sent = self.target.send(outgoing.clone(), parent).await;
        let mut inner = self.lock();
        inner.sending = false;
        match &sent {
            Ok(()) if self.editing => inner.original = Some(outgoing),
            Ok(()) => {}
            Err(_)
                if !self.editing && inner.sequence == sequence && inner.shown.text.is_empty() =>
            {
                inner.shown = typed;
                inner.text_revision += 1;
            }
            Err(_) => {}
        }
        self.publish(&inner);
        sent.map(|()| true)
    }
}

/// What a page that shows a text composer is sent: each change of it.
pub struct TextComposerChanges(pub watch::Receiver<TextComposerState>);

impl SubscriptionSource for TextComposerChanges {
    type Item = TextComposerState;
    // Only the latest counts.
    const IN_FLIGHT: usize = 1;

    async fn recv(&mut self) -> Received<TextComposerState> {
        match self.0.changed().await {
            Ok(()) => Received::Item(self.0.borrow_and_update().clone()),
            Err(_) => Received::Ended(None),
        }
    }
}

#[cfg(test)]
#[path = "text_tests.rs"]
mod tests;
