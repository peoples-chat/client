// SPDX-License-Identifier: AGPL-3.0-only
//! The build and the app itself.

use serde::Serialize;
use specta::Type;

use crate::Core;

/// What this build is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    /// The version of peoples.chat.
    pub version: String,
    /// The version of MDK (`marmot-app`) it links.
    pub mdk_version: String,
    /// The commit of MDK it links.
    pub mdk_commit: String,
}

/// The numbers the page needs while the user types. The core checks each again when the command comes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// The shortest password a protected copy of a key takes, in characters as a reader counts them.
    pub key_password_minimum: u32,
    /// The fewest options a new poll has, and the most.
    pub poll_options_minimum: u32,
    pub poll_options_maximum: u32,
    /// The most characters a message's text has, as a reader counts them, with the keys of who is mentioned.
    pub message_length_maximum: u32,
}

crate::api! { $ app as app_api;
    /// The versions of the app and of MDK.
    fn app_info(core) -> AppInfo;

    /// The limits of what the user types. They do not change while the app runs.
    fn limits(core) -> Limits;
}

pub fn limits(_core: &Core) -> Limits {
    Limits {
        key_password_minimum: crate::accounts::KEY_PASSWORD_MINIMUM,
        poll_options_minimum: crate::polls::draft::OPTIONS_MINIMUM,
        poll_options_maximum: crate::polls::draft::OPTIONS_MAXIMUM,
        message_length_maximum: crate::conversation::outgoing::MAX_MESSAGE_LENGTH_U32,
    }
}

pub fn app_info(core: &Core) -> AppInfo {
    core.about().clone()
}
