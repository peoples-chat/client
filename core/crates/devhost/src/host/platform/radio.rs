// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no dev host and no radio.
//! The radios near a world's device: `pc-meshcore`'s mock radios on a mock mesh of the world's own, plugged in where
//! the fake back end has its radios (src/backend/fake/areas/radio.ts). A computer has a MeshCore radio on a USB port and
//! a serial adapter that is no radio. A phone finds two radios over Bluetooth, the nearer one its own; an Android phone
//! has its own on the cable too. A Mac has the USB devices and Bluetooth. Nothing is paired: that is the page's to do.

use std::sync::Arc;

use async_trait::async_trait;
use pc_domain::{
    ports::{desktop::DesktopSystem, platform::PhoneSystem},
    radio::{
        MockMesh, MockPorts, Port, PortLink, Radio, RadioError, RadioPorts, scope::RadioPortsState,
    },
};

use super::Device;

/// The device's own radio, and one further away that a Bluetooth scan finds too.
const OWN: &str = "MeshCore-4F2A";
const FAR: &str = "MeshCore-91C7";

/// What a port says of itself, and over Bluetooth how strongly it is heard, in dBm.
struct Plugged {
    path: &'static str,
    description: &'static str,
    signal_dbm: Option<i16>,
}

const USB_RADIO: Plugged = Plugged {
    path: "/dev/cu.usbmodem1101",
    description: "T1000-E",
    signal_dbm: None,
};
const USB_ADAPTER: Plugged = Plugged {
    path: "/dev/cu.usbserial-0001",
    description: "CP2102 USB to UART",
    signal_dbm: None,
};
/// An Android phone's USB port, as `pc-meshcore`'s cable names it.
const PHONE_CABLE: Plugged = Plugged {
    path: "usb:/dev/bus/usb/001/002",
    description: "T1000-E",
    signal_dbm: None,
};
const BLUETOOTH_OWN: Plugged = Plugged {
    path: "ble:C8:2B:96:0A:4F:2A",
    description: OWN,
    signal_dbm: Some(-58),
};
const BLUETOOTH_FAR: Plugged = Plugged {
    path: "ble:D4:11:7E:02:91:C7",
    description: FAR,
    signal_dbm: Some(-84),
};

/// The mock ports of a device, saying of each what the fake's say, by the links the device has.
struct Ports {
    mock: MockPorts,
    plugged: Vec<Plugged>,
    links: Vec<PortLink>,
}

impl Ports {
    fn of(device: Device, mesh: &MockMesh) -> Self {
        let (usb, bluetooth) = (vec![PortLink::Usb], vec![PortLink::Bluetooth]);
        let both = vec![PortLink::Usb, PortLink::Bluetooth];
        let over_usb = vec![USB_RADIO, USB_ADAPTER];
        let over_bluetooth = || vec![BLUETOOTH_OWN, BLUETOOTH_FAR];
        let (plugged, links) = match device {
            Device::Computer(DesktopSystem::Macos) => {
                (over_usb.into_iter().chain(over_bluetooth()).collect(), both)
            }
            Device::Computer(_) => (over_usb, usb),
            Device::Phone(PhoneSystem::Ios) => (over_bluetooth(), bluetooth),
            Device::Phone(PhoneSystem::Android) => {
                let with_cable = over_bluetooth().into_iter().chain([PHONE_CABLE]);
                (with_cable.collect(), both)
            }
        };
        let mock = MockPorts::new();
        let (own, far) = (mesh.radio(OWN), mesh.radio(FAR));
        for port in &plugged {
            match port.description {
                FAR => mock.plug(port.path, &far),
                description if port.path == USB_ADAPTER.path => {
                    mock.plug_other(port.path, description);
                }
                _ => mock.plug(port.path, &own),
            }
        }
        Self {
            mock,
            plugged,
            links,
        }
    }
}

#[async_trait]
impl RadioPorts for Ports {
    async fn list(&self) -> Result<Vec<Port>, RadioError> {
        let mut ports = self.mock.list().await?;
        for port in &mut ports {
            if let Some(plugged) = self
                .plugged
                .iter()
                .find(|plugged| plugged.path == port.path)
            {
                port.description = Some(plugged.description.to_owned());
                port.signal_dbm = plugged.signal_dbm;
            }
        }
        Ok(ports)
    }

    async fn open(&self, path: &str) -> Result<Arc<dyn Radio>, RadioError> {
        self.mock.open(path).await
    }

    fn links(&self) -> Vec<PortLink> {
        self.links.clone()
    }

    /// Each port by its own link, so that looking over USB finds no Bluetooth radio.
    async fn list_by(&self, link: PortLink) -> Result<Vec<Port>, RadioError> {
        let mut ports = self.list().await?;
        ports.retain(|port| PortLink::of(&port.path) == link);
        Ok(ports)
    }
}

/// The ports of that device, with its radios on `mesh`.
pub(super) fn near(device: Device, mesh: &MockMesh) -> RadioPortsState {
    RadioPortsState(Some(Arc::new(Ports::of(device, mesh))))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn paths(ports: &Ports, link: PortLink) -> Vec<String> {
        let listed = ports.list_by(link).await.expect("listed");
        listed.into_iter().map(|port| port.path).collect()
    }

    #[test]
    fn a_device_has_the_radios_the_fake_s_has_by_the_links_it_has() {
        crate::host::testing::runtime().block_on(async {
            let mesh = MockMesh::new();
            let usb = [USB_RADIO.path, USB_ADAPTER.path];
            let bluetooth = [BLUETOOTH_OWN.path, BLUETOOTH_FAR.path];
            let none: [&str; 0] = [];

            let mac = Ports::of(Device::Computer(DesktopSystem::Macos), &mesh);
            assert_eq!(mac.links(), [PortLink::Usb, PortLink::Bluetooth]);
            assert_eq!(paths(&mac, PortLink::Usb).await, usb);
            assert_eq!(paths(&mac, PortLink::Bluetooth).await, bluetooth);
            let listed = mac.list().await.expect("listed");
            let said = |path: &str| {
                let port = listed
                    .iter()
                    .find(|port| port.path == path)
                    .expect("a port");
                (
                    port.description.clone().expect("a description"),
                    port.signal_dbm,
                )
            };
            assert_eq!(said(USB_RADIO.path), ("T1000-E".to_owned(), None));
            assert_eq!(
                said(USB_ADAPTER.path),
                ("CP2102 USB to UART".to_owned(), None)
            );
            assert_eq!(said(BLUETOOTH_OWN.path), (OWN.to_owned(), Some(-58)));
            assert_eq!(said(BLUETOOTH_FAR.path), (FAR.to_owned(), Some(-84)));

            for system in [DesktopSystem::Windows, DesktopSystem::Linux] {
                let computer = Ports::of(Device::Computer(system), &mesh);
                assert_eq!(computer.links(), [PortLink::Usb]);
                assert_eq!(paths(&computer, PortLink::Usb).await, usb);
                assert_eq!(paths(&computer, PortLink::Bluetooth).await, none);
            }
            let iphone = Ports::of(Device::Phone(PhoneSystem::Ios), &mesh);
            assert_eq!(iphone.links(), [PortLink::Bluetooth]);
            assert_eq!(paths(&iphone, PortLink::Usb).await, none);
            assert_eq!(paths(&iphone, PortLink::Bluetooth).await, bluetooth);
            let android = Ports::of(Device::Phone(PhoneSystem::Android), &mesh);
            assert_eq!(android.links(), [PortLink::Usb, PortLink::Bluetooth]);
            assert_eq!(paths(&android, PortLink::Usb).await, [PHONE_CABLE.path]);
            assert_eq!(paths(&android, PortLink::Bluetooth).await, bluetooth);
        });
    }

    /// A radio answers as one on whichever port it is; the adapter does not answer, and a port that is not there
    /// cannot be opened.
    #[test]
    fn the_device_s_own_radio_is_the_same_on_the_cable_and_over_bluetooth() {
        crate::host::testing::runtime().block_on(async {
            let mesh = MockMesh::new();
            let mac = Ports::of(Device::Computer(DesktopSystem::Macos), &mesh);
            let key = |path: &'static str| {
                let ports = &mac;
                async move {
                    let radio = ports.open(path).await.expect("a radio");
                    radio.info().await.expect("what it is").public_key
                }
            };
            let own = key(USB_RADIO.path).await;
            assert_eq!(key(BLUETOOTH_OWN.path).await, own);
            assert_ne!(key(BLUETOOTH_FAR.path).await, own);
            let adapter = mac.open(USB_ADAPTER.path).await;
            assert!(matches!(adapter, Err(RadioError::Timeout)));
            assert!(mac.open("COM9").await.is_err());
        });
    }
}
