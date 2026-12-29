// SPDX-License-Identifier: AGPL-3.0-only
//! What a world's page runs on: a computer or a phone, with a double for each port the core is given
//! (docs/core-split/dev-host.md, "The platform"). The page's address says which, in the words the fake back end reads
//! (src/backend/fake/fromUrl.ts), so that an address means the same world with either.

mod background;
mod call_screen;
mod clipboard;
mod notifications;
mod picker;
mod push;
mod radio;
mod shell;
mod system;
mod updater;

use std::{path::Path, sync::Arc};

use call_screen::CallScreen;
use clipboard::Clipboard;
use notifications::Notifications;
use pc_domain::{
    Core, CoreBuilder,
    calls::{MediaEngine, fake_media::FakeMedia, media::NoEngine},
    identity::key_export::clipboard::SecretCopies,
    media::share::PhotoAccess,
    notify::push::{PushPlatform, PushServerConfig},
    ports::{
        Board, SystemPasteboard,
        desktop::DesktopSystem,
        picker::PickerError,
        platform::PhoneSystem,
        push::{DeviceEvent, Permission, Unavailable},
    },
    radio::MockMesh,
    updates::{UpdateSource, UpdatesOff},
};
use picker::{Library, Picker};
use push::{PushBuild, PushService, Token};
use serde_json::Value;
use shell::Shell;
use system::System;
use tokio::{sync::mpsc, task::JoinHandle};
use updater::{Checks, Updater};

/// The device of a world's page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Device {
    Computer(DesktopSystem),
    Phone(PhoneSystem),
}

/// What a world is made with besides its scenario.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Options {
    pub(crate) device: Device,
    /// Whether a phone's owner lets the app notify. A computer is not asked.
    notifications: Permission,
    /// A phone's build with push; none, as every build until there is a push server, has no push.
    push: Option<PushBuild>,
    /// What the checks of a computer's updater find, or why its build has none. A phone's never has one.
    updater: Result<Checks, UpdatesOff>,
    /// The link the system opened the app with, which the page takes once.
    link: Option<String>,
    /// Whether the build has an engine for its calls' sound and pictures.
    calls: bool,
    /// Whether the user of a computer has nothing to choose in its open panel but one film, too large to send.
    long_video: bool,
    /// A phone's photo library: how much of it its owner lets the app see, and whether it keeps a picture.
    library: Library,
    /// Whether link previews are on, on this device. They are off on a new install.
    pub(crate) previews: bool,
    /// Whether nobody answered the device's question about diagnostics yet, as on a new install. At first somebody
    /// declined, as the fake has it.
    pub(crate) diagnostics_unanswered: bool,
}

impl Default for Options {
    /// A Mac, as the fake is at first. On a phone nobody was asked about notifications yet.
    fn default() -> Self {
        Self {
            device: Device::Computer(DesktopSystem::Macos),
            notifications: Permission::NotDetermined,
            push: None,
            updater: Ok(Checks::Nothing),
            link: None,
            calls: true,
            long_video: false,
            library: Library::default(),
            previews: false,
            diagnostics_unanswered: false,
        }
    }
}

impl Options {
    /// The device a scenario is built on for a snapshot: a Mac whose build has no updater. A build with one checks
    /// for a newer version when it starts and keeps when it did, so the device of every world from the snapshot would
    /// have checked already, and would not check at its own start.
    pub(crate) fn of_a_snapshot_s_builder() -> Self {
        Self {
            updater: Err(UpdatesOff::NotInBuild),
            ..Self::default()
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
        })?;
        formatter.write_str(match self.push {
            None => "",
            Some(PushBuild {
                lacks: Some(Unavailable::GooglePlayServices),
                ..
            }) => "&pushBuild=no-play",
            Some(PushBuild { lacks: Some(_), .. }) => "&pushBuild=no-firebase",
            Some(PushBuild {
                token: Token::Gives,
                ..
            }) => "&pushBuild",
            Some(PushBuild {
                token: Token::Never,
                ..
            }) => "&pushBuild=no-token",
            Some(PushBuild {
                token: Token::Fails,
                ..
            }) => "&pushBuild=token-fails",
        })?;
        match (&self.updater, self.device) {
            (Ok(Checks::Find(version)), _) => write!(formatter, "&update={version}")?,
            (Ok(Checks::FailOnce), _) => formatter.write_str("&update=fail")?,
            (Err(off), Device::Computer(_)) => write!(formatter, "&updater={}", word(*off))?,
            // A phone has none whatever is said, and a computer's that finds nothing newer is not said.
            (Err(_), Device::Phone(_)) | (Ok(Checks::Nothing), _) => {}
        }
        if let Some(link) = &self.link {
            write!(formatter, "&link={link}")?;
        }
        formatter.write_str(if self.calls { "" } else { "&calls=none" })?;
        formatter.write_str(if self.long_video {
            "&dialog=long-video"
        } else {
            ""
        })?;
        formatter.write_str(match self.library.access {
            PhotoAccess::Full => "",
            PhotoAccess::Limited => "&photos=limited",
            PhotoAccess::Denied => "&photos=denied",
        })?;
        formatter.write_str(match self.library.refuses {
            None => "",
            Some(PickerError::Denied) => "&save=denied",
            Some(_) => "&save=failed",
        })?;
        formatter.write_str(if self.previews { "&previews" } else { "" })?;
        formatter.write_str(if self.diagnostics_unanswered {
            "&diagnostics=ask"
        } else {
            ""
        })
    }
}

/// Why a build has no updater, in the front end's word, which is an address's.
fn word(off: UpdatesOff) -> &'static str {
    match off {
        UpdatesOff::NotInBuild => "notInBuild",
        UpdatesOff::NoKey => "noKey",
        UpdatesOff::PackageManaged => "packageManaged",
        UpdatesOff::Proxy => "proxy",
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
        let mut push = None;
        let mut checks = Checks::Nothing;
        let mut off = None;
        let mut link = None;
        let mut calls = true;
        let mut long_video = false;
        let mut library = Library::default();
        let mut previews = false;
        let mut diagnostics_unanswered = false;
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
                "pushBuild" => {
                    let (token, lacks) = match value {
                        "" => (Token::Gives, None),
                        "no-token" => (Token::Never, None),
                        "token-fails" => (Token::Fails, None),
                        "no-play" => (Token::Gives, Some(Unavailable::GooglePlayServices)),
                        "no-firebase" => (Token::Gives, Some(Unavailable::Firebase)),
                        other => return Err(format!("there is no pushBuild \"{other}\"")),
                    };
                    push = Some(PushBuild { token, lacks });
                }
                "update" => {
                    checks = match value {
                        "" => return Err("there is no update \"\"".to_owned()),
                        "fail" => Checks::FailOnce,
                        version => Checks::Find(version.to_owned()),
                    };
                }
                "updater" => {
                    let reasons = [
                        UpdatesOff::NotInBuild,
                        UpdatesOff::NoKey,
                        UpdatesOff::PackageManaged,
                        UpdatesOff::Proxy,
                    ];
                    let Some(reason) = reasons.into_iter().find(|off| word(*off) == value) else {
                        return Err(format!("there is no updater \"{value}\""));
                    };
                    off = Some(reason);
                }
                "link" => link = Some(value.to_owned()),
                "calls" => {
                    if value != "none" {
                        return Err(format!("there is no calls \"{value}\""));
                    }
                    calls = false;
                }
                // A computer always has its open panel: the word alone says what every world on a computer is.
                "dialog" => {
                    long_video = match value {
                        "" => false,
                        "long-video" => true,
                        other => return Err(format!("there is no dialog \"{other}\"")),
                    };
                }
                "photos" => {
                    library.access = match value {
                        "full" => PhotoAccess::Full,
                        "limited" => PhotoAccess::Limited,
                        "denied" => PhotoAccess::Denied,
                        other => return Err(format!("there is no photos \"{other}\"")),
                    };
                }
                "save" => {
                    library.refuses = Some(match value {
                        "denied" => PickerError::Denied,
                        "failed" => PickerError::Native,
                        other => return Err(format!("there is no save \"{other}\"")),
                    });
                }
                "previews" => {
                    if !value.is_empty() {
                        return Err(format!("there is no previews \"{value}\""));
                    }
                    previews = true;
                }
                "diagnostics" => {
                    if value != "ask" {
                        return Err(format!("there is no diagnostics \"{value}\""));
                    }
                    diagnostics_unanswered = true;
                }
                other => return Err(format!("the dev host has no option \"{other}\"")),
            }
        }
        // As the fake has it: with `phone` it is a phone, whatever is said of a computer.
        let device = phone.map_or(Device::Computer(computer), Device::Phone);
        // And a computer has nobody to ask and no push service: the options say nothing there. Nor does an iPhone
        // lack what only Android needs for push.
        let (notifications, push) = match device {
            Device::Phone(PhoneSystem::Android) => (notifications, push),
            Device::Phone(PhoneSystem::Ios) => (
                notifications,
                push.map(|build| PushBuild {
                    lacks: None,
                    ..build
                }),
            ),
            Device::Computer(_) => (Permission::NotDetermined, None),
        };
        // A phone has no open panel, and a computer no photo library.
        let long_video = long_video && matches!(device, Device::Computer(_));
        let library = match device {
            Device::Phone(_) => library,
            Device::Computer(_) => Library::default(),
        };
        // Only the direct downloads for computers have an updater (docs/updates.md), and one that is off checks
        // nothing.
        let updater = match (device, off) {
            (Device::Phone(_), _) => Err(UpdatesOff::NotInBuild),
            (Device::Computer(_), Some(off)) => Err(off),
            (Device::Computer(_), None) => Ok(checks),
        };
        Ok(Self {
            device,
            notifications,
            push,
            updater,
            link,
            calls,
            long_video,
            library,
            previews,
            diagnostics_unanswered,
        })
    }
}

/// The folders a computer's user has, under the person's own folder.
pub(crate) const USER_FOLDERS: [&str; 2] = ["Downloads", "Documents"];

/// The push server a world's build with push names: the key that pc-domain's own tests of push name. No push server
/// is in a world, so what a phone registers for it is left on the world's relay and stays there.
const PUSH_SERVER_PUBKEY_HEX: &str =
    "73a4996bd18de19f6ac5f6ad42f5f2671eba6e5b739ea9695f07b00b0693fc04";

/// A core that has what its device has, before it is built.
pub(crate) struct Equipped {
    builder: CoreBuilder,
    /// What a phone's push service says without being asked.
    said: Option<mpsc::UnboundedReceiver<DeviceEvent>>,
}

/// Gives the core what the device has: the system itself, the build's updater and its engine for calls; on a computer
/// its shell, and on a phone its notifications and, in a build with push, its push service. `folder` is the person's
/// own; `relay`, `media` and the radios' `mesh` are the world's.
pub(crate) fn equip(
    builder: CoreBuilder,
    options: Options,
    folder: &Path,
    relay: &str,
    media: &FakeMedia,
    mesh: &MockMesh,
) -> Equipped {
    let system = Arc::new(System::of(options.device, options.link));
    let updater = options.updater.map(|checks| {
        let updater: Arc<dyn UpdateSource> = Arc::new(Updater::new(checks));
        updater
    });
    let builder = builder
        .owner_auth(system.clone())
        .platform(system)
        .update_source(updater);
    // Always one of its own: a core that is given none has the build's, which is the real one, with the microphone
    // and public servers, whenever the dev host is built together with the app.
    let engine: Arc<dyn MediaEngine> = if options.calls {
        media.engine()
    } else {
        Arc::new(NoEngine)
    };
    let builder = builder
        .media_engine(engine)
        .radio_ports(radio::near(options.device, mesh));
    // Only an Apple system counts the changes of its clipboard.
    let clipboard = Clipboard::default();
    let counted = matches!(
        options.device,
        Device::Computer(DesktopSystem::Macos) | Device::Phone(PhoneSystem::Ios)
    );
    let pasteboard = counted.then(|| -> SystemPasteboard { Arc::new(clipboard.clone()) });
    let builder = builder.pasteboard(pasteboard);
    let system = match options.device {
        Device::Computer(system) => {
            // A computer's core puts a key there and takes it off again; a phone's system does both.
            let opened = move || -> Option<Box<dyn Board>> { Some(Box::new(clipboard.clone())) };
            let builder = builder
                .secret_clipboard(Some(SecretCopies::board(opened)))
                .desktop_shell(Arc::new(Shell::of(system, folder, USER_FOLDERS)))
                .picker(Arc::new(Picker::of(system, folder, options.long_video)));
            return Equipped {
                builder,
                said: None,
            };
        }
        // A phone's core is given no shell.
        Device::Phone(system) => system,
    };
    let notifications = Arc::new(Notifications::new(options.notifications));
    let builder = builder
        .secret_clipboard(Some(SecretCopies::System(Arc::new(clipboard))))
        .phone_call_screen(Arc::new(CallScreen::default()))
        .picker(Arc::new(Picker::of_phone(folder, options.library)))
        .notifier(notifications.clone())
        .push_platform(match system {
            PhoneSystem::Ios => PushPlatform::Apns,
            PhoneSystem::Android => PushPlatform::Fcm,
        });
    // Only Android has a service that keeps the app connected while it is away.
    let builder = match system {
        PhoneSystem::Android => {
            builder.background(Arc::new(background::Service::new(notifications.clone())))
        }
        PhoneSystem::Ios => builder,
    };
    match options.push {
        // As the app gives its core what its build has (src-tauri/src/push/mod.rs): without push, the system's
        // question about notifications is the core's to ask.
        None => Equipped {
            builder: builder.permission_asker(notifications),
            said: None,
        },
        Some(build) => {
            let (service, said) = PushService::new(notifications, build, system);
            let server = PushServerConfig {
                server_pubkey_hex: PUSH_SERVER_PUBKEY_HEX.to_owned(),
                relay_hint: relay.to_owned(),
            };
            Equipped {
                builder: builder
                    .push_device(Arc::new(service), Some(server))
                    .push_relay(Some(relay.to_owned())),
                said: Some(said),
            }
        }
    }
}

impl Equipped {
    /// Builds the core, and does what the app does once its core is built (src-tauri/src/lib.rs): a computer's shell
    /// is opened, so its user's choices are read and the tray and the menu bar drawn, and the core is told what a
    /// phone's push service says. Nothing of the core runs yet.
    pub(crate) fn build(self) -> (Core, Wires) {
        let core = self.builder.build();
        pc_domain::session::desktop::open(&core);
        let wires = self.said.map(|mut said| {
            let core = core.clone();
            tokio::spawn(async move {
                while let Some(event) = said.recv().await {
                    core.push_device_event(event);
                }
            })
        });
        (core, Wires(wires.into_iter().collect()))
    }
}

/// What carries to a core what its device says without being asked. The core holds the device and a wire holds the
/// core, so neither would end by itself: the wires end when whoever holds this lets go of it.
pub(crate) struct Wires(Vec<JoinHandle<()>>);

impl Drop for Wires {
    fn drop(&mut self) {
        for wire in &self.0 {
            wire.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use pc_domain::ports::Platform as _;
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
            push: None,
            updater: Err(UpdatesOff::NotInBuild),
            link: None,
            calls: true,
            long_video: false,
            library: Library::default(),
            previews: false,
            diagnostics_unanswered: false,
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
    fn a_phone_s_build_has_no_push_unless_the_address_says_which_it_has() {
        let read = |asked| Options::read(&asked).expect("read");
        let build = |asked| read(asked).push;
        let gives = Some(PushBuild {
            token: Token::Gives,
            lacks: None,
        });
        assert_eq!(build(json!({ "phone": "" })), None);
        assert_eq!(build(json!({ "phone": "", "pushBuild": "" })), gives);
        let never = build(json!({ "phone": "", "pushBuild": "no-token" }));
        assert_eq!(never.map(|build| build.token), Some(Token::Never));
        let fails = build(json!({ "phone": "", "pushBuild": "token-fails" }));
        assert_eq!(fails.map(|build| build.token), Some(Token::Fails));
        // Only an Android phone can lack something for push.
        for (says, lacks) in [
            ("no-play", Unavailable::GooglePlayServices),
            ("no-firebase", Unavailable::Firebase),
        ] {
            let android = read(json!({ "phone": "android", "pushBuild": says }));
            assert_eq!(android.push.and_then(|build| build.lacks), Some(lacks));
            assert_eq!(
                android.to_string(),
                format!("phone=android&pushBuild={says}")
            );
            assert_eq!(build(json!({ "phone": "", "pushBuild": says })), gives);
        }
        // A computer has no push service: the same world with or without it.
        assert_eq!(read(json!({ "pushBuild": "" })), Options::default());
        let iphone = json!({ "phone": "", "notifications": "granted", "pushBuild": "no-token" });
        assert_eq!(
            read(iphone).to_string(),
            "phone=ios&notifications=granted&pushBuild=no-token"
        );
    }

    #[test]
    fn a_computer_s_updater_finds_nothing_newer_unless_the_address_says_what_it_finds_or_that_there_is_none()
     {
        let read = |asked| Options::read(&asked).expect("read");
        let updater = |asked| read(asked).updater;
        assert_eq!(updater(json!({})), Ok(Checks::Nothing));
        assert_eq!(
            updater(json!({ "update": "0.2.0" })),
            Ok(Checks::Find("0.2.0".to_owned()))
        );
        assert_eq!(updater(json!({ "update": "fail" })), Ok(Checks::FailOnce));
        for (says, off) in [
            ("notInBuild", UpdatesOff::NotInBuild),
            ("noKey", UpdatesOff::NoKey),
            ("packageManaged", UpdatesOff::PackageManaged),
            ("proxy", UpdatesOff::Proxy),
        ] {
            let linux = read(json!({ "computer": "linux", "updater": says }));
            assert_eq!(linux.updater, Err(off));
            assert_eq!(linux.to_string(), format!("computer=linux&updater={says}"));
            // One that is off checks nothing: the same world whatever its checks would find.
            let both = json!({ "computer": "linux", "updater": says, "update": "0.2.0" });
            assert_eq!(read(both), linux);
        }
        // A phone's store updates it, whatever the address says.
        let iphone = read(json!({ "phone": "" }));
        assert_eq!(iphone.updater, Err(UpdatesOff::NotInBuild));
        let told = json!({ "phone": "", "update": "0.2.0", "updater": "noKey" });
        assert_eq!(read(told), iphone);
        assert_eq!(iphone.to_string(), "phone=ios");
        assert_eq!(
            read(json!({ "update": "0.2.0" })).to_string(),
            "computer=macos&update=0.2.0"
        );
        assert_eq!(
            read(json!({ "update": "fail" })).to_string(),
            "computer=macos&update=fail"
        );
    }

    #[test]
    fn a_world_s_app_was_opened_with_the_link_its_address_names() {
        let read = |asked| Options::read(&asked).expect("read");
        assert_eq!(read(json!({})).link, None);
        let link = "https://on.peoples.chat/npub1abc#AAAA";
        for device in [
            json!({ "link": link }),
            json!({ "phone": "", "link": link }),
        ] {
            let options = read(device);
            assert_eq!(options.link.as_deref(), Some(link));
            assert!(options.to_string().ends_with(&format!("&link={link}")));
            // The page takes it once.
            let system = System::of(options.device, options.link);
            assert_eq!(system.take_opened_link().as_deref(), Some(link));
            assert_eq!(system.take_opened_link(), None);
        }
    }

    #[test]
    fn a_world_s_build_has_an_engine_for_calls_unless_its_address_says_it_has_none() {
        let read = |asked| Options::read(&asked).expect("read");
        assert!(read(json!({})).calls);
        assert!(read(json!({ "phone": "android" })).calls);
        let none = read(json!({ "computer": "linux", "calls": "none" }));
        assert!(!none.calls);
        assert_eq!(none.to_string(), "computer=linux&calls=none");
        let refused = Options::read(&json!({ "calls": "" })).expect_err("refused");
        assert_eq!(refused, "there is no calls \"\"");
    }

    #[test]
    fn a_computer_s_user_has_files_to_choose_or_one_film_too_large_to_send() {
        let read = |asked| Options::read(&asked).expect("read");
        assert!(!read(json!({})).long_video);
        // The word alone is what every computer is.
        let named = read(json!({ "dialog": "" }));
        assert_eq!(named, read(json!({})));
        let long = read(json!({ "computer": "windows", "dialog": "long-video" }));
        assert!(long.long_video);
        assert_eq!(long.to_string(), "computer=windows&dialog=long-video");
        // A phone has no open panel.
        let phone = read(json!({ "phone": "", "dialog": "long-video" }));
        assert_eq!(phone, read(json!({ "phone": "" })));
        let refused = Options::read(&json!({ "dialog": "short" })).expect_err("refused");
        assert_eq!(refused, "there is no dialog \"short\"");
    }

    #[test]
    fn a_phone_s_photo_library_is_as_its_address_says() {
        let read = |asked| Options::read(&asked).expect("read");
        assert_eq!(read(json!({ "phone": "" })).library, Library::default());
        assert_eq!(
            read(json!({ "phone": "", "photos": "full" })),
            read(json!({ "phone": "" }))
        );
        let some = read(json!({ "phone": "android", "photos": "limited", "save": "denied" }));
        assert_eq!(some.library.access, PhotoAccess::Limited);
        assert_eq!(some.library.refuses, Some(PickerError::Denied));
        assert_eq!(some.to_string(), "phone=android&photos=limited&save=denied");
        let none = read(json!({ "phone": "", "photos": "denied", "save": "failed" }));
        assert_eq!(none.to_string(), "phone=ios&photos=denied&save=failed");
        // A computer has no photo library.
        assert_eq!(
            read(json!({ "photos": "denied", "save": "failed" })),
            read(json!({}))
        );
        let refused = |asked| Options::read(&asked).expect_err("refused");
        assert_eq!(
            refused(json!({ "phone": "", "photos": "some" })),
            "there is no photos \"some\""
        );
        assert_eq!(
            refused(json!({ "phone": "", "save": "" })),
            "there is no save \"\""
        );
    }

    #[test]
    fn a_world_s_device_has_the_settings_its_address_says() {
        let read = |asked| Options::read(&asked).expect("read");
        let plain = read(json!({}));
        assert!(!plain.previews && !plain.diagnostics_unanswered);
        let set = read(json!({ "previews": "", "diagnostics": "ask" }));
        assert!(set.previews && set.diagnostics_unanswered);
        assert_eq!(set.to_string(), "computer=macos&previews&diagnostics=ask");
        let refused = |asked| Options::read(&asked).expect_err("refused");
        assert_eq!(
            refused(json!({ "previews": "on" })),
            "there is no previews \"on\""
        );
        assert_eq!(
            refused(json!({ "diagnostics": "" })),
            "there is no diagnostics \"\""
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
            refused(json!({ "phone": "", "notifications": "maybe" })),
            "there is no permission \"maybe\""
        );
        assert_eq!(
            refused(json!({ "phone": "", "pushBuild": "maybe" })),
            "there is no pushBuild \"maybe\""
        );
        assert_eq!(
            refused(json!({ "phone": "", "wall": "" })),
            "the dev host has no option \"wall\""
        );
        assert_eq!(refused(json!({ "update": "" })), "there is no update \"\"");
        assert_eq!(
            refused(json!({ "updater": "broken" })),
            "there is no updater \"broken\""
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
