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

pub(crate) fn told(event: MarmotAppEvent) -> Option<Told> {
    use MarmotAppEvent as Native;
    let (account_id_hex, part) = match event {
        Native::DeviceLinkChanged { account_id_hex, .. } => (account_id_hex, DevicesPart::Link),
        Native::LinkedDevicesChanged { account_id_hex, .. } => {
            (account_id_hex, DevicesPart::Devices)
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
            return Some(Told::Unlinked(DeviceUnlinked { account_id_hex }));
        }
        _ => return None,
    };
    Some(Told::Changed(DevicesChanged {
        account_id_hex,
        part,
    }))
}

/// Starts telling. It ends with the app.
pub(crate) fn launch(app: &AppHandle) {
    app.manage(super::requests::LinkRequests::default());
    let handle = app.clone();
    let runtime = app.state::<AppRuntime>().inner().clone();
    tauri::async_runtime::spawn(follow_events(runtime, move |event| match told(event) {
        // An emit fails only in an app that is closing.
        Some(Told::Changed(changed)) => {
            let _ = changed.emit(&handle);
        }
        // Leaving an account can take a while, and holds up no other event.
        Some(Told::Unlinked(unlinked)) => {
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
        None => {}
    }));
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn wire(event: MarmotAppEvent) -> serde_json::Value {
        match told(event).expect("told") {
            Told::Changed(changed) => {
                assert_eq!(format!("{changed:?}"), "DevicesChanged { .. }");
                serde_json::to_value(changed).expect("serialise")
            }
            Told::Unlinked(unlinked) => {
                assert_eq!(format!("{unlinked:?}"), "DeviceUnlinked { .. }");
                serde_json::to_value(unlinked).expect("serialise")
            }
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
            (event!(LinkedDevicesChanged), "devices"),
            (event!(UnrecognizedSignInsChanged), "signIns"),
            (event!(CompromiseWarningChanged), "compromise"),
            (event!(KeyPackageRefreshOverdueChanged), "keyPackage"),
            (event!(ChatHistoryImportsChanged), "historyImports"),
        ] {
            assert_eq!(wire(event), json!({ "accountIdHex": "me", "part": part }));
        }
        let unlinked = wire(event!(DeviceUnlinked));
        assert_eq!(unlinked, json!({ "accountIdHex": "me" }));
        assert_eq!(told(event!(HistoryNoticesChanged)), None);
        assert_eq!(told(event!(RecoveryStatusChanged)), None);
    }
}
