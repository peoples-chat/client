// SPDX-License-Identifier: AGPL-3.0-only
//! What a world's page runs on: a computer or a phone, with a double for each port the core is given
//! (docs/core-split/dev-host.md, "The platform"). The page's address says which, in the words the fake back end reads
//! (src/backend/fake/fromUrl.ts), so that an address means the same world with either.

mod notifications;
mod system;

use std::{path::Path, sync::Arc};

use notifications::Notifications;
use pc_domain::{
    CoreBuilder,
    notify::push::PushPlatform,
    ports::{
        desktop::{DesktopSystem, testing::Scripted},
        platform::PhoneSystem,
        push::Permission,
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

/// What a world is made with besides its scenario.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Options {
    pub(crate) device: Device,
    /// Whether a phone's owner lets the app notify. A computer is not asked.
    notifications: Permission,
}

impl Default for Options {
    /// A Mac, as the fake is at first. On a phone nobody was asked about notifications yet.
    fn default() -> Self {
        Self {
            device: Device::Computer(DesktopSystem::Macos),
            notifications: Permission::NotDetermined,
        }
    }
}

impl std::fmt::Display for Options {
    /// As an address says them.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self.device {
            Device::Computer(DesktopSystem::Macos) => "computer=macos",
            Device::Computer(DesktopSystem::Windows) => "computer=windows",
            Device::Computer(DesktopSystem::Linux) => "computer=linux",
            Device::Phone(PhoneSystem::Ios) => "phone=ios",
            Device::Phone(PhoneSystem::Android) => "phone=android",
        })?;
        formatter.write_str(match self.notifications {
            Permission::NotDetermined => "",
            Permission::Denied => "&notifications=denied",
            Permission::Granted => "&notifications=granted",
        })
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
        let mut notifications = Permission::NotDetermined;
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
                "notifications" => {
                    notifications = match value {
                        "notDetermined" => Permission::NotDetermined,
                        "denied" => Permission::Denied,
                        "granted" => Permission::Granted,
                        other => return Err(format!("there is no permission \"{other}\"")),
                    };
                }
                other => return Err(format!("the dev host has no option \"{other}\"")),
            }
        }
        // As the fake has it: with `phone` it is a phone, whatever is said of a computer.
        let device = phone.map_or(Device::Computer(computer), Device::Phone);
        // And a computer has nobody to ask: the option says nothing there.
        let notifications = match device {
            Device::Phone(_) => notifications,
            Device::Computer(_) => Permission::NotDetermined,
        };
        Ok(Self {
            device,
            notifications,
        })
    }
}

/// The folders a computer's user has, under the person's own folder.
pub(crate) const USER_FOLDERS: [&str; 2] = ["Downloads", "Documents"];

/// Gives the core what the device has: the system itself; on a computer its shell, and on a phone its notifications.
/// `folder` is the person's own.
pub(crate) fn equip(builder: CoreBuilder, options: Options, folder: &Path) -> CoreBuilder {
    let system = Arc::new(System::of(options.device));
    let builder = builder.owner_auth(system.clone()).platform(system);
    match options.device {
        Device::Computer(system) => {
            let [downloads, documents] = USER_FOLDERS.map(|name| Some(folder.join(name)));
            builder.desktop_shell(Arc::new(Scripted {
                system,
                downloads,
                documents,
                ..Scripted::default()
            }))
        }
        // A phone's core is given no shell. Its build has no push (the fake's has none at first), so the system's
        // question about notifications is the core's to ask.
        Device::Phone(system) => {
            let notifications = Arc::new(Notifications::new(options.notifications));
            builder
                .notifier(notifications.clone())
                .permission_asker(notifications)
                .push_platform(match system {
                    PhoneSystem::Ios => PushPlatform::Apns,
                    PhoneSystem::Android => PushPlatform::Fcm,
                })
        }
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
    fn a_phone_s_owner_was_not_asked_about_notifications_unless_the_address_says_what_they_answered()
     {
        let read = |asked| Options::read(&asked).expect("read");
        let phone = |notifications| Options {
            device: Device::Phone(PhoneSystem::Ios),
            notifications,
        };
        assert_eq!(
            read(json!({ "phone": "" })),
            phone(Permission::NotDetermined)
        );
        assert_eq!(
            read(json!({ "phone": "", "notifications": "notDetermined" })),
            phone(Permission::NotDetermined)
        );
        assert_eq!(
            read(json!({ "phone": "", "notifications": "denied" })),
            phone(Permission::Denied)
        );
        assert_eq!(
            read(json!({ "phone": "", "notifications": "granted" })),
            phone(Permission::Granted)
        );
        // A computer is not asked: the same world with or without it.
        assert_eq!(
            read(json!({ "notifications": "denied" })),
            Options::default()
        );
        // And the words for it, when a world is asked for again as another.
        let android = json!({ "phone": "android", "notifications": "denied" });
        assert_eq!(
            read(android).to_string(),
            "phone=android&notifications=denied"
        );
        assert_eq!(Options::default().to_string(), "computer=macos");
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
            refused(json!({ "phone": "", "notifications": "maybe" })),
            "there is no permission \"maybe\""
        );
        assert_eq!(
            refused(json!({ "phone": "", "pushBuild": "" })),
            "the dev host has no option \"pushBuild\""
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
