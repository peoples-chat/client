// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. Design audit P22, board 1.8.8 (m-notifications): "A contact comes within radio range / Only
// while the internet is down".
//! The notice that a contact came within radio range (#1046). The radio path decides when ([`super::InRange`]: once per
//! arrival, while no relay is reachable, with the switch on); this tells the page, which words it in the user's language
//! and shows it as a notification on a computer, as it does MDK's (`desktopNotificationDue`). Nothing goes on the air.
//! It also hands a text that came over the radio to the notifications of messages (#1047).

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;

use super::{InRange, ReceivedText};
use crate::notify::radio::{Receiver, radio_update};

/// A contact came within radio range while the internet was down. The page names them and shows the notification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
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

static APP: OnceLock<AppHandle> = OnceLock::new();

/// From now on the notices go to the page. Called on a computer only: a phone can't pair a radio yet (P21).
#[cfg_attr(not(desktop), allow(dead_code))]
pub(crate) fn launch(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

static TEXTS: OnceLock<AppHandle> = OnceLock::new();

/// From now on a text that comes over the radio is notified (#1047): on a phone through the plugin notify, as MDK's
/// messages are, which shows it also on a locked Android phone while the radio's foreground service keeps the app
/// running; on a computer through the desktop integration. Every platform: the path is the same on each.
pub(crate) fn launch_texts(app: &AppHandle) {
    let _ = TEXTS.set(app.clone());
}

/// The account `receiver` got `received` over the radio, and MDK has no relay copy yet: it is notified as a message of
/// the direct chat, marked "by radio". Nothing before [`launch_texts`], as in tests.
pub(crate) fn text_received(
    receiver: &Receiver,
    received: &ReceivedText,
    sender_name: Option<String>,
) {
    let Some(app) = TEXTS.get() else {
        return;
    };
    let update = radio_update(receiver, received, sender_name);
    #[cfg(desktop)]
    tauri::async_runtime::spawn(crate::desktop::radio_text(app.clone(), update));
    #[cfg(not(desktop))]
    tauri::async_runtime::spawn(crate::plugins::notify::radio_text(app.clone(), update));
}

/// The account `account_id_hex`'s contact came within radio range. Nothing before [`launch`], as in tests.
pub(crate) fn contact_in_range(account_id_hex: &str, arrival: InRange) {
    let Some(app) = APP.get() else {
        return;
    };
    // The only failure is a window that is closing.
    let _ = RadioContactInRange::new(account_id_hex, arrival).emit(app);
}
