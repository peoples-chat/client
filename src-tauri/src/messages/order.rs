// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-app/src/local_submissions.rs (the strictly increasing seconds
// of a pending message's edits, here for every message of a group) and crates/storage-sqlite/src/app/timeline.rs (the
// canonical order, whose last key is the event id).
//! The order of an account's sends in a group. A message's time is a whole second (Nostr's `created_at`), which MDK takes
//! from the clock when it admits the message, and MDK orders the messages of one second by their event id: by chance. So
//! two messages of one device are never handed to MDK in the same second; the second waits for the next one. Then the
//! sender's timeline, the others', the chat list's preview and the unread count all have them in the order they were sent.
//! Others' messages of the same second stay in MDK's order. See docs/messages.md.

use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// The time since the Unix epoch.
type Clock = Arc<dyn Fn() -> Duration + Send + Sync>;

/// One gate per group, which holds the second of the group's last send from here.
pub struct SendOrder {
    clock: Clock,
    groups: Mutex<HashMap<String, Arc<tokio::sync::Mutex<u64>>>>,
}

impl Default for SendOrder {
    fn default() -> Self {
        Self::with_clock(Arc::new(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
        }))
    }
}

impl SendOrder {
    pub(crate) fn with_clock(clock: Clock) -> Self {
        Self {
            clock,
            groups: Mutex::default(),
        }
    }

    fn gate(&self, group_id_hex: &str) -> Arc<tokio::sync::Mutex<u64>> {
        let mut groups = self.groups.lock().unwrap_or_else(PoisonError::into_inner);
        groups
            .entry(group_id_hex.to_ascii_lowercase())
            .or_default()
            .clone()
    }

    fn second(&self) -> u64 {
        (self.clock)().as_secs()
    }

    /// Waits until the clock is past `last`'s second.
    async fn after(&self, last: u64) {
        loop {
            let now = (self.clock)();
            if now.as_secs() > last {
                return;
            }
            let next = Duration::from_secs(last + 1);
            tokio::time::sleep(next.saturating_sub(now)).await;
        }
    }

    /// Sends in a second after the group's last send from here, once the sends before it were admitted. `send` is called
    /// only then, and answers once MDK has the message: MDK took its second before that, so the next send's second is
    /// later. Sends wait for each other in the order they come.
    pub async fn admitted<T, F: Future<Output = T>>(
        &self,
        group_id_hex: &str,
        send: impl FnOnce() -> F,
    ) -> T {
        let gate = self.gate(group_id_hex);
        let mut last = gate.lock().await;
        self.after(*last).await;
        let sent = send().await;
        *last = self.second();
        sent
    }

    /// The same for a send that answers only once it was published, which can take long: it is started in a new second,
    /// and the next send waits for the second after the one it started in, not for it to end.
    pub async fn started<T, F: Future<Output = T>>(
        &self,
        group_id_hex: &str,
        send: impl FnOnce() -> F,
    ) -> T {
        let gate = self.gate(group_id_hex);
        let sending = {
            let mut last = gate.lock().await;
            self.after(*last).await;
            let sending = send();
            *last = self.second();
            sending
        };
        sending.await
    }
}

#[cfg(test)]
#[path = "order_tests.rs"]
mod tests;
