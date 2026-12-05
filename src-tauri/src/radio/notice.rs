// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no radio. Design audit P22, board 1.8.8 (m-notifications): "A contact comes within radio range / Only
// while the internet is down".
//! The notice that a contact came within radio range (#1046). The radio path decides when ([`super::InRange`]: once per
//! arrival, while no relay is reachable, with the switch on); this tells the page, which words it in the user's language
//! and shows it as a notification on a computer, as it does MDK's (`desktopNotificationDue`). Nothing goes on the air.

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_specta::Event;

use super::InRange;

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

/// The account `account_id_hex`'s contact came within radio range. Nothing before [`launch`], as in tests.
pub(crate) fn contact_in_range(account_id_hex: &str, arrival: InRange) {
    let Some(app) = APP.get() else {
        return;
    };
    // The only failure is a window that is closing.
    let _ = RadioContactInRange::new(account_id_hex, arrival).emit(app);
}
