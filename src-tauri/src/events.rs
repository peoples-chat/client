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

/// What a photo or video chosen in the photo picker is, before its copy is made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PickingKind {
    Image,
    Video,
}

impl From<tauri_plugin_share::PickingKind> for PickingKind {
    fn from(kind: tauri_plugin_share::PickingKind) -> Self {
        match kind {
            tauri_plugin_share::PickingKind::Image => Self::Image,
            tauri_plugin_share::PickingKind::Video => Self::Video,
        }
    }
}

/// The Mac's Photos picker closed with these chosen, in the order picked, and is copying them (#1078): a video can take a
/// while. `pickMedia` answers with the files once they are copied, or with fewer when some could not be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MediaPickChosen {
    pub kinds: Vec<PickingKind>,
}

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
