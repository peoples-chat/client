// SPDX-License-Identifier: AGPL-3.0-only
//! What a world's page runs on: a computer or a phone, with a double for each port the core is given
//! (docs/core-split/dev-host.md, "The platform"). The page's address says which, in the words the fake back end reads
//! (src/backend/fake/fromUrl.ts), so that an address means the same world with either.

mod system;

use std::{path::Path, sync::Arc};

use pc_domain::{
    CoreBuilder,
    ports::{
        desktop::{DesktopSystem, testing::Scripted},
        platform::PhoneSystem,
    },
};
use serde_json::Value;

use system::System;

/// The device of a world's page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Device {
    Computer(DesktopSystem),
    Phone(PhoneSystem),
}

impl std::fmt::Display for Device {
    /// In the address's own words.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Computer(DesktopSystem::Macos) => "computer=macos",
            Self::Computer(DesktopSystem::Windows) => "computer=windows",
            Self::Computer(DesktopSystem::Linux) => "computer=linux",
            Self::Phone(PhoneSystem::Ios) => "phone=ios",
            Self::Phone(PhoneSystem::Android) => "phone=android",
        })
    }
}

/// What a world is made with besides its scenario.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Options {
    pub(crate) device: Device,
}

impl Default for Options {
    /// A Mac, as the fake is at first.
    fn default() -> Self {
        Self {
            device: Device::Computer(DesktopSystem::Macos),
        }
    }
}

impl Options {
    /// From the parameters of the page's address, each a name with a text: `{ "phone": "android" }` is
    /// `/?phone=android`. An option the dev host does not have is refused, not passed over: the page would show another
    /// device than its address says.
    pub(crate) fn read(asked: &Value) -> Result<Self, String> {
        let asked = match asked {
            Value::Null => return Ok(Self::default()),
            Value::Object(asked) => asked,
            _ => return Err("a world's options are names with a text each".to_owned()),
        };
        let mut phone = None;
        let mut computer = DesktopSystem::Macos;
        for (name, value) in asked {
            let Some(value) = value.as_str() else {
                return Err(format!("the option \"{name}\" is not a text"));
            };
            match name.as_str() {
                "phone" => {
                    phone = Some(match value {
                        "" | "ios" => PhoneSystem::Ios,
                        "android" => PhoneSystem::Android,
                        other => return Err(format!("there is no phone \"{other}\"")),
                    });
                }
                "computer" => {
                    computer = match value {
                        "" | "macos" => DesktopSystem::Macos,
                        "windows" => DesktopSystem::Windows,
                        "linux" => DesktopSystem::Linux,
                        other => return Err(format!("there is no computer \"{other}\"")),
                    };
                }
                other => return Err(format!("the dev host has no option \"{other}\"")),
            }
        }
        // As the fake has it: with `phone` it is a phone, whatever is said of a computer.
        let device = phone.map_or(Device::Computer(computer), Device::Phone);
        Ok(Self { device })
    }
}

/// The folders a computer's user has, under the person's own folder.
pub(crate) const USER_FOLDERS: [&str; 2] = ["Downloads", "Documents"];

/// Gives the core what the device has: the system itself and, on a computer, its shell. `folder` is the person's own.
pub(crate) fn equip(builder: CoreBuilder, device: Device, folder: &Path) -> CoreBuilder {
    let system = Arc::new(System::of(device));
    let builder = builder.owner_auth(system.clone()).platform(system);
    match device {
        Device::Computer(system) => {
            let [downloads, documents] = USER_FOLDERS.map(|name| Some(folder.join(name)));
            builder.desktop_shell(Arc::new(Scripted {
                system,
                downloads,
                documents,
                ..Scripted::default()
            }))
        }
        // A phone's core is given no shell.
        Device::Phone(_) => builder,
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn device(asked: Value) -> Result<Device, String> {
        Options::read(&asked).map(|options| options.device)
    }

    #[test]
    fn a_world_is_a_mac_unless_its_address_says_otherwise() {
        let mac = Device::Computer(DesktopSystem::Macos);
        assert_eq!(device(Value::Null), Ok(mac));
        assert_eq!(device(json!({})), Ok(mac));
        assert_eq!(device(json!({ "computer": "" })), Ok(mac));
        assert_eq!(device(json!({ "computer": "macos" })), Ok(mac));
        assert_eq!(
            device(json!({ "computer": "linux" })),
            Ok(Device::Computer(DesktopSystem::Linux))
        );
        assert_eq!(
            device(json!({ "computer": "windows" })),
            Ok(Device::Computer(DesktopSystem::Windows))
        );
    }

    #[test]
    fn a_phone_is_an_iphone_unless_it_is_an_android_phone() {
        let iphone = Device::Phone(PhoneSystem::Ios);
        assert_eq!(device(json!({ "phone": "" })), Ok(iphone));
        assert_eq!(device(json!({ "phone": "ios" })), Ok(iphone));
        assert_eq!(
            device(json!({ "phone": "android" })),
            Ok(Device::Phone(PhoneSystem::Android))
        );
        // A phone, whatever is said of a computer.
        assert_eq!(
            device(json!({ "computer": "linux", "phone": "" })),
            Ok(iphone)
        );
    }

    #[test]
    fn what_the_dev_host_does_not_have_is_refused_by_name() {
        let refused = |asked| device(asked).expect_err("refused");
        assert_eq!(
            refused(json!({ "phone": "symbian" })),
            "there is no phone \"symbian\""
        );
        assert_eq!(
            refused(json!({ "computer": "amiga" })),
            "there is no computer \"amiga\""
        );
        assert_eq!(
            refused(json!({ "phone": "", "notifications": "denied" })),
            "the dev host has no option \"notifications\""
        );
        assert_eq!(
            refused(json!({ "phone": true })),
            "the option \"phone\" is not a text"
        );
        assert_eq!(
            refused(json!(["phone"])),
            "a world's options are names with a text each"
        );
    }
}
