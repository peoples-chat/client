// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/ConnectivityPolicy.swift (the loss of the interface)
//! Whether the app is offline, as the band at the top of the app and the radio's marks say it. The page tells the core
//! what its web view says (`network_changed` in api/network.rs); the core is slow to believe that the network is gone,
//! because Wi-Fi roaming and waking up drop it for a moment, and quick to believe that it is back.

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ports::{CoreEvent, EventSink};

/// How long the network must stay gone before the app is offline.
pub const LOSS_GRACE: Duration = Duration::from_secs(3);

/// Whether the app is offline changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OfflineChanged {
    pub offline: bool,
}

/// What the web view said of the network, and what the core makes of it.
#[derive(Default)]
pub struct Online(Mutex<Said>);

#[derive(Default)]
struct Said {
    /// The web view's last word, once it said one.
    online: Option<bool>,
    offline: bool,
    /// Counts the losses: a wait ends nothing when the network came back after its loss.
    losses: u64,
}

/// What a word of the web view leads to.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Nothing,
    /// The network came back after it was gone, which the app's start is not.
    Returned,
    /// The network is gone: this loss makes the app offline once the grace ends.
    Lost(u64),
}

impl Online {
    pub fn offline(&self) -> bool {
        self.said().offline
    }

    fn said(&self) -> std::sync::MutexGuard<'_, Said> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The web view says whether it has a network. What is told at once is told through `events`.
    pub(crate) fn web_view_said(&self, online: bool, events: &dyn EventSink) -> Step {
        let mut said = self.said();
        let before = said.online.replace(online);
        if online {
            // Whatever wait runs ends nothing.
            said.losses += 1;
            if said.offline {
                said.offline = false;
                events.tell(CoreEvent::OfflineChanged(OfflineChanged { offline: false }));
            }
            return if before == Some(false) {
                Step::Returned
            } else {
                Step::Nothing
            };
        }
        if before == Some(false) {
            // Said again: the first loss is waited for already, or the app is offline.
            return Step::Nothing;
        }
        said.losses += 1;
        Step::Lost(said.losses)
    }

    /// The grace of `loss` ended: the app is offline, unless the network came back meanwhile.
    fn grace_ended(&self, loss: u64, events: &dyn EventSink) {
        let mut said = self.said();
        if said.losses != loss || said.offline {
            return;
        }
        said.offline = true;
        events.tell(CoreEvent::OfflineChanged(OfflineChanged { offline: true }));
    }
}

/// Waits out the grace of `loss`, then says whether it made the app offline.
pub(crate) async fn wait_out(online: Arc<Online>, loss: u64, events: Arc<dyn EventSink>) {
    tokio::time::sleep(LOSS_GRACE).await;
    online.grace_ended(loss, events.as_ref());
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What was told, in order.
    fn told() -> (Arc<Mutex<Vec<bool>>>, Arc<dyn EventSink>) {
        let told = Arc::new(Mutex::new(Vec::new()));
        let heard = Arc::clone(&told);
        let events = Arc::new(move |event: CoreEvent| {
            if let CoreEvent::OfflineChanged(OfflineChanged { offline }) = event {
                heard.lock().expect("told").push(offline);
            }
        });
        (told, events)
    }

    /// Says `online`, and waits out a loss as the core does.
    fn say(online: &Arc<Online>, word: bool, events: &Arc<dyn EventSink>) -> Step {
        let step = online.web_view_said(word, events.as_ref());
        if let Step::Lost(loss) = step {
            tokio::spawn(wait_out(Arc::clone(online), loss, Arc::clone(events)));
        }
        step
    }

    #[tokio::test(start_paused = true)]
    async fn the_app_is_offline_only_once_the_network_stayed_gone_for_the_grace() {
        let (told, events) = told();
        let online = Arc::new(Online::default());
        assert_eq!(
            say(&online, true, &events),
            Step::Nothing,
            "the start is no return"
        );
        assert_eq!(say(&online, false, &events), Step::Lost(2));
        tokio::time::sleep(LOSS_GRACE - Duration::from_millis(1)).await;
        assert!(!online.offline(), "a moment's loss is none");
        assert_eq!(say(&online, false, &events), Step::Nothing, "said again");
        tokio::time::sleep(Duration::from_millis(2)).await;
        assert!(online.offline());
        assert_eq!(*told.lock().expect("told"), [true]);

        assert_eq!(say(&online, true, &events), Step::Returned);
        assert!(!online.offline(), "back at once");
        assert_eq!(*told.lock().expect("told"), [true, false]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_network_that_comes_back_within_the_grace_leaves_the_app_online() {
        let (told, events) = told();
        let online = Arc::new(Online::default());
        assert_eq!(
            say(&online, false, &events),
            Step::Lost(1),
            "offline from the start"
        );
        tokio::time::sleep(LOSS_GRACE / 2).await;
        assert_eq!(say(&online, true, &events), Step::Returned);
        assert_eq!(say(&online, false, &events), Step::Lost(3));
        tokio::time::sleep(LOSS_GRACE / 2 + Duration::from_millis(1)).await;
        assert!(!online.offline(), "the first loss's wait ended nothing");
        tokio::time::sleep(LOSS_GRACE / 2).await;
        assert!(online.offline(), "the second loss's did");
        assert_eq!(*told.lock().expect("told"), [true]);
    }
}
