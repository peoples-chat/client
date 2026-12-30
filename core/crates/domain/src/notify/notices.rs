// SPDX-License-Identifier: AGPL-3.0-only
//! What the system shows of something that happened while nobody looked at it: a call that was missed, and a text that
//! came over the radio. The areas decide that there is one and say what it is about; a core shows it as it shows MDK's
//! messages, on a computer through the desktop integration (`desktop_follow`) and on a phone through its notifications
//! (`local`), which shows a text over the radio also on a locked Android phone while the radio's foreground service
//! keeps the app running.

pub use marmot_app::NotificationUpdate;

use super::{desktop_follow, local, radio::Receiver};
use crate::{
    calls::{missed::MissedCall, notice::known_name},
    door::WeakCore,
    executor,
    radio::InRange,
};

/// Shows the notices. Called from any thread, and never waited for: it must not block.
pub trait Notices: Send + Sync {
    /// The account `receiver` missed a call.
    fn missed_call(&self, receiver: Receiver, missed: MissedCall);

    /// The calls that ring for the account `receiver` now: told when they change.
    fn ringing(&self, receiver: Receiver, calls: Vec<MissedCall>);

    /// A text came over the radio, as the notification of a message it is to be.
    fn radio_text(&self, update: NotificationUpdate);

    /// A contact of the account `receiver` came within radio range while the internet is down (#1046).
    fn contact_in_range(&self, receiver: Receiver, arrival: InRange);
}

/// Shows nothing: where nobody would see it, as in a test of one area.
pub struct NoNotices;

impl Notices for NoNotices {
    fn missed_call(&self, _: Receiver, _: MissedCall) {}

    fn ringing(&self, _: Receiver, _: Vec<MissedCall>) {}

    fn radio_text(&self, _: NotificationUpdate) {}

    fn contact_in_range(&self, _: Receiver, _: InRange) {}
}

/// A core's own. The notices are made with the core's state, before the core is: until it is built, and after it is
/// gone, nothing is shown.
pub(crate) struct Shown(pub(crate) WeakCore);

impl Notices for Shown {
    fn missed_call(&self, receiver: Receiver, missed: MissedCall) {
        let Some(core) = self.0.get() else {
            return;
        };
        executor::spawn(async move {
            let (account, peer) = (&receiver.account_id_hex, &missed.peer_account_id_hex);
            let name = known_name(core.runtime(), account, peer).await;
            if core.desktop_shell().is_some() {
                desktop_follow::missed_call(core, receiver, missed, name).await;
            } else {
                let (runtime, notifications) = (core.runtime(), core.local_notifications());
                local::missed_call(runtime, notifications, receiver, missed, name).await;
            }
        });
    }

    /// On a computer only: a phone's system rings the call itself (`calls::phone`).
    fn ringing(&self, receiver: Receiver, calls: Vec<MissedCall>) {
        let Some(core) = self.0.get() else {
            return;
        };
        if core.desktop_shell().is_some() {
            desktop_follow::ringing(&core, &receiver, calls);
        }
    }

    fn radio_text(&self, update: NotificationUpdate) {
        let Some(core) = self.0.get() else {
            return;
        };
        executor::spawn(async move {
            if core.desktop_shell().is_some() {
                desktop_follow::radio_text(core, update).await;
            } else {
                local::radio_text(core.runtime(), core.local_notifications(), update).await;
            }
        });
    }

    /// On a computer only, as when the page showed it: a phone has no notice of it.
    fn contact_in_range(&self, receiver: Receiver, arrival: InRange) {
        let Some(core) = self.0.get() else {
            return;
        };
        if core.desktop_shell().is_some() {
            executor::spawn(desktop_follow::contact_in_range(core, receiver, arrival));
        }
    }
}
