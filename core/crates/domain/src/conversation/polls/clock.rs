// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/PollPresentation.swift (a poll closes at
// its deadline, also while it is on the screen)
//! When the polls a window shows close. MDK says whether a poll is open when it reads the row, and reads it again only when
//! something else changes, so a window closes one at its deadline itself, and is converted again then.

use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tokio::sync::watch;

use crate::conversation::PollProjection;

/// A wait is no longer than this, and the time is read again after it: the monotonic clock may not count a sleep of the
/// computer, and a poll would close that much late.
const LOOK_AGAIN: Duration = Duration::from_secs(10);

type Now = Arc<dyn Fn() -> u64 + Send + Sync>;

/// The time a window reads its polls against, and the deadline of the next one to close.
#[derive(Clone)]
pub struct PollClock {
    /// Milliseconds since 1970.
    now: Now,
    next: Arc<watch::Sender<Option<u64>>>,
}

impl Default for PollClock {
    fn default() -> Self {
        Self::reading(Arc::new(|| {
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |since| {
                    u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
                })
        }))
    }
}

impl PollClock {
    /// A clock that reads `now`, in milliseconds since 1970.
    pub fn reading(now: Now) -> Self {
        Self {
            now,
            next: Arc::new(watch::Sender::new(None)),
        }
    }

    /// Open after its last second is closed, also when MDK read it as open.
    pub fn closed(&self, poll: &PollProjection) -> bool {
        let now = (self.now)();
        poll.open && poll.ends_at.is_some_and(|end| now / 1000 > end)
    }

    /// The deadline of the next poll to close, in seconds: the earliest of `polls` that are open still.
    pub fn set_next<'a>(&self, polls: impl IntoIterator<Item = &'a PollProjection>) {
        let next = polls
            .into_iter()
            .filter(|poll| poll.open && !self.closed(poll))
            .filter_map(|poll| poll.ends_at)
            .min();
        self.next.send_if_modified(|was| {
            let changed = *was != next;
            *was = next;
            changed
        });
    }

    pub fn follow(&self) -> PollClosing {
        PollClosing {
            now: self.now.clone(),
            next: self.next.subscribe(),
            told: None,
        }
    }
}

/// Waits for the next poll of a window to close.
pub struct PollClosing {
    now: Now,
    next: watch::Receiver<Option<u64>>,
    /// The deadline it said last. The window was converted after it, so the next one is later.
    told: Option<u64>,
}

impl PollClosing {
    /// Once a poll's deadline passed. Cancel-safe: what it waited for stays.
    pub async fn closed(&mut self) {
        loop {
            let next = (*self.next.borrow_and_update()).filter(|end| self.told < Some(*end));
            let Some(end) = next else {
                // The clock lives as long as the window's conversion, which outlives its source.
                if self.next.changed().await.is_err() {
                    std::future::pending::<()>().await;
                }
                continue;
            };
            let at = end.saturating_add(1).saturating_mul(1000);
            let wait = at.saturating_sub((self.now)());
            if wait == 0 {
                self.told = Some(end);
                return;
            }
            tokio::select! {
                () = tokio::time::sleep(Duration::from_millis(wait).min(LOOK_AGAIN)) => {}
                _ = self.next.changed() => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use super::*;
    use crate::conversation::PollType;

    fn poll(open: bool, ends_at: Option<u64>) -> PollProjection {
        PollProjection {
            question: "Tea?".into(),
            options: Vec::new(),
            poll_type: PollType::SingleChoice,
            participants: 0,
            local_selection: Vec::new(),
            pending_selection: None,
            creator: String::new(),
            ends_at,
            open,
        }
    }

    fn at(time: &Arc<AtomicU64>) -> PollClock {
        let time = time.clone();
        PollClock::reading(Arc::new(move || time.load(Ordering::SeqCst)))
    }

    #[test]
    fn a_poll_closes_after_its_last_second_also_when_mdk_read_it_as_open() {
        let time = Arc::new(AtomicU64::new(1_000_999));
        let clock = at(&time);
        assert!(!clock.closed(&poll(true, Some(1000))));
        time.store(1_001_000, Ordering::SeqCst);
        assert!(clock.closed(&poll(true, Some(1000))));
        assert!(
            !clock.closed(&poll(false, Some(1000))),
            "MDK closed it already"
        );
        assert!(!clock.closed(&poll(true, None)), "it has no deadline");
    }

    #[tokio::test(start_paused = true)]
    async fn the_window_is_told_when_the_next_poll_closes_and_once() {
        let time = Arc::new(AtomicU64::new(1_000_000));
        let clock = at(&time);
        let mut closing = clock.follow();
        clock.set_next(&[
            poll(true, Some(1030)),
            poll(true, Some(1005)),
            poll(false, Some(1001)),
            poll(true, None),
        ]);
        let waited = tokio::spawn(async move {
            closing.closed().await;
            closing
        });
        // The wall clock stands still: whatever the monotonic one says, no poll closed.
        tokio::time::sleep(LOOK_AGAIN * 3).await;
        assert!(!waited.is_finished(), "1005 is the earliest open one");
        time.store(1_005_999, Ordering::SeqCst);
        tokio::time::sleep(LOOK_AGAIN * 3).await;
        assert!(!waited.is_finished(), "until its last second is over");
        time.store(1_006_000, Ordering::SeqCst);
        let mut closing = tokio::time::timeout(LOOK_AGAIN * 2, waited)
            .await
            .expect("it closes")
            .expect("it waits");

        // Until the window is converted again, the same deadline is not said again.
        let again = tokio::time::timeout(LOOK_AGAIN * 3, closing.closed()).await;
        assert!(again.is_err(), "said once");
        clock.set_next(&[poll(true, Some(1005)), poll(true, Some(1030))]);
        time.store(1_031_000, Ordering::SeqCst);
        tokio::time::timeout(LOOK_AGAIN * 2, closing.closed())
            .await
            .expect("the next one closes");
    }

    #[tokio::test(start_paused = true)]
    async fn a_computer_that_slept_closes_it_soon_after() {
        let time = Arc::new(AtomicU64::new(1_000_000));
        let clock = at(&time);
        let mut closing = clock.follow();
        clock.set_next(&[poll(true, Some(4600))]);
        let waited = tokio::spawn(async move { closing.closed().await });
        tokio::task::yield_now().await;
        // An hour passes by the wall clock, while the monotonic one stood.
        time.store(4_601_000, Ordering::SeqCst);
        tokio::time::timeout(LOOK_AGAIN + Duration::from_secs(1), waited)
            .await
            .expect("no later than the next look")
            .expect("it waits");
    }
}
