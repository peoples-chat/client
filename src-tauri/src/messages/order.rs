// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-app/src/local_submissions.rs (the strictly increasing seconds
// of a pending message's edits, here for every message of a group) and crates/storage-sqlite/src/app/timeline.rs (the
// canonical order, whose last key is the event id).
//! The order of an account's sends in a group. A message's time is a whole second (Nostr's `created_at`), which MDK takes
//! from the clock when it admits the message, and MDK orders the messages of one second by their event id: by chance. So
//! two messages of one device are never handed to MDK in the same second; the second waits for the next one. Then the
//! sender's timeline, the others', the chat list's preview and the unread count all have them in the order they were sent.
//! A send also waits for the second after the newest message this device has in the group, someone else's too: an answer
//! comes after what it answers, also when it was written in the second that message came in (#1037). A newest message from
//! a clock that is ahead is not waited for. Others' messages of one second stay in MDK's order. See docs/messages.md.

use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use marmot_app::{TimelineMessageQuery, TimelinePagination};

use crate::runtime::OpenRuntime;

/// The time since the Unix epoch.
type Clock = Arc<dyn Fn() -> Duration + Send + Sync>;

/// How many of the group's newest messages are looked at: the newest in MDK's order can be a send of this device's own
/// that is still on its way, ahead of what came in.
const NEWEST_LOOKED_AT: usize = 8;

/// The second of the newest message this device has in a group, for `SendOrder`. 0 when there is none or it cannot be
/// read: then a send only keeps the order of this device's own.
pub(crate) async fn newest_second(
    open: &OpenRuntime,
    account_ref: &str,
    group_id_hex: &str,
) -> u64 {
    let (open, account_ref) = (open.clone(), account_ref.to_owned());
    let query = TimelineMessageQuery {
        group_id_hex: Some(group_id_hex.to_ascii_lowercase()),
        pagination: TimelinePagination {
            limit: Some(NEWEST_LOOKED_AT),
            ..TimelinePagination::default()
        },
        ..TimelineMessageQuery::default()
    };
    let read = tokio::task::spawn_blocking(move || {
        open.runtime
            .timeline_messages_with_query(&account_ref, query)
    });
    match read.await {
        Ok(Ok(page)) => page
            .messages
            .iter()
            .map(|message| message.timeline_at)
            .max()
            .unwrap_or(0),
        _ => 0,
    }
}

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

    /// The second a send has to be later than: the group's last send from here, or `newest`, the second of the group's
    /// newest message here, unless that is still to come on this clock.
    fn floor(&self, last: u64, newest: u64) -> u64 {
        if newest <= self.second() {
            last.max(newest)
        } else {
            last
        }
    }

    /// Sends in a second after the group's last send from here and after `newest` (see `floor`), once the sends before it
    /// were admitted. `send` is called only then, and answers once MDK has the message: MDK took its second before that, so
    /// the next send's second is later. Sends wait for each other in the order they come.
    pub async fn admitted<T, F: Future<Output = T>>(
        &self,
        group_id_hex: &str,
        newest: u64,
        send: impl FnOnce() -> F,
    ) -> T {
        let gate = self.gate(group_id_hex);
        let mut last = gate.lock().await;
        self.after(self.floor(*last, newest)).await;
        let sent = send().await;
        *last = self.second();
        sent
    }

    /// The same for a send that answers only once it was published, which can take long: it is started in a new second,
    /// and the next send waits for the second after the one it started in, not for it to end.
    pub async fn started<T, F: Future<Output = T>>(
        &self,
        group_id_hex: &str,
        newest: u64,
        send: impl FnOnce() -> F,
    ) -> T {
        let gate = self.gate(group_id_hex);
        let sending = {
            let mut last = gate.lock().await;
            self.after(self.floor(*last, newest)).await;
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
