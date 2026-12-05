// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043). White Noise has no radio.
//! MeshCore radios over Bluetooth on Android: the phone's Bluetooth (`plugins/radio`) as the [`BleCentral`] of the radio
//! path's [`BluetoothPorts`]. Everything but moving bytes is in `radio/ble.rs`. On every other system nothing here runs:
//! computers pair over USB, and an iPhone can't pair yet.

// Only Android calls most of this; the tests run the error mapping on every system.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use tauri::AppHandle;

use crate::radio::RadioError;
use crate::radio::ble::BluetoothProblem;

/// Where radios are paired on this device, managed in the setup before anything asks: Android's Bluetooth. (The setup
/// runs on the main thread, where waiting for the plugin to say whether the phone has Bluetooth Low Energy could hang;
/// a phone without it is told so when it scans.) Elsewhere the state was managed with the app
/// (`RadioPortsState::system`).
pub(crate) fn launch(app: &AppHandle) {
    #[cfg(target_os = "android")]
    {
        use std::sync::Arc;

        use tauri::Manager;

        use crate::radio::ble::BluetoothPorts;
        use crate::radio::scope::RadioPortsState;

        let central = android::PluginCentral(app.clone());
        app.manage(RadioPortsState(Some(Arc::new(BluetoothPorts::new(
            Arc::new(central),
        )))));
    }
    #[cfg(not(target_os = "android"))]
    let _ = app;
}

/// The radio error for what the native side refused with: its code (plugins/radio/android/…/RadioPolicy.kt) and words.
pub(crate) fn refusal(code: &str, message: &str) -> RadioError {
    match code {
        "bluetoothOff" => RadioError::Bluetooth(BluetoothProblem::Off),
        "noPermission" => RadioError::Bluetooth(BluetoothProblem::NoPermission),
        "notBonded" => RadioError::Bluetooth(BluetoothProblem::NotBonded),
        "notConnected" => RadioError::NotConnected,
        // A device without MeshCore's service doesn't answer as a companion radio.
        "notMeshCore" | "timeout" => RadioError::Timeout,
        _ => RadioError::Link(format!("{code}: {message}")),
    }
}

#[cfg(target_os = "android")]
mod android {
    use std::time::Duration;

    use async_trait::async_trait;
    use tauri::AppHandle;
    use tauri_plugin_radio::{Error, Found, LinkMessage, RadioLinkExt};
    use tokio::sync::mpsc;

    use crate::radio::RadioError;
    use crate::radio::ble::{BleCentral, LinkEvent, Nearby, WANTED_MTU};

    /// The phone's Bluetooth, through the plugin.
    pub(super) struct PluginCentral(pub(super) AppHandle);

    fn error(error: Error) -> RadioError {
        match error {
            Error::Unsupported => RadioError::Link("no Bluetooth radio link".to_owned()),
            Error::Refused { code, message } => super::refusal(&code, &message),
        }
    }

    fn nearby(found: Found) -> Nearby {
        Nearby {
            address: found.address,
            name: found.name,
            signal_dbm: found.rssi,
        }
    }

    #[async_trait]
    impl BleCentral for PluginCentral {
        async fn scan(&self, duration: Duration) -> Result<Vec<Nearby>, RadioError> {
            let millis = u64::try_from(duration.as_millis()).unwrap_or(u64::MAX);
            let found = self.0.radio_link().scan(millis).await.map_err(error)?;
            Ok(found.into_iter().map(nearby).collect())
        }

        async fn bonded(&self) -> Result<Vec<Nearby>, RadioError> {
            let found = self.0.radio_link().bonded().await.map_err(error)?;
            Ok(found.into_iter().map(nearby).collect())
        }

        async fn connect(
            &self,
            address: &str,
            events: mpsc::UnboundedSender<LinkEvent>,
        ) -> Result<u16, RadioError> {
            self.0
                .radio_link()
                .connect(address, WANTED_MTU, move |message| {
                    let _ = events.send(match message {
                        LinkMessage::Notified { value } => LinkEvent::Notified(value),
                        LinkMessage::Closed => LinkEvent::Closed,
                    });
                })
                .await
                .map_err(error)
        }

        async fn write(&self, address: &str, value: Vec<u8>) -> Result<(), RadioError> {
            self.0
                .radio_link()
                .write(address, &value)
                .await
                .map_err(error)
        }

        async fn disconnect(&self, address: &str) {
            if let Err(failure) = self.0.radio_link().disconnect(address).await {
                log::info!("could not close the radio's Bluetooth link: {failure}");
            }
        }

        async fn keep_links(&self, keep: bool) {
            if let Err(failure) = self.0.radio_link().keep_links(keep).await {
                log::warn!("could not change the radio's foreground service: {failure}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_native_codes_become_radio_errors() {
        assert!(matches!(
            refusal("bluetoothOff", ""),
            RadioError::Bluetooth(BluetoothProblem::Off)
        ));
        assert!(matches!(
            refusal("noPermission", ""),
            RadioError::Bluetooth(BluetoothProblem::NoPermission)
        ));
        assert!(matches!(
            refusal("notBonded", ""),
            RadioError::Bluetooth(BluetoothProblem::NotBonded)
        ));
        assert!(matches!(
            refusal("notConnected", ""),
            RadioError::NotConnected
        ));
        assert!(matches!(refusal("notMeshCore", ""), RadioError::Timeout));
        assert!(matches!(refusal("timeout", ""), RadioError::Timeout));
        assert!(
            matches!(refusal("link", "the link ended (status 8)"), RadioError::Link(text) if text.contains("status 8"))
        );
    }
}
