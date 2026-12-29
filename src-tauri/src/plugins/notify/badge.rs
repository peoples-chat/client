// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (scheduleApplicationBadgeCount:
// one write after the other, a failure is no error and the next total writes again) and
// whitenoise-mac/whitenoise-mac/Core/Notifications/DockBadgeController.swift (a total that is not known leaves the badge)
//! The app icon's badge on a phone: the unread total of every signed-in account, written whenever MDK's totals move.
//! A desktop system's badge is the desktop integration's (pc-domain's session/desktop/badge.rs).

use tauri::{AppHandle, Manager};
use tauri_plugin_notify::NotifyExt;

use crate::{
    accounts::{AccountAttention, Accounts},
    runtime::AppRuntime,
    subscriptions::{Received, SubscriptionSource},
};

/// Writes one total at a time, in the order they come: `show` returns when the system has taken the one before, so an
/// older write never lands after a newer one.
pub(crate) struct BadgeWriter<W> {
    write: W,
}

impl<W, F, E> BadgeWriter<W>
where
    W: FnMut(u32) -> F,
    F: Future<Output = Result<(), E>>,
{
    pub(crate) fn new(write: W) -> Self {
        Self { write }
    }

    /// A total that is not known now (an account MDK cannot total yet) leaves the badge as it is; zero clears it. A
    /// total that did not change is written again: the system drops what is written before the user allowed badges, and
    /// a refusal (badges turned off in the system's settings) is not a failure of the app.
    pub(crate) async fn show(&mut self, attention: &AccountAttention) {
        if let Some(count) = attention.application_badge_count {
            let _ = (self.write)(count).await;
        }
    }
}

/// Follows the unread totals while the runtime runs, and again whenever it is opened again.
pub(super) async fn follow(app: AppHandle) {
    let runtime = app.state::<AppRuntime>().inner().clone();
    let mut states = runtime.subscribe();
    let notify = app.notify();
    let mut writer = BadgeWriter::new(move |count| {
        let notify = notify.clone();
        async move { notify.set_badge_count(count).await }
    });
    loop {
        states.borrow_and_update();
        let lease = runtime.lease().ok();
        let source = match lease {
            Some(lease) => lease.runtime.subscribe_account_attention().await.ok(),
            None => None,
        };
        if let Some(mut source) = source {
            let mut next = Some(source.snapshot.clone());
            while let Some(snapshot) = next.take() {
                // The accounts are managed during the setup; this runs after it.
                if let Some(accounts) = app.try_state::<Accounts>() {
                    writer.show(&accounts.attention().project(snapshot)).await;
                }
                next = loop {
                    match SubscriptionSource::recv(&mut source).await {
                        Received::Item(snapshot) => break Some(snapshot),
                        Received::Failed(_) => {}
                        Received::Ended(_) => break None,
                    }
                };
            }
        }
        if states.changed().await.is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use std::{cell::RefCell, rc::Rc};

    use super::*;

    fn attention(application_badge_count: Option<u32>) -> AccountAttention {
        AccountAttention {
            accounts: Vec::new(),
            application_badge_count,
        }
    }

    #[tokio::test]
    async fn every_known_total_is_written_in_order_and_an_unknown_one_leaves_the_badge() {
        let written = Rc::new(RefCell::new(Vec::new()));
        let log = written.clone();
        let mut writer = BadgeWriter::new(|count| {
            log.borrow_mut().push(count);
            async { Ok::<_, ()>(()) }
        });
        for total in [Some(3), None, Some(3), Some(0), None, Some(u32::MAX)] {
            writer.show(&attention(total)).await;
        }
        // Zero clears. The second 3 is written too: the first may have come before badges were allowed.
        assert_eq!(*written.borrow(), [3, 3, 0, u32::MAX]);
    }

    #[tokio::test]
    async fn a_write_the_system_refuses_is_no_failure_and_the_next_total_is_written() {
        let written = Rc::new(RefCell::new(Vec::new()));
        let log = written.clone();
        let mut writer = BadgeWriter::new(|count| {
            log.borrow_mut().push(count);
            async move {
                if count == 2 {
                    Err("badges are off")
                } else {
                    Ok(())
                }
            }
        });
        for total in [2, 5] {
            writer.show(&attention(Some(total))).await;
        }
        assert_eq!(*written.borrow(), [2, 5]);
    }

    #[tokio::test]
    async fn a_write_waits_for_the_one_before() {
        let order = Rc::new(RefCell::new(Vec::new()));
        let log = order.clone();
        let mut writer = BadgeWriter::new(|count| {
            let log = log.clone();
            async move {
                log.borrow_mut().push(format!("start {count}"));
                // The system answers later.
                tokio::task::yield_now().await;
                log.borrow_mut().push(format!("done {count}"));
                Ok::<_, ()>(())
            }
        });
        writer.show(&attention(Some(7))).await;
        writer.show(&attention(Some(1))).await;
        assert_eq!(*order.borrow(), ["start 7", "done 7", "start 1", "done 1"]);
    }
}
