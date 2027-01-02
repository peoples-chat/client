// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Session/AccountScope.swift (ownership only)
//! One account's scope.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use serde::{Deserialize, Serialize};
use specta::Type;
use tokio::task::JoinHandle;

use super::Around;
use crate::{
    calls::CallSlot,
    conversation::{composer::mdk::Composers, forward::plan::Forwards, read_marker::ReadMarks},
    emoji::{installs::EmojiInstalls, library::LibrarySlot},
    ipc::{U64Text, redact},
    media::{read::ScopeAttachments, write::outbox::OutboxSlot},
    messages::{DraftRevisions, SendOrder},
    radio::scope::RadioSlot,
    stickers::pictures::HeldPictures,
    subscriptions::{ScopeId, SubscriptionRegistry},
};

/// The account a scope is for.
#[derive(Clone, PartialEq, Eq)]
pub struct ScopeAccount {
    /// What MDK calls take.
    pub account_ref: String,
    pub account_id_hex: String,
}
redact!(ScopeAccount);

/// Names something a scope owns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct CancellationId(u64);

type Cancellation = Box<dyn FnOnce() + Send>;

#[derive(Default)]
struct Owned {
    cancelled: bool,
    last_id: u64,
    cancellations: HashMap<CancellationId, Cancellation>,
}

/// Owns everything whose lifetime is exactly one active account. Features register what has to stop with it instead of
/// comparing account ids after every await. Replacing the scope tears the old account down before the new one shows
/// anything.
pub struct AccountScope {
    id: ScopeId,
    account: ScopeAccount,
    registry: SubscriptionRegistry,
    /// What the scope reaches of its core.
    around: Around,
    drafts: DraftRevisions,
    sends: SendOrder,
    pictures: HeldPictures,
    emoji_installs: EmojiInstalls,
    /// The account's sticker packs and emoji sets, once something asked for them. See emoji/library.rs.
    library: LibrarySlot,
    attachments: ScopeAttachments,
    /// The account's media messages on their way (#1080), once something asked for them. See media/write/outbox.rs.
    outbox: OutboxSlot,
    /// What is written in each chat. See conversation/composer/.
    composers: Composers,
    /// The forwards the account prepared. See conversation/forward/plan.rs.
    forwards: Forwards,
    /// How far the account read in each chat. See conversation/read_marker.rs.
    read_marks: Arc<ReadMarks>,
    /// The account's radio path, once something asked for it. See api/radio.rs.
    radio: RadioSlot,
    /// The account's calls, once something asked for them. See api/calls.rs.
    calls: CallSlot,
    owned: Mutex<Owned>,
}
redact!(AccountScope);

/// The active account's scope. Subscriptions are opened in it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountScopeInfo {
    pub scope_id: U64Text,
    pub account_id_hex: String,
}
redact!(AccountScopeInfo);

impl From<&AccountScope> for AccountScopeInfo {
    fn from(scope: &AccountScope) -> Self {
        Self {
            scope_id: scope.id().wire(),
            account_id_hex: scope.account().account_id_hex.clone(),
        }
    }
}

impl AccountScope {
    pub(super) fn new(
        account: ScopeAccount,
        registry: SubscriptionRegistry,
        around: Around,
    ) -> Self {
        Self {
            id: registry.open_scope(),
            account,
            registry,
            around,
            drafts: DraftRevisions::default(),
            sends: SendOrder::default(),
            pictures: HeldPictures::default(),
            emoji_installs: EmojiInstalls::default(),
            library: LibrarySlot::default(),
            attachments: ScopeAttachments::default(),
            outbox: OutboxSlot::default(),
            composers: Composers::default(),
            forwards: Forwards::default(),
            read_marks: Arc::default(),
            radio: RadioSlot::default(),
            calls: CallSlot::default(),
            owned: Mutex::default(),
        }
    }

    /// What the scope reaches of the core it is in.
    pub fn around(&self) -> &Around {
        &self.around
    }

    /// The account's calls: started by api/calls.rs, and ended with the scope.
    pub fn calls(&self) -> &CallSlot {
        &self.calls
    }

    /// The account's radio path: opened by api/radio.rs, and ended with the scope.
    pub fn radio(&self) -> &RadioSlot {
        &self.radio
    }

    /// The pictures of stickers and emoji the account's front end was given.
    pub fn pictures(&self) -> &HeldPictures {
        &self.pictures
    }

    pub fn emoji_installs(&self) -> &EmojiInstalls {
        &self.emoji_installs
    }

    pub fn library(&self) -> &LibrarySlot {
        &self.library
    }

    pub fn attachments(&self) -> &ScopeAttachments {
        &self.attachments
    }

    pub fn outbox(&self) -> &OutboxSlot {
        &self.outbox
    }

    pub fn composers(&self) -> &Composers {
        &self.composers
    }

    pub fn forwards(&self) -> &Forwards {
        &self.forwards
    }

    pub fn read_marks(&self) -> &Arc<ReadMarks> {
        &self.read_marks
    }

    /// The draft revisions the account's front end was given.
    pub fn drafts(&self) -> &DraftRevisions {
        &self.drafts
    }

    /// Keeps the account's messages in a group in the order they were sent.
    pub fn sends(&self) -> &SendOrder {
        &self.sends
    }

    /// The scope the account's subscriptions are opened in.
    pub fn id(&self) -> ScopeId {
        self.id
    }

    pub fn account(&self) -> &ScopeAccount {
        &self.account
    }

    /// Aborts `task` when the scope ends.
    pub fn own<T: Send + 'static>(&self, task: JoinHandle<T>) -> CancellationId {
        self.add_cancellation(move || task.abort())
    }

    /// Calls `cancellation` once when the scope ends: at once when it already has.
    pub fn add_cancellation(&self, cancellation: impl FnOnce() + Send + 'static) -> CancellationId {
        let mut owned = self.owned();
        owned.last_id += 1;
        let id = CancellationId(owned.last_id);
        if owned.cancelled {
            drop(owned);
            cancellation();
        } else {
            owned.cancellations.insert(id, Box::new(cancellation));
        }
        id
    }

    /// Forgets something that ended on its own.
    pub fn release_cancellation(&self, id: CancellationId) {
        self.owned().cancellations.remove(&id);
    }

    /// Ends the scope, and waits until its subscriptions are closed.
    pub async fn cancel_all(&self) {
        self.run_cancellations();
        self.registry.close_scope(self.id).await;
    }

    /// The same without the wait.
    pub(super) fn abandon(&self) {
        self.run_cancellations();
        self.registry.abandon_scope(self.id);
    }

    fn run_cancellations(&self) {
        let pending = {
            let mut owned = self.owned();
            owned.cancelled = true;
            std::mem::take(&mut owned.cancellations)
        };
        for cancel in pending.into_values() {
            cancel();
        }
    }

    fn owned(&self) -> MutexGuard<'_, Owned> {
        self.owned.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Drop for AccountScope {
    fn drop(&mut self) {
        self.abandon();
    }
}
