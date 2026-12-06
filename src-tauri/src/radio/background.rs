// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio; this is the app's own (#1069, design audit P14).
//! Whether a radio carries the messages anywhere in the app: some account's radio path has its paired radio's link up
//! while no relay is reachable ([`RadioPath::carries_messages`](super::RadioPath::carries_messages)). On an iPhone the
//! runtime stays open in the background while it does (`plugins/lifecycle`). See docs/radio.md.

use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use tokio::sync::watch;

use super::Carrying;

struct Inner {
    /// How many paths carry the messages now. A path tells `true` and then `false`, at the latest when it ends.
    count: Mutex<usize>,
    any: watch::Sender<bool>,
}

/// The paths that carry the messages.
#[derive(Clone)]
pub(crate) struct Carriers(Arc<Inner>);

impl Default for Carriers {
    fn default() -> Self {
        Self(Arc::new(Inner {
            count: Mutex::new(0),
            any: watch::Sender::new(false),
        }))
    }
}

impl Carriers {
    /// The hook a path tells.
    pub(crate) fn hook(&self) -> Carrying {
        let inner = Arc::clone(&self.0);
        Arc::new(move |carries| {
            let mut count = inner.count.lock().unwrap_or_else(PoisonError::into_inner);
            *count = if carries {
                count.saturating_add(1)
            } else {
                count.saturating_sub(1)
            };
            let any = *count > 0;
            // Under the lock, so that the word sent is the last count's.
            inner
                .any
                .send_if_modified(|was| std::mem::replace(was, any) != any);
        })
    }

    /// Follows whether any path carries the messages. Only an iPhone's lifecycle asks.
    #[cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]
    pub(crate) fn any(&self) -> watch::Receiver<bool> {
        self.0.any.subscribe()
    }
}

static APP: LazyLock<Carriers> = LazyLock::new(Carriers::default);

/// The app's own: every account's radio path tells it (`radio::scope`).
pub(crate) fn carriers() -> &'static Carriers {
    &APP
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn any_path_that_carries_the_messages_counts_until_the_last_one_stops() {
        let carriers = Carriers::default();
        let any = carriers.any();
        let (one, two) = (carriers.hook(), carriers.hook());
        assert!(!*any.borrow());
        one(true);
        two(true);
        assert!(*any.borrow());
        one(false);
        assert!(*any.borrow());
        two(false);
        assert!(!*any.borrow());
        // A word too many changes nothing.
        two(false);
        assert!(!*any.borrow());
        one(true);
        assert!(*any.borrow());
    }
}
