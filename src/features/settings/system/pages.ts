// SPDX-License-Identifier: AGPL-3.0-only
// The pages of the system settings, after Appearance (m-settings: "Chats and storage", "Notifications"; m-privacy:
// "Relays and servers"). White Noise's order is SettingsView.swift's: Notifications, Data Usage, Manage Storage, Relays,
// and Developer Tools last. Help (m-settings) is before it, where iOS has "Chat with support" and Android "Help & support".
// White Noise's "Diagnostics & Improvements" is not offered: this app has nowhere to send usage data (#1021), and the
// device's answer stays "no" (docs/safety.md).
import { HelpPage } from "../about/HelpPage";
import type { SettingsPage } from "../account/pages";
import { DeveloperPage } from "./DeveloperPage";
import { NotificationsPage } from "./NotificationsPage";
import { RelaysPage } from "./RelaysPage";
import { StoragePage } from "./StoragePage";

export const systemSettingsPages: SettingsPage[] = [
  { id: "storage", icon: "message", label: "systemSettings.storage", Page: StoragePage },
  { id: "notifications", icon: "bell", label: "systemSettings.notifications", Page: NotificationsPage },
  { id: "relays", icon: "globe", label: "systemSettings.relays", Page: RelaysPage },
  { id: "help", icon: "help", label: "help.title", Page: HelpPage },
  { id: "developer", icon: "code", label: "systemSettings.developer", Page: DeveloperPage },
];
