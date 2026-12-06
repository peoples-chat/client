// SPDX-License-Identifier: AGPL-3.0-only
//! The events the back end sends to the front end. Each is listed in bindings.rs, which generates its TypeScript.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

/// The app's window got or lost the focus.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct AppFocusChanged {
    pub focused: bool,
}

/// The system opened the app with a link. `takeOpenedLink` has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct LinkOpened {}

/// Another app shared something with this one (Android). `takeIncomingShare` has it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct ShareReceived {}

/// The app came or went, on a phone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct ScenePhaseChanged {
    pub change: tauri_plugin_phone::SceneChange,
}

/// Where a call's sound goes, or its microphone, changed on the phone's own call screen or by a headset
/// (plugins/call/README.md). Phones only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct CallAudioChanged {
    pub audio: crate::calls::system::CallAudio,
}
