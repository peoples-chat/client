// SPDX-License-Identifier: AGPL-3.0-only
//! What the core asks of whoever runs it (docs/core-split/README.md, 4.5). A port has no rule in it: its methods say
//! what to do, never whether. The app implements each over Tauri and the system; a test with a script.

pub mod background;
pub mod call_screen;
pub mod desktop;
pub mod events;
pub mod network;
pub mod notices;
pub mod notifier;
pub mod pasteboard;
pub mod picker;
pub mod platform;
pub mod push;

pub use background::{Background, NoBackground};
pub use call_screen::{CallScreen, NoCallScreen};
pub use desktop::{DesktopShell, DesktopSystem};
pub use events::{CoreEvent, EventSink};
pub use network::{Network, PageTells};
pub use notices::{NoNotices, Notices};
pub use pasteboard::{Board, ExpiringClipboard, Pasteboard, SystemPasteboard};
pub use picker::{NoPicker, OpenPanel, Picker};
pub use platform::{NoPlatform, OwnerAuth, Platform};
pub use push::{PermissionAsker, PushDevice};
