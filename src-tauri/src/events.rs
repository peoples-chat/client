// SPDX-License-Identifier: AGPL-3.0-only
//! The events the back end sends to the front end. Each is listed in bindings.rs, which generates its TypeScript.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{Emitter, Manager, Runtime};
use tauri_specta::Event;

use crate::{accounts, devices, groups, invites, linking, media, mutations, radio, updates};

/// An event whose payload an area defines without Tauri. tauri-specta's `Event` can be implemented here only for a type
/// of this crate, and this is that type. On the wire and in TypeScript it is its payload and nothing else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Told<T>(pub T);

impl<T: Type> Type for Told<T> {
    fn definition(types: &mut specta::Types) -> specta::datatype::DataType {
        T::definition(types)
    }
}

/// The name the front end knows a payload's event by.
pub trait Named {
    const NAME: &'static str;
}

impl<T: Named + Type + 'static> Event for Told<T> {
    const NAME: &'static str = T::NAME;
}

/// Gives each payload its name, and lists them all for bindings.rs, so that none is told that tauri-specta does not
/// know. The names are those tauri-specta derived from the types' names while the types derived `Event`: they are in
/// src/backend/bindings.ts, which must not change.
macro_rules! named {
    ($($payload:ty => $name:literal,)+) => {
        $(impl Named for $payload {
            const NAME: &'static str = $name;
        })+

        /// The areas' events, for the builder of the bindings.
        pub(crate) fn told() -> tauri_specta::Events {
            tauri_specta::collect_events![$(Told::<$payload>),+]
        }
    };
}

named! {
    media::write::outbox::OutgoingMediaChanged => "outgoing-media-changed",
    radio::notice::RadioContactInRange => "radio-contact-in-range",
    updates::UpdateStatusChanged => "update-status-changed",
    devices::events::DevicesChanged => "devices-changed",
    devices::events::DeviceUnlinked => "device-unlinked",
    groups::lifecycle::events::GroupNoticeRaised => "group-notice-raised",
    groups::lifecycle::events::GroupStateUpdated => "group-state-updated",
    invites::InviteJoined => "invite-joined",
    linking::device::CodeLinkChanged => "code-link-changed",
    media::read::AttachmentPermissionChanged => "attachment-permission-changed",
    accounts::AccountsChanged => "accounts-changed",
    accounts::AccountScopeChanged => "account-scope-changed",
    accounts::AccountRemoved => "account-removed",
    mutations::sweep::MessagesExpired => "messages-expired",
}

/// Tells the front end what an area has to tell. The only failure is a window that is closing, which needs no event.
pub(crate) fn tell<R, T>(app: &(impl Emitter<R> + Manager<R>), payload: T)
where
    R: Runtime,
    T: Named + Type + Serialize + Clone + 'static,
{
    let _ = Told(payload).emit(app);
}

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

#[cfg(test)]
mod tests {
    use super::*;

    /// The front end must not see that an area's event is wrapped: bindings.ts has the payload's type and this name.
    #[test]
    fn an_areas_event_is_its_payload_under_the_name_it_had() {
        let payload = mutations::sweep::MessagesExpired {
            account_id_hex: "aa".to_owned(),
            group_ids_hex: vec!["bb".to_owned()],
        };
        assert_eq!(
            serde_json::to_value(Told(payload.clone())).expect("json"),
            serde_json::json!({ "accountIdHex": "aa", "groupIdsHex": ["bb"] }),
        );
        assert_eq!(
            <Told<mutations::sweep::MessagesExpired> as Event>::NAME,
            "messages-expired"
        );
    }

    /// tauri-specta made a name from a type's name in kebab case. Each name here is still that.
    #[test]
    fn every_name_is_the_types_name_in_kebab_case() {
        fn kebab(name: &str) -> String {
            let mut out = String::new();
            for letter in name.chars() {
                if letter.is_ascii_uppercase() && !out.is_empty() {
                    out.push('-');
                }
                out.push(letter.to_ascii_lowercase());
            }
            out
        }
        let source = include_str!("events.rs");
        let (_, list) = source.split_once("\nnamed! {\n").expect("the list");
        let (list, _) = list.split_once("\n}\n").expect("its end");
        let mut seen = 0;
        for line in list.lines() {
            let (path, name) = line
                .trim()
                .split_once(" => ")
                .expect("a payload and a name");
            let type_name = path.rsplit("::").next().expect("a type");
            assert_eq!(
                name.trim_end_matches(',').trim_matches('"'),
                kebab(type_name)
            );
            seen += 1;
        }
        assert_eq!(seen, 14);
    }
}
