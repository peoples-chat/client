// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/MessengerCommands.swift (New Chat…,
// SidebarCommands, the Conversation menu's Info), the standard Settings… of a Mac app, and
// whitenoise-linux/app/tray.c (Show and Quit)
//! The menu bar of a Mac and the tray's menu, in the words the page gives. A command goes to the page, which does it.

use serde::{Deserialize, Serialize};
use specta::Type;

/// What a menu item asks the page to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum MenuCommand {
    /// ⌘, on a Mac.
    Settings,
    /// ⌘N.
    NewChat,
    /// ⌃⌘S.
    ToggleSidebar,
    /// The open chat's details.
    ToggleInfo,
}

impl MenuCommand {
    pub const ALL: [Self; 4] = [
        Self::Settings,
        Self::NewChat,
        Self::ToggleSidebar,
        Self::ToggleInfo,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::NewChat => "newChat",
            Self::ToggleSidebar => "toggleSidebar",
            Self::ToggleInfo => "toggleInfo",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|command| command.id() == id)
    }

    /// The key, in Tauri's form.
    pub fn accelerator(self) -> Option<&'static str> {
        match self {
            Self::Settings => Some("Cmd+,"),
            Self::NewChat => Some("Cmd+N"),
            Self::ToggleSidebar => Some("Ctrl+Cmd+S"),
            Self::ToggleInfo => None,
        }
    }
}

/// What the page has on screen, which decides what the menu offers.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MenuState {
    /// The chats are on screen: somebody is signed in and nothing covers them.
    pub messenger: bool,
    /// New chat is open already.
    pub new_chat_open: bool,
    /// A chat is open.
    pub chat_open: bool,
    /// Its details are open.
    pub info_open: bool,
}

impl MenuState {
    /// As White Noise: New Chat only over the chats and while it is not open; Info only for an open chat.
    pub fn enabled(self, command: MenuCommand) -> bool {
        match command {
            MenuCommand::Settings => true,
            MenuCommand::NewChat => self.messenger && !self.new_chat_open,
            MenuCommand::ToggleSidebar => self.messenger,
            MenuCommand::ToggleInfo => self.messenger && self.chat_open,
        }
    }
}

/// The words of the menus and the tray, in the user's language. Until the page gives them, English.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DesktopLabels {
    pub show: String,
    pub quit: String,
    /// The tray's tooltip with unread messages: `{app}` and `{count}` are filled in.
    pub tray_unread: String,
    pub settings: String,
    pub new_chat: String,
    pub file: String,
    pub edit: String,
    pub view: String,
    pub window: String,
    pub conversation: String,
    pub toggle_sidebar: String,
    pub info: String,
    pub hide_info: String,
}

impl Default for DesktopLabels {
    fn default() -> Self {
        Self {
            show: "Show".into(),
            quit: "Quit".into(),
            tray_unread: "{app} · {count} unread".into(),
            settings: "Settings…".into(),
            new_chat: "New Chat…".into(),
            file: "File".into(),
            edit: "Edit".into(),
            view: "View".into(),
            window: "Window".into(),
            conversation: "Conversation".into(),
            toggle_sidebar: "Toggle Sidebar".into(),
            info: "Info".into(),
            hide_info: "Hide Info".into(),
        }
    }
}

impl DesktopLabels {
    pub fn of(&self, command: MenuCommand, state: MenuState) -> &str {
        match command {
            MenuCommand::Settings => &self.settings,
            MenuCommand::NewChat => &self.new_chat,
            MenuCommand::ToggleSidebar => &self.toggle_sidebar,
            MenuCommand::ToggleInfo if state.info_open => &self.hide_info,
            MenuCommand::ToggleInfo => &self.info,
        }
    }
}

/// The ids of the tray's own items.
pub const TRAY_SHOW: &str = "tray-show";
pub const TRAY_QUIT: &str = "tray-quit";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_command_has_an_id_and_mac_keys() {
        for command in MenuCommand::ALL {
            assert_eq!(MenuCommand::from_id(command.id()), Some(command));
        }
        assert_eq!(MenuCommand::from_id(TRAY_SHOW), None);
        assert_eq!(MenuCommand::NewChat.accelerator(), Some("Cmd+N"));
        assert_eq!(MenuCommand::Settings.accelerator(), Some("Cmd+,"));
        assert_eq!(MenuCommand::ToggleSidebar.accelerator(), Some("Ctrl+Cmd+S"));
        assert_eq!(MenuCommand::ToggleInfo.accelerator(), None);
    }

    #[test]
    fn the_menu_offers_what_the_screen_allows() {
        let nothing = MenuState::default();
        assert!(MenuState::default().enabled(MenuCommand::Settings));
        assert!(!nothing.enabled(MenuCommand::NewChat));
        assert!(!nothing.enabled(MenuCommand::ToggleInfo));
        let chats = MenuState {
            messenger: true,
            ..nothing
        };
        assert!(chats.enabled(MenuCommand::NewChat) && chats.enabled(MenuCommand::ToggleSidebar));
        assert!(!chats.enabled(MenuCommand::ToggleInfo));
        let composing = MenuState {
            new_chat_open: true,
            ..chats
        };
        assert!(!composing.enabled(MenuCommand::NewChat));
        let chat = MenuState {
            chat_open: true,
            ..chats
        };
        assert!(chat.enabled(MenuCommand::ToggleInfo));
        let labels = DesktopLabels::default();
        assert_eq!(labels.of(MenuCommand::ToggleInfo, chat), "Info");
        let info = MenuState {
            info_open: true,
            ..chat
        };
        assert_eq!(labels.of(MenuCommand::ToggleInfo, info), "Hide Info");
    }
}
