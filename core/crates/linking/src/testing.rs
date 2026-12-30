// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking. Taken out of this crate's tests.rs, so that the app's tests
// of its device module can use the same fake relay (the feature `test-support`).
//! Sessions over a fake relay that delivers everything.

use std::sync::{Arc, Mutex};

use nostr::prelude::{Event, Filter};
use tokio::sync::broadcast;

use crate::{
    session::{Relays, SessionError},
    wire::{self, MessageType},
};

/// Every event to every listener, whatever the filters, as a hostile relay may.
#[derive(Clone)]
pub struct Bus {
    events: broadcast::Sender<Event>,
    pub published: Arc<Mutex<Vec<Event>>>,
    /// Types published but never delivered: what a device of an older version drops unread.
    unknown: Arc<Mutex<Vec<MessageType>>>,
}

impl Default for Bus {
    fn default() -> Self {
        Self::new()
    }
}

impl Bus {
    pub fn new() -> Self {
        Self {
            events: broadcast::channel(256).0,
            published: Arc::default(),
            unknown: Arc::default(),
        }
    }

    /// From now on, messages of `kind` reach nobody, as a peer of an older version that does not know the type drops
    /// them (`wire::decode_content` refuses an unknown type).
    pub fn unknown_to_the_peer(&self, kind: MessageType) {
        self.unknown.lock().expect("unknown").push(kind);
    }

    pub fn relays(&self) -> FakeRelays {
        FakeRelays {
            bus: self.clone(),
            inbox: self.events.subscribe(),
            filters: Arc::default(),
            unreachable: false,
        }
    }

    pub fn inject(&self, event: Event) {
        let _ = self.events.send(event);
    }
}

pub struct FakeRelays {
    bus: Bus,
    inbox: broadcast::Receiver<Event>,
    pub(crate) filters: Arc<Mutex<Vec<Filter>>>,
    pub(crate) unreachable: bool,
}

impl Relays for FakeRelays {
    async fn listen(&mut self, filters: Vec<Filter>) -> Result<(), SessionError> {
        if self.unreachable {
            return Err(SessionError::Unreachable);
        }
        self.filters.lock().expect("filters").extend(filters);
        Ok(())
    }

    async fn publish(&self, event: &Event) -> Result<(), SessionError> {
        self.bus
            .published
            .lock()
            .expect("published")
            .push(event.clone());
        let unknown = wire::decode_content(&event.content).is_ok_and(|message| {
            self.bus
                .unknown
                .lock()
                .expect("unknown")
                .contains(&message.kind)
        });
        if !unknown {
            self.bus.inject(event.clone());
        }
        Ok(())
    }

    async fn next(&mut self) -> Option<Event> {
        self.inbox.recv().await.ok()
    }

    async fn close(&mut self) {}
}
