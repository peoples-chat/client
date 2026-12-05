// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): the chats in memory of core/tests/issue_128_radio_records.rs.
// Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
//! For tests: the direct chats' state in memory, shared by two or three accounts, as each one's MDK has it. No MDK.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use async_trait::async_trait;

use super::{ChatState, ChatStateError, Members};

/// One chat's state as every member's MDK has it.
#[derive(Default)]
pub(crate) struct Chat {
    pub(crate) members: Members,
    /// A named group, not a direct chat.
    pub(crate) group: bool,
    pub(crate) components: BTreeMap<u16, Vec<u8>>,
    /// A change waits for the relays.
    pub(crate) pending: bool,
}

#[derive(Default)]
pub(crate) struct World {
    pub(crate) chats: BTreeMap<String, Chat>,
}

pub(crate) type SharedWorld = Arc<Mutex<World>>;

/// A direct chat of `one` and `other`, one device each.
pub(crate) fn direct(one: &str, other: &str) -> Chat {
    Chat {
        members: vec![(one.to_owned(), 1), (other.to_owned(), 1)],
        ..Chat::default()
    }
}

/// One account's view of the shared state.
pub(crate) struct FakeState {
    pub(crate) account: String,
    pub(crate) world: SharedWorld,
    pub(crate) refuse_writes: AtomicBool,
    /// Writes are taken and applied later, by [`Self::apply_queued`], as MDK queues a change for a later epoch
    /// (`AcceptedPending`).
    pub(crate) queue_writes: AtomicBool,
    /// The writes taken and not applied yet: chat, component and bytes.
    pub(crate) queued: Mutex<Vec<(String, u16, Vec<u8>)>>,
    /// How many writes were taken, applied or queued.
    pub(crate) writes: AtomicUsize,
}

impl FakeState {
    pub(crate) fn new(account: &str, world: &SharedWorld) -> Self {
        Self {
            account: account.to_owned(),
            world: Arc::clone(world),
            refuse_writes: AtomicBool::new(false),
            queue_writes: AtomicBool::new(false),
            queued: Mutex::new(Vec::new()),
            writes: AtomicUsize::new(0),
        }
    }

    pub(crate) fn world(&self) -> MutexGuard<'_, World> {
        self.world.lock().unwrap()
    }

    /// The epoch that applies the queued writes.
    pub(crate) fn apply_queued(&self) {
        let queued = std::mem::take(&mut *self.queued.lock().unwrap());
        let mut world = self.world();
        for (chat_id, id, data) in queued {
            world
                .chats
                .get_mut(&chat_id)
                .expect("the chat")
                .components
                .insert(id, data);
        }
    }
}

#[async_trait]
impl ChatState for FakeState {
    fn account(&self) -> &str {
        &self.account
    }

    async fn direct_chats(&self) -> Result<Vec<String>, ChatStateError> {
        Ok(self
            .world()
            .chats
            .iter()
            .filter(|(_, chat)| {
                !chat.group
                    && chat.members.len() == 2
                    && chat.members.iter().any(|(id, _)| *id == self.account)
            })
            .map(|(id, _)| id.clone())
            .collect())
    }

    async fn members(&self, chat_id: &str) -> Result<Members, ChatStateError> {
        let world = self.world();
        let chat = world
            .chats
            .get(chat_id)
            .ok_or_else(|| ChatStateError("no such chat".to_owned()))?;
        if chat.pending {
            return Err(ChatStateError("a change to the chat waits".to_owned()));
        }
        let mut members = chat.members.clone();
        members.sort();
        Ok(members)
    }

    async fn component(&self, chat_id: &str, id: u16) -> Result<Option<Vec<u8>>, ChatStateError> {
        Ok(self
            .world()
            .chats
            .get(chat_id)
            .and_then(|chat| chat.components.get(&id).cloned()))
    }

    async fn set_component(
        &self,
        chat_id: &str,
        id: u16,
        data: Vec<u8>,
    ) -> Result<(), ChatStateError> {
        if self.refuse_writes.load(Ordering::SeqCst) {
            return Err(ChatStateError("no relay".to_owned()));
        }
        let mut world = self.world();
        let chat = world.chats.get_mut(chat_id).expect("the chat");
        if chat.pending {
            return Err(ChatStateError("a change to the chat waits".to_owned()));
        }
        self.writes.fetch_add(1, Ordering::SeqCst);
        if self.queue_writes.load(Ordering::SeqCst) {
            self.queued
                .lock()
                .unwrap()
                .push((chat_id.to_owned(), id, data));
        } else {
            chat.components.insert(id, data);
        }
        Ok(())
    }
}
