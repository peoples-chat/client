// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043, #1044, #1045, #1072). White Noise has no radio.
//! MeshCore radios over Bluetooth on phones and Macs: the system's Bluetooth (`plugins/radio`: Android's, CoreBluetooth on
//! iOS and macOS) as the [`BleCentral`] of the radio path's [`BluetoothPorts`]. Everything but moving bytes is in
//! `core/crates/meshcore/src/ble.rs`. On an Android phone also its USB port, by cable, as the `UsbHost` of `core/crates/meshcore/src/cable.rs` (#1072). On
//! Windows and Linux nothing here runs: they pair over USB.

// Only phones and Macs call most of this; the tests run the error mapping on every system.
#![cfg_attr(not(any(mobile, target_os = "macos")), allow(dead_code))]

use tauri::AppHandle;

use pc_domain::radio::RadioError;
use pc_domain::radio::ble::BluetoothProblem;
use pc_domain::radio::scope::RadioPortsState;

/// Where radios are paired on this device, made in the setup for the core, before anything asks: the phone's
/// Bluetooth; on a Mac its USB serial ports and its Bluetooth (#1045); on Windows and Linux the USB serial ports
/// (`RadioPortsState::system`). (The setup runs on the main thread, where waiting for the plugin to say whether the
/// phone has Bluetooth Low Energy could hang; a phone without it is told so when it scans.) Nothing here touches
/// Bluetooth: the system asks for it when the user first looks for radios.
pub(crate) fn launch(app: &AppHandle) -> RadioPortsState {
    // The radio's modules write the radio log from now on (#498).
    crate::radio::install_radio_log();
    #[cfg(any(mobile, target_os = "macos"))]
    let ports = {
        use std::sync::Arc;

        use tauri_plugin_radio::RadioLinkExt;

        use pc_domain::radio::ble::BluetoothPorts;

        // Each line to the system's log too, in order: logcat under `PeoplesRadio` on Android, the unified log under
        // `chat.peoples.radio` on iOS and macOS. A line the system's log didn't take is not written about: that line
        // would be one more for it.
        let (lines, mut mirrored) = tokio::sync::mpsc::unbounded_channel::<String>();
        pc_domain::radio::radio_log::set_mirror(move |line| {
            let _ = lines.send(line.to_owned());
        });
        let mirror = app.clone();
        tauri::async_runtime::spawn(async move {
            while let Some(line) = mirrored.recv().await {
                let _ = mirror.radio_link().log(&line).await;
            }
        });

        let bluetooth = Arc::new(BluetoothPorts::new(Arc::new(plugin::PluginCentral(
            app.clone(),
        ))));
        // An Android phone also takes a radio on its USB port (#1072); an iPhone gives apps no way to one.
        #[cfg(target_os = "android")]
        let ports = RadioPortsState(Some(Arc::new(pc_domain::radio::ComputerPorts::new(
            Arc::new(pc_domain::radio::cable::CablePorts::new(Arc::new(
                plugin::PluginUsb(app.clone()),
            ))),
            bluetooth,
        ))));
        #[cfg(target_os = "ios")]
        let ports = RadioPortsState(Some(bluetooth));
        #[cfg(target_os = "macos")]
        let ports = RadioPortsState(Some(Arc::new(pc_domain::radio::ComputerPorts::new(
            Arc::new(pc_domain::radio::SerialPorts),
            bluetooth,
        ))));
        ports
    };
    #[cfg(not(any(mobile, target_os = "macos")))]
    let ports = {
        let _ = app;
        RadioPortsState::system()
    };
    ports
}

/// The radio error for what the native side refused with: its code (plugins/radio/android/…/RadioPolicy.kt,
/// plugins/radio/ios/Sources/RadioPolicy.swift) and words.
pub(crate) fn refusal(code: &str, message: &str) -> RadioError {
    match code {
        "bluetoothOff" => RadioError::Bluetooth(BluetoothProblem::Off),
        "noPermission" => RadioError::Bluetooth(BluetoothProblem::NoPermission),
        "notBonded" => RadioError::Bluetooth(BluetoothProblem::NotBonded),
        "notConnected" => RadioError::NotConnected,
        // A device without MeshCore's service, or without a serial interface, doesn't answer as a companion radio.
        "notMeshCore" | "notSerial" | "timeout" => RadioError::Timeout,
        "usbRefused" => RadioError::UsbRefused,
        _ => RadioError::Link(format!("{code}: {message}")),
    }
}

#[cfg(any(mobile, target_os = "macos"))]
mod plugin {
    use std::time::Duration;

    use async_trait::async_trait;
    use tauri::AppHandle;
    use tauri_plugin_radio::{Error, Found, LinkMessage, RadioLinkExt};
    use tokio::sync::mpsc;

    use pc_domain::radio::RadioError;
    use pc_domain::radio::ble::{BleCentral, LinkEvent, Nearby, WANTED_MTU};

    /// The phone's or the Mac's Bluetooth, through the plugin.
    pub(super) struct PluginCentral(pub(super) AppHandle);

    fn error(error: Error) -> RadioError {
        match error {
            Error::Unsupported => RadioError::Link("no Bluetooth radio link".to_owned()),
            Error::Refused { code, message } => super::refusal(&code, &message),
        }
    }

    /// What the native side sent on a link: its bytes and its end to the link, and a step of its own (bonded, services
    /// found, notifications on) to the radio log (#498).
    fn pass_on(events: &mpsc::UnboundedSender<LinkEvent>, message: LinkMessage) {
        match message {
            LinkMessage::Notified { value } => {
                let _ = events.send(LinkEvent::Notified(value));
            }
            LinkMessage::Closed => {
                let _ = events.send(LinkEvent::Closed);
            }
            LinkMessage::Step { step } => log::info!("{step}"),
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
                    pass_on(&events, message);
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
                log::warn!("could not change how the radio's link is kept: {failure}");
            }
        }
    }

    /// An Android phone's USB port, through the plugin (#1072).
    #[cfg(target_os = "android")]
    pub(super) struct PluginUsb(pub(super) AppHandle);

    #[cfg(target_os = "android")]
    #[async_trait]
    impl pc_domain::radio::cable::UsbHost for PluginUsb {
        async fn devices(&self) -> Result<Vec<pc_domain::radio::cable::UsbDevice>, RadioError> {
            let found = self.0.radio_link().usb_devices().await.map_err(error)?;
            Ok(found
                .into_iter()
                .map(|found| pc_domain::radio::cable::UsbDevice {
                    name: found.name,
                    product: found.product,
                    manufacturer: found.manufacturer,
                    vendor_id: found.vendor_id,
                    product_id: found.product_id,
                })
                .collect())
        }

        async fn open(
            &self,
            name: &str,
            ask: bool,
            events: mpsc::UnboundedSender<LinkEvent>,
        ) -> Result<(), RadioError> {
            self.0
                .radio_link()
                .usb_open(name, ask, move |message| {
                    pass_on(&events, message);
                })
                .await
                .map_err(error)
        }

        async fn write(&self, name: &str, bytes: Vec<u8>) -> Result<(), RadioError> {
            self.0
                .radio_link()
                .usb_write(name, &bytes)
                .await
                .map_err(error)
        }

        async fn close(&self, name: &str) {
            if let Err(failure) = self.0.radio_link().usb_close(name).await {
                log::info!("could not close the radio's USB link: {failure}");
            }
        }

        async fn keep_links(&self, keep: bool) {
            BleCentral::keep_links(&PluginCentral(self.0.clone()), keep).await;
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
        // Over a USB cable on Android (#1072).
        assert!(matches!(refusal("usbRefused", ""), RadioError::UsbRefused));
        assert!(matches!(refusal("notSerial", ""), RadioError::Timeout));
        assert!(
            matches!(refusal("link", "the link ended (status 8)"), RadioError::Link(text) if text.contains("status 8"))
        );
    }

    /// The Mac's way to the Swift plugin (#1045), with what needs no Bluetooth: the plugin's central is made only when a
    /// command needs it, and a test binary may not use Bluetooth. A call goes in, Swift's own answer comes back with its
    /// code, and the channel of a `connect` that went nowhere is let go of.
    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn the_macs_bridge_answers_with_the_plugins_codes() {
        use std::sync::Arc;

        use tauri::test::{mock_builder, mock_context, noop_assets};
        use tauri_plugin_radio::{Error, RadioLinkExt};

        let app = mock_builder()
            .plugin(tauri_plugin_radio::init())
            .build(mock_context(noop_assets()))
            .expect("build");
        let link = app.handle().radio_link();
        let radio = "6F1C2A40-8D3B-4E51-9A0C-2B7D5E8F1A01";

        let unwritten = link.write(radio, &[1, 2, 3]).await.unwrap_err();
        let Error::Refused { code, message } = unwritten else {
            panic!("refused")
        };
        assert!(matches!(refusal(&code, &message), RadioError::NotConnected));
        link.disconnect(radio).await.expect("nothing to let go of");

        let held = Arc::new(());
        let in_channel = Arc::clone(&held);
        let unconnected = link
            .connect("not an identifier", 512, move |_| {
                let _ = &in_channel;
            })
            .await
            .unwrap_err();
        assert!(matches!(unconnected, Error::Refused { code, .. } if code == "link"));
        assert_eq!(Arc::strong_count(&held), 1, "the channel was let go of");
    }
}
