// SPDX-License-Identifier: AGPL-3.0-only
//! What the system shows of something that happened while nobody looked at it: a call that was missed, and a text that
//! came over the radio. The areas decide that there is one and say what it is about; whoever runs the core shows it,
//! on a phone through its notifications and on a computer through the desktop's.

// MDK's own type, as the app's notifications take it, until what they show is made in the core (P2.6).
pub use marmot_app::NotificationUpdate;

use crate::{calls::missed::MissedCall, notify::radio::Receiver};

/// Shows the notices. Called from any thread, and never waited for: it must not block.
pub trait Notices: Send + Sync {
    /// The account `receiver` missed a call.
    fn missed_call(&self, receiver: Receiver, missed: MissedCall);

    /// A text came over the radio, as the notification of a message it is to be.
    fn radio_text(&self, update: NotificationUpdate);
}

/// Shows nothing: where nobody would see it, as in a test.
pub struct NoNotices;

impl Notices for NoNotices {
    fn missed_call(&self, _: Receiver, _: MissedCall) {}

    fn radio_text(&self, _: NotificationUpdate) {}
}
