// SPDX-License-Identifier: AGPL-3.0-only
// New for this app (#1043, #1044, #1045, #1072). White Noise has no radio.
//! MeshCore radios over Bluetooth Low Energy on phones and Macs: scanning for MeshCore's service, pairing (the system's
//! PIN dialog), connecting, frames both ways, and keeping the link while the phone is locked: on Android a foreground
//! service, on iOS CoreBluetooth's background mode and state restoration. A Mac runs the iOS plugin's Swift through its
//! own bridge (`macos`). On Android also a radio on the phone's USB port, by cable (#1072). See README.md.
//!
//! The page has no command here: the back end calls `RadioLink` (src-tauri/src/plugins/radio.rs), and everything but
//! moving bytes is in Rust (core/crates/meshcore/src/ble.rs). Windows and Linux have no link here, and never call it.

use serde::Deserialize;
use tauri::{
    AppHandle, Manager, Runtime,
    plugin::{Builder, TauriPlugin},
};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_radio);

#[cfg(target_os = "macos")]
mod macos;

/// A radio a scan found, or a device the phone is paired with.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    /// Its Bluetooth address on Android; on iOS the identifier the system gives the radio for this app.
    pub address: String,
    pub name: Option<String>,
    /// How strongly the scan heard it, in dBm; none for a paired device.
    pub rssi: Option<i16>,
}

/// What a link brings, as the native side sends it.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LinkMessage {
    /// A notification of the radio's TX characteristic; over a USB cable, the bytes the radio sent (#1072).
    Notified { value: Vec<u8> },
    /// The link ended.
    Closed,
    /// A step of the native side's own, for the radio log (#498): bonding, connected, services found, notifications on.
    Step { step: String },
}

/// A USB device on an Android phone's port with a CDC-ACM serial interface (#1072).
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbFound {
    /// The name Android gives it while it is plugged in, such as `/dev/bus/usb/001/002`.
    pub name: String,
    pub product: Option<String>,
    pub manufacturer: Option<String>,
    pub vendor_id: u16,
    pub product_id: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("this system has no Bluetooth radio link")]
    Unsupported,
    /// The native side refused, with its code: `bluetoothOff`, `noPermission`, `notBonded`, `timeout`, `notMeshCore`,
    /// `notConnected` or `link`; over a USB cable also `usbRefused` and `notSerial`.
    #[error("{code}: {message}")]
    Refused { code: String, message: String },
}

pub struct RadioLink<R: Runtime> {
    #[cfg(any(target_os = "android", target_os = "ios"))]
    handle: tauri::plugin::PluginHandle<R>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    handle: std::marker::PhantomData<fn() -> R>,
}

impl<R: Runtime> Clone for RadioLink<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
        }
    }
}

#[cfg(any(target_os = "android", target_os = "ios", target_os = "macos"))]
impl<R: Runtime> RadioLink<R> {
    /// The radios with MeshCore's service that a scan of `duration_ms` hears. Asks for the permission first.
    pub async fn scan(&self, duration_ms: u64) -> Result<Vec<Found>, Error> {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Args {
            duration_ms: u64,
        }
        #[derive(Deserialize)]
        struct Answer {
            radios: Vec<Found>,
        }
        let answer: Answer = self.call("scan", Args { duration_ms }).await?;
        Ok(answer.radios)
    }

    /// The devices the phone is paired with: on iOS, which keeps no such list for apps, the radios this app connected
    /// to before and those connected now.
    pub async fn bonded(&self) -> Result<Vec<Found>, Error> {
        #[derive(Deserialize)]
        struct Answer {
            devices: Vec<Found>,
        }
        let answer: Answer = self.call("bonded", ()).await?;
        Ok(answer.devices)
    }

    /// Bonds if needed, connects, asks for `mtu`, and turns notifications on. What the link brings goes to `on_message`
    /// from then on. Returns the MTU the radio agreed to.
    pub async fn connect(
        &self,
        address: &str,
        mtu: u16,
        on_message: impl Fn(LinkMessage) + Send + Sync + 'static,
    ) -> Result<u16, Error> {
        #[derive(Deserialize)]
        struct Answer {
            mtu: u16,
        }
        // On a Mac the channel is the bridge's: its argument only says where it goes, as Tauri's does.
        #[cfg(target_os = "macos")]
        {
            #[derive(serde::Serialize)]
            struct Args<'a> {
                address: &'a str,
                mtu: u16,
                events: &'static str,
            }
            let args = Args {
                address,
                mtu,
                events: macos::CHANNEL,
            };
            let answer: Answer = macos::call("connect", args, Some(Box::new(on_message))).await?;
            Ok(answer.mtu)
        }
        #[cfg(not(target_os = "macos"))]
        {
            #[derive(serde::Serialize)]
            struct Args<'a> {
                address: &'a str,
                mtu: u16,
                events: tauri::ipc::Channel<serde::de::IgnoredAny>,
            }
            let events = tauri::ipc::Channel::new(move |body| {
                if let Ok(message) = body.deserialize::<LinkMessage>() {
                    on_message(message);
                }
                Ok(())
            });
            let args = Args {
                address,
                mtu,
                events,
            };
            let answer: Answer = self.call("connect", args).await?;
            Ok(answer.mtu)
        }
    }

    /// Writes `value` to the radio's RX characteristic, and returns once it is written.
    pub async fn write(&self, address: &str, value: &[u8]) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args<'a> {
            address: &'a str,
            value: &'a [u8],
        }
        self.call::<serde::de::IgnoredAny>("write", Args { address, value })
            .await
            .map(|_| ())
    }

    pub async fn disconnect(&self, address: &str) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args<'a> {
            address: &'a str,
        }
        self.call::<serde::de::IgnoredAny>("disconnect", Args { address })
            .await
            .map(|_| ())
    }

    /// Keeps the links while the phone is locked, or stops: on Android the foreground service; on iOS the radio the
    /// system connects again by itself, and relaunches the app for; on a Mac the radio connected again when it is back.
    pub async fn keep_links(&self, keep: bool) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args {
            keep: bool,
        }
        self.call::<serde::de::IgnoredAny>("keepLinks", Args { keep })
            .await
            .map(|_| ())
    }

    /// Writes a line of the radio log to the system's log (#498): logcat under the tag `PeoplesRadio` on Android, the
    /// unified log under the subsystem `chat.peoples.radio` on iOS and macOS.
    pub async fn log(&self, line: &str) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args<'a> {
            line: &'a str,
        }
        self.call::<serde::de::IgnoredAny>("log", Args { line })
            .await
            .map(|_| ())
    }

    #[cfg(any(target_os = "android", target_os = "ios"))]
    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        command: &str,
        args: impl serde::Serialize,
    ) -> Result<T, Error> {
        self.handle
            .run_mobile_plugin_async(command, args)
            .await
            .map_err(refused)
    }

    #[cfg(target_os = "macos")]
    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        command: &str,
        args: impl serde::Serialize,
    ) -> Result<T, Error> {
        macos::call(command, args, None).await
    }
}

/// A radio on an Android phone's USB port, by cable (#1072): USB host and CDC-ACM, in `UsbSerial.kt`. Only bytes move
/// here; the framing is Rust's (core/crates/meshcore/src/cable.rs). An iPhone gives apps no way to a USB serial device.
#[cfg(target_os = "android")]
impl<R: Runtime> RadioLink<R> {
    /// The USB devices plugged in now that have a CDC-ACM serial interface. Asks nothing.
    pub async fn usb_devices(&self) -> Result<Vec<UsbFound>, Error> {
        #[derive(Deserialize)]
        struct Answer {
            devices: Vec<UsbFound>,
        }
        let answer: Answer = self.call("usbDevices", ()).await?;
        Ok(answer.devices)
    }

    /// Opens the device `name`, after the system's USB dialog when the app may not use it yet: always when `ask`, else
    /// once for each time it is plugged in. What the radio sends goes to `on_message` from then on.
    pub async fn usb_open(
        &self,
        name: &str,
        ask: bool,
        on_message: impl Fn(LinkMessage) + Send + Sync + 'static,
    ) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args<'a> {
            name: &'a str,
            ask: bool,
            events: tauri::ipc::Channel<serde::de::IgnoredAny>,
        }
        let events = tauri::ipc::Channel::new(move |body| {
            if let Ok(message) = body.deserialize::<LinkMessage>() {
                on_message(message);
            }
            Ok(())
        });
        self.call::<serde::de::IgnoredAny>("usbOpen", Args { name, ask, events })
            .await
            .map(|_| ())
    }

    /// Writes `value` to the device `name`, and returns once it is written.
    pub async fn usb_write(&self, name: &str, value: &[u8]) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args<'a> {
            name: &'a str,
            value: &'a [u8],
        }
        self.call::<serde::de::IgnoredAny>("usbWrite", Args { name, value })
            .await
            .map(|_| ())
    }

    pub async fn usb_close(&self, name: &str) -> Result<(), Error> {
        #[derive(serde::Serialize)]
        struct Args<'a> {
            name: &'a str,
        }
        self.call::<serde::de::IgnoredAny>("usbClose", Args { name })
            .await
            .map(|_| ())
    }
}

#[cfg(any(target_os = "android", target_os = "ios"))]
fn refused(error: tauri::plugin::mobile::PluginInvokeError) -> Error {
    match error {
        tauri::plugin::mobile::PluginInvokeError::InvokeRejected(rejected) => Error::Refused {
            code: rejected.code.unwrap_or_else(|| "link".to_owned()),
            message: rejected.message.unwrap_or_default(),
        },
        other => Error::Refused {
            code: "link".to_owned(),
            message: other.to_string(),
        },
    }
}

pub trait RadioLinkExt<R: Runtime> {
    fn radio_link(&self) -> RadioLink<R>;
}

impl<R: Runtime> RadioLinkExt<R> for AppHandle<R> {
    fn radio_link(&self) -> RadioLink<R> {
        self.state::<RadioLink<R>>().inner().clone()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("radio")
        .setup(|app, _api| {
            #[cfg(target_os = "android")]
            let handle = _api.register_android_plugin("chat.peoples.radio", "RadioPlugin")?;
            #[cfg(target_os = "ios")]
            let handle = _api.register_ios_plugin(init_plugin_radio)?;
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let handle = std::marker::PhantomData;
            app.manage(RadioLink::<R> { handle });
            Ok(())
        })
        .build()
}
