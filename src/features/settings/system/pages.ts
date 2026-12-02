// SPDX-License-Identifier: AGPL-3.0-only
// The pages of the system settings, after Appearance (m-settings: "Chats and storage", "Notifications"; m-privacy:
// "Relays and servers"). White Noise's order is SettingsView.swift's: Notifications, Data Usage, Manage Storage, Relays,
// and Developer Tools last. Help (m-settings) is before it, where iOS has "Chat with support" and Android "Help & support".
import { HelpPage } from "../about/HelpPage";
import type { SettingsPage } from "../account/pages";
import { DeveloperPage } from "./DeveloperPage";
import { DiagnosticsPage } from "./DiagnosticsPage";
import { NotificationsPage } from "./NotificationsPage";
import { RelaysPage } from "./RelaysPage";
import { StoragePage } from "./StoragePage";

export const systemSettingsPages: SettingsPage[] = [
  { id: "storage", icon: "database", label: "systemSettings.storage", Page: StoragePage },
  { id: "notifications", icon: "bell", label: "systemSettings.notifications", Page: NotificationsPage },
  { id: "relays", icon: "radio", label: "systemSettings.relays", Page: RelaysPage },
  { id: "diagnostics", icon: "shield-check", label: "systemSettings.diagnostics", Page: DiagnosticsPage },
  { id: "help", icon: "help", label: "help.title", Page: HelpPage },
  { id: "developer", icon: "sliders", label: "systemSettings.developer", Page: DeveloperPage },
];
