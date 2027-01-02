// SPDX-License-Identifier: AGPL-3.0-only
//! What may change what a sheet of one chat shows, such as who reacted or who voted: MDK's events of the chat, the
//! account's messages and actions on their way, and the runtime running again.

use marmot_app::{MarmotAppEvent, RuntimeEventsSubscription};
use tokio::sync::{broadcast, watch};

use crate::{
    door::WeakCore,
    runtime::{RuntimePhase, RuntimeState},
    scope::AccountScope,
};

pub(crate) struct ChatChanges {
    core: WeakCore,
    owner: String,
    /// In lowercase hex.
    chat: String,
    events: Option<RuntimeEventsSubscription>,
    outbox: broadcast::Receiver<String>,
    states: watch::Receiver<RuntimeState>,
    running: bool,
}

impl ChatChanges {
    /// Follows the changes of `chat` (lowercase hex) for `scope`. None once the core is gone.
    pub(crate) fn new(core: WeakCore, scope: &AccountScope, chat: String) -> Option<Self> {
        let mut states = core.get()?.runtime().subscribe();
        let running = states.borrow_and_update().phase == RuntimePhase::Running;
        Some(Self {
            core,
            owner: scope.account().account_id_hex.clone(),
            chat,
            events: None,
            outbox: scope.outbox().follow(),
            states,
            running,
        })
    }

    /// Before a read: what MDK says from now on is heard. A runtime that does not run has nothing to say until it runs.
    pub(crate) fn listen(&mut self) {
        self.events = self
            .core
            .get()
            .and_then(|core| core.runtime().lease().ok())
            .map(|lease| lease.runtime.subscribe_events());
    }

    /// Until something of the chat may have changed.
    pub(crate) async fn changed(&mut self) {
        let (owner, chat) = (&self.owner, &self.chat);
        let running = &mut self.running;
        let states = &mut self.states;
        tokio::select! {
            () = async {
                match self.events.as_mut() {
                    Some(events) => loop {
                        match events.recv().await {
                            Some(event) if touches(&event, owner, chat) => return,
                            Some(_) => {}
                            // The runtime stopped: what comes is heard when it runs.
                            None => std::future::pending::<()>().await,
                        }
                    },
                    None => std::future::pending().await,
                }
            } => {}
            () = async {
                loop {
                    match self.outbox.recv().await {
                        Ok(changed) if changed == *chat => return,
                        Ok(_) => {}
                        Err(broadcast::error::RecvError::Lagged(_)) => return,
                        Err(broadcast::error::RecvError::Closed) => std::future::pending::<()>().await,
                    }
                }
            } => {}
            () = async {
                while states.changed().await.is_ok() {
                    let now = states.borrow_and_update().phase == RuntimePhase::Running;
                    let again = now && !*running;
                    *running = now;
                    if again {
                        return;
                    }
                }
                std::future::pending::<()>().await;
            } => {}
        }
    }
}

/// Whether `event` says that something of the chat changed for `account`.
pub(crate) fn touches(event: &MarmotAppEvent, account: &str, chat: &str) -> bool {
    match event {
        MarmotAppEvent::MessageReceived(received) => {
            received.account_id_hex.eq_ignore_ascii_case(account)
                && hex::encode(received.message.group_id.as_slice()) == chat
        }
        MarmotAppEvent::ProjectionUpdated(projected) => {
            projected.account_id_hex.eq_ignore_ascii_case(account)
                && projected.update.group_id_hex.eq_ignore_ascii_case(chat)
        }
        _ => false,
    }
}
