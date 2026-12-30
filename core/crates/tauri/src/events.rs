// SPDX-License-Identifier: AGPL-3.0-only
//! The events the back end sends to the front end. Each is a payload the core tells (`CoreEvent`), which gets its
//! Tauri event and its name here; bindings.rs takes the list and generates their TypeScript.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_specta::Event;

use pc_domain::{
    chats::{groups, invites},
    conversation::mutations,
    identity::{accounts, devices, linking},
    media,
    ports::{CoreEvent, EventSink},
    radio, updates,
};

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
    media::share::MediaPickChosen => "media-pick-chosen",
    media::share::ShareReceived => "share-received",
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
    pc_domain::notify::desktop::DesktopNotificationDue => "desktop-notification-due",
    pc_domain::notify::desktop::DesktopNotificationOpened => "desktop-notification-opened",
    pc_domain::session::desktop::MenuCommandChosen => "menu-command-chosen",
    pc_domain::notify::push::PushStatusChanged => "push-status-changed",
    pc_domain::notify::push::PushRegistrationFailed => "push-registration-failed",
    pc_domain::notify::background::BackgroundConnectionChanged => "background-connection-changed",
    pc_domain::notify::local::NotificationOpened => "notification-opened",
    pc_domain::notify::local::NotificationProblem => "notification-problem",
    pc_domain::calls::system::CallAudioChanged => "call-audio-changed",
    pc_domain::session::app::RuntimeStateChanged => "runtime-state-changed",
    pc_domain::session::app::AppFocusChanged => "app-focus-changed",
    pc_domain::session::app::ScenePhaseChanged => "scene-phase-changed",
    pc_domain::session::lock::AppLockChanged => "app-lock-changed",
    pc_domain::session::app::LinkOpened => "link-opened",
}

/// Tells the front end what an area has to tell. The only failure is a window that is closing, which needs no event.
pub(crate) fn tell<R, T>(app: &(impl Emitter<R> + Manager<R>), payload: T)
where
    R: Runtime,
    T: Named + Type + Serialize + Clone + 'static,
{
    let _ = Told(payload).emit(app);
}

/// The app as what the core tells: each `CoreEvent` becomes the Tauri event of its payload's name.
pub(crate) struct Front<R: Runtime>(pub(crate) AppHandle<R>);

impl<R: Runtime> EventSink for Front<R> {
    fn tell(&self, event: CoreEvent) {
        let app = &self.0;
        match event {
            CoreEvent::AccountsChanged(payload) => tell(app, payload),
            CoreEvent::AccountScopeChanged(payload) => tell(app, payload),
            CoreEvent::AccountRemoved(payload) => tell(app, payload),
            CoreEvent::DevicesChanged(payload) => tell(app, payload),
            CoreEvent::DeviceUnlinked(payload) => tell(app, payload),
            CoreEvent::GroupNoticeRaised(payload) => tell(app, payload),
            CoreEvent::GroupStateUpdated(payload) => tell(app, payload),
            CoreEvent::InviteJoined(payload) => tell(app, payload),
            CoreEvent::MessagesExpired(payload) => tell(app, payload),
            CoreEvent::AttachmentPermissionChanged(payload) => tell(app, payload),
            CoreEvent::UpdateStatusChanged(payload) => tell(app, payload),
            CoreEvent::CodeLinkChanged(payload) => tell(app, payload),
            CoreEvent::OutgoingMediaChanged(payload) => tell(app, payload),
            CoreEvent::MediaPickChosen(payload) => tell(app, payload),
            CoreEvent::ShareReceived(payload) => tell(app, payload),
            CoreEvent::DesktopNotificationDue(payload) => tell(app, *payload),
            CoreEvent::DesktopNotificationOpened(payload) => tell(app, payload),
            CoreEvent::MenuCommandChosen(payload) => tell(app, payload),
            CoreEvent::PushStatusChanged(payload) => tell(app, payload),
            CoreEvent::PushRegistrationFailed(payload) => tell(app, payload),
            CoreEvent::BackgroundConnectionChanged(payload) => tell(app, payload),
            CoreEvent::NotificationOpened(payload) => tell(app, payload),
            CoreEvent::NotificationProblem(payload) => tell(app, payload),
            CoreEvent::CallAudioChanged(payload) => tell(app, payload),
            CoreEvent::RuntimeStateChanged(payload) => tell(app, payload),
            CoreEvent::AppFocusChanged(payload) => tell(app, payload),
            CoreEvent::ScenePhaseChanged(payload) => tell(app, payload),
            CoreEvent::AppLockChanged(payload) => tell(app, payload),
            CoreEvent::LinkOpened(payload) => tell(app, payload),
            // The page shows it as a notification (#1046), on a computer: only a computer can pair a radio.
            CoreEvent::RadioContactInRange(payload) => {
                // Said by the systems' names: Tauri's build script gives the name `desktop` to the app's crate only.
                if cfg!(not(any(target_os = "android", target_os = "ios"))) {
                    tell(app, payload);
                }
            }
        }
    }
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
        assert_eq!(seen, 30);
    }
}
