// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. Design audit P22, board 1.8.8 (m-notifications): "A contact comes within radio range / Only
// while the internet is down".
//! The notice that a contact came within radio range (#1046). The radio path decides when ([`super::InRange`]: once per
//! arrival, while no relay is reachable, with the switch on); this hands it on, to be told to the page, which words it in
//! the user's language and shows it as a notification on a computer, as it does MDK's (`desktopNotificationDue`). Nothing
//! goes on the air. It also hands a text that came over the radio to the notifications of messages (#1047). Who is
//! handed them is said at the start of the app (launch.rs).

use std::sync::OnceLock;

use marmot_app::NotificationUpdate;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::{InRange, ReceivedText};
use crate::notify::radio::{Receiver, radio_update};

/// A contact came within radio range while the internet was down. The page names them and shows the notification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RadioContactInRange {
    /// The account whose contact it is.
    pub account_id_hex: String,
    /// The contact's account key.
    pub contact_id_hex: String,
    /// The direct chat with them, when there is exactly one.
    pub group_id_hex: Option<String>,
}

impl RadioContactInRange {
    pub fn new(account_id_hex: &str, arrival: InRange) -> Self {
        Self {
            account_id_hex: account_id_hex.to_ascii_lowercase(),
            contact_id_hex: arrival.contact.to_ascii_lowercase(),
            group_id_hex: arrival.chat_id.map(|chat| chat.to_ascii_lowercase()),
        }
    }
}

/// What is done with a notice: one for the process, until the notices are a port (docs/core-split/README.md, P2.2).
type Hook<T> = Box<dyn Fn(T) + Send + Sync>;

static IN_RANGE: OnceLock<Hook<RadioContactInRange>> = OnceLock::new();
static TEXTS: OnceLock<Hook<NotificationUpdate>> = OnceLock::new();

/// From now on `tell` is given each contact that came within range. The first call decides. Only a computer asks: a
/// phone can't pair a radio yet (P21).
#[cfg_attr(any(target_os = "android", target_os = "ios"), allow(dead_code))]
pub(crate) fn on_contact_in_range(tell: impl Fn(RadioContactInRange) + Send + Sync + 'static) {
    let _ = IN_RANGE.set(Box::new(tell));
}

/// From now on `notify` is given each text that came over the radio, as the notification it is to be. The first call
/// decides.
pub(crate) fn on_text(notify: impl Fn(NotificationUpdate) + Send + Sync + 'static) {
    let _ = TEXTS.set(Box::new(notify));
}

/// The account `receiver` got `received` over the radio, and MDK has no relay copy yet: it is notified as a message of
/// the direct chat, marked "by radio". Nothing before [`on_text`], as in tests.
pub(crate) fn text_received(
    receiver: &Receiver,
    received: &ReceivedText,
    sender_name: Option<String>,
) {
    if let Some(notify) = TEXTS.get() {
        notify(radio_update(receiver, received, sender_name));
    }
}

/// The account `account_id_hex`'s contact came within radio range. Nothing before [`on_contact_in_range`], as in tests.
pub(crate) fn contact_in_range(account_id_hex: &str, arrival: InRange) {
    if let Some(tell) = IN_RANGE.get() {
        tell(RadioContactInRange::new(account_id_hex, arrival));
    }
}
