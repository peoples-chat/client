// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise's MDK v0.19.0: crates/marmot-uniffi/src/conversions/event.rs (as far as
// whitenoise-mac/whitenoise-mac/Features/Devices/DeviceLinkingViewModel.swift and DeviceUnlinkMonitor.swift use it)
//! What MDK says about the account's devices without having been asked: what has to be read again, and that this device
//! was unlinked.

use marmot_app::MarmotAppEvent;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

use crate::{
    accounts::Accounts, groups::lifecycle::events::follow_events, ipc::redact, runtime::AppRuntime,
    scope::SessionState,
};

/// What has to be read again, whole: no event says which device it is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DevicesPart {
    /// `deviceLinkSnapshot`, and `deviceLinkRequests`.
    Link,
    /// `linkedDevices`, and what is read with it.
    Devices,
    /// `unrecognizedSignIns`.
    SignIns,
    /// `compromiseWarning`.
    Compromise,
    /// `keyPackageRefreshOverdue`.
    KeyPackage,
    /// `chatHistoryImports`.
    HistoryImports,
    /// `linkedDeviceChats`, and `chatsClosedToLinkedDevices`: a chat was joined or changed, or the devices did.
    Chats,
}

/// Of any signed-in account. It may come without a visible change.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DevicesChanged {
    pub account_id_hex: String,
    pub part: DevicesPart,
}
redact!(DevicesChanged);

/// Another device of the account removed this one. MDK has signed the account out here, for good, and the app has left
/// it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct DeviceUnlinked {
    pub account_id_hex: String,
}
redact!(DeviceUnlinked);

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Told {
    Changed(DevicesChanged),
    Unlinked(DeviceUnlinked),
}

/// What an event tells, in order. MDK sends no event for the chats a linked device is in: as White Noise's
/// ClosedChatsViewModel, they are read again when a chat is joined or changes, and when the devices do.
pub(crate) fn told(event: MarmotAppEvent) -> Vec<Told> {
    use MarmotAppEvent as Native;
    let changed = |account_id_hex: &String, part| {
        Told::Changed(DevicesChanged {
            account_id_hex: account_id_hex.clone(),
            part,
        })
    };
    let (account_id_hex, part) = match event {
        Native::GroupJoined { account_id_hex, .. }
        | Native::GroupStateUpdated { account_id_hex, .. } => (account_id_hex, DevicesPart::Chats),
        Native::DeviceLinkChanged { account_id_hex, .. } => (account_id_hex, DevicesPart::Link),
        Native::LinkedDevicesChanged { account_id_hex, .. } => {
            return vec![
                changed(&account_id_hex, DevicesPart::Devices),
                changed(&account_id_hex, DevicesPart::Chats),
            ];
        }
        Native::UnrecognizedSignInsChanged { account_id_hex, .. } => {
            (account_id_hex, DevicesPart::SignIns)
        }
        Native::CompromiseWarningChanged { account_id_hex, .. } => {
            (account_id_hex, DevicesPart::Compromise)
        }
        Native::KeyPackageRefreshOverdueChanged { account_id_hex, .. } => {
            (account_id_hex, DevicesPart::KeyPackage)
        }
        Native::ChatHistoryImportsChanged { account_id_hex, .. } => {
            (account_id_hex, DevicesPart::HistoryImports)
        }
        Native::DeviceUnlinked { account_id_hex, .. } => {
            return vec![Told::Unlinked(DeviceUnlinked { account_id_hex })];
        }
        _ => return Vec::new(),
    };
    vec![changed(&account_id_hex, part)]
}

/// Starts telling. It ends with the app.
pub(crate) fn launch(app: &AppHandle) {
    app.manage(super::requests::LinkRequests::default());
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(follow_events(runtime, move |event| {
        for told in told(event) {
            match told {
                // An emit fails only in an app that is closing.
                Told::Changed(changed) => {
                    let _ = changed.emit(&handle);
                }
                // Leaving an account can take a while, and holds up no other event.
                Told::Unlinked(unlinked) => {
                    let handle = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        let accounts = handle.state::<Accounts>();
                        let (runtime, session) =
                            (handle.state::<AppRuntime>(), handle.state::<SessionState>());
                        let id = &unlinked.account_id_hex;
                        accounts.leave_unlinked(&runtime, &session, id).await;
                        let _ = unlinked.emit(&handle);
                    });
                }
            }
        }
    }));
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn wire(event: MarmotAppEvent) -> serde_json::Value {
        let told = told(event).into_iter().map(|told| match told {
            Told::Changed(changed) => {
                assert_eq!(format!("{changed:?}"), "DevicesChanged { .. }");
                serde_json::to_value(changed).expect("serialise")
            }
            Told::Unlinked(unlinked) => {
                assert_eq!(format!("{unlinked:?}"), "DeviceUnlinked { .. }");
                serde_json::to_value(unlinked).expect("serialise")
            }
        });
        let mut told: Vec<_> = told.collect();
        if told.len() == 1 {
            told.remove(0)
        } else {
            json!(told)
        }
    }

    #[test]
    fn each_event_names_the_account_and_what_to_read_again() {
        macro_rules! event {
            ($name:ident) => {
                MarmotAppEvent::$name {
                    account_id_hex: "me".to_owned(),
                    account_label: "label".to_owned(),
                }
            };
        }
        for (event, part) in [
            (event!(DeviceLinkChanged), "link"),
            (event!(UnrecognizedSignInsChanged), "signIns"),
            (event!(CompromiseWarningChanged), "compromise"),
            (event!(KeyPackageRefreshOverdueChanged), "keyPackage"),
            (event!(ChatHistoryImportsChanged), "historyImports"),
        ] {
            assert_eq!(wire(event), json!({ "accountIdHex": "me", "part": part }));
        }
        let unlinked = wire(event!(DeviceUnlinked));
        assert_eq!(unlinked, json!({ "accountIdHex": "me" }));
        assert_eq!(told(event!(HistoryNoticesChanged)), Vec::new());
        assert_eq!(told(event!(RecoveryStatusChanged)), Vec::new());
    }

    #[test]
    fn the_chats_are_read_again_when_a_chat_is_joined_or_changes_and_when_the_devices_do() {
        let devices = MarmotAppEvent::LinkedDevicesChanged {
            account_id_hex: "me".to_owned(),
            account_label: "label".to_owned(),
        };
        assert_eq!(
            wire(devices),
            json!([
                { "accountIdHex": "me", "part": "devices" },
                { "accountIdHex": "me", "part": "chats" },
            ])
        );
        let group_id = cgka_traits::GroupId::new(vec![1; 16]);
        let joined = MarmotAppEvent::GroupJoined {
            account_id_hex: "me".to_owned(),
            account_label: "label".to_owned(),
            group_id: group_id.clone(),
        };
        let updated = MarmotAppEvent::GroupStateUpdated {
            account_id_hex: "me".to_owned(),
            account_label: "label".to_owned(),
            group_id,
        };
        for event in [joined, updated] {
            assert_eq!(
                wire(event),
                json!({ "accountIdHex": "me", "part": "chats" })
            );
        }
    }
}
