// SPDX-License-Identifier: AGPL-3.0-only
//! What the core tells, as the page hears it: the name the front end knows the event by, and its payload as JSON. In
//! the app `pc-tauri` gives each its Tauri event; here it is a frame on the page's socket.

use pc_domain::ports::CoreEvent;
use serde_json::Value;

/// Every event with the key it has in the front end's `events` (src/backend/bindings.ts).
macro_rules! named {
    ($event:ident: $($variant:ident => $name:literal,)+) => {
        match $event {
            $(CoreEvent::$variant(payload) => ($name, serde_json::to_value(payload)),)+
        }
    };
}

/// The event's name and payload. A payload that is not JSON is told as nothing: none is.
pub(crate) fn named(event: CoreEvent) -> (&'static str, Value) {
    let (name, payload) = named! { event:
        AccountsChanged => "accountsChanged",
        AccountScopeChanged => "accountScopeChanged",
        AccountRemoved => "accountRemoved",
        DevicesChanged => "devicesChanged",
        DeviceUnlinked => "deviceUnlinked",
        GroupNoticeRaised => "groupNoticeRaised",
        GroupStateUpdated => "groupStateUpdated",
        InviteJoined => "inviteJoined",
        ProfileBackupChanged => "profileBackupChanged",
        MessagesExpired => "messagesExpired",
        AttachmentPermissionChanged => "attachmentPermissionChanged",
        UpdateStatusChanged => "updateStatusChanged",
        CodeLinkChanged => "codeLinkChanged",
        OutgoingMediaChanged => "outgoingMediaChanged",
        MediaPickChosen => "mediaPickChosen",
        ShareReceived => "shareReceived",
        DesktopNotificationDue => "desktopNotificationDue",
        DesktopNotificationOpened => "desktopNotificationOpened",
        MenuCommandChosen => "menuCommandChosen",
        PushStatusChanged => "pushStatusChanged",
        PushRegistrationFailed => "pushRegistrationFailed",
        BackgroundConnectionChanged => "backgroundConnectionChanged",
        NotificationOpened => "notificationOpened",
        NotificationProblem => "notificationProblem",
        CallAudioChanged => "callAudioChanged",
        RuntimeStateChanged => "runtimeStateChanged",
        RootChanged => "rootChanged",
        AppFocusChanged => "appFocusChanged",
        ScenePhaseChanged => "scenePhaseChanged",
        AppLockChanged => "appLockChanged",
        LinkOpened => "linkOpened",
        OfflineChanged => "offlineChanged",
    };
    (name, payload.unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use pc_domain::session::app::AppFocusChanged;
    use serde_json::json;

    use super::*;

    #[test]
    fn an_event_is_its_payload_under_the_front_ends_name() {
        let event = CoreEvent::AppFocusChanged(AppFocusChanged { focused: true });
        assert_eq!(
            named(event),
            ("appFocusChanged", json!({ "focused": true }))
        );
    }

    /// The names are the keys of `events` in the generated bindings, where each stands beside the name `pc-tauri`
    /// gives the same event: the variant's own, in kebab case.
    #[test]
    fn every_name_is_the_key_the_bindings_give_the_event() {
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
        let bindings = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../src/backend/bindings.ts"
        );
        let bindings = std::fs::read_to_string(bindings).expect("the bindings");
        let source = include_str!("events.rs");
        let (_, list) = source
            .split_once("named! { event:\n")
            .expect("the list of events");
        let (list, _) = list.split_once("\n    };").expect("its end");
        let mut seen = 0;
        for line in list.lines() {
            let (variant, name) = line.trim().split_once(" => ").expect("a variant, a name");
            let name = name.trim_end_matches(',').trim_matches('"');
            let event = format!("(\"{}\")", kebab(variant));
            assert!(
                bindings.lines().any(|line| {
                    line.trim_start()
                        .starts_with(&format!("{name}: makeEvent<"))
                        && line.contains(&event)
                }),
                "{variant} is not `{name}` in the bindings"
            );
            seen += 1;
        }
        assert_eq!(seen, 32);
    }
}
