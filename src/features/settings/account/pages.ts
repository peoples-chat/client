// SPDX-License-Identifier: AGPL-3.0-only
// The pages of the settings, in the order of m-settings. A feature adds its own here; a row without a page is not shown.
import type { ComponentType } from "react";
import type { MessageKey } from "../../../i18n";
import type { IconName } from "../../../ui";
import { DevicesPage } from "../../devices/DevicesPage";
import { QuarantinedGroupsPage } from "../../groups/lifecycle/QuarantinedGroupsPage";
import { PrivacyPage } from "../../lock/PrivacyPage";
import { OwnProfilePage } from "../../profile/OwnProfilePage";
import { BlockedUsersPage } from "../../safety/BlockedUsersPage";
import { DesktopPage } from "../../desktop/DesktopPage";
import { FoldersPage, foldersPageId } from "../../chats/folders";
import { systemSettingsPages } from "../system/pages";
import { AccountPage } from "./AccountPage";
import { AppearancePage } from "./AppearancePage";

export interface SettingsPage {
  id: string;
  icon: IconName;
  label: MessageKey;
  Page: ComponentType;
  /** Only on a phone. */
  phone?: boolean;
  /** Only on a computer. */
  desktop?: boolean;
  /** No hairline under its header on a phone, as m-profile. */
  undivided?: boolean;
}

export const settingsPages: SettingsPage[] = [
  { id: "account", icon: "user", label: "accountSettings.account", Page: AccountPage },
  { id: "profile", icon: "pencil", label: "profile.own", Page: OwnProfilePage, undivided: true },
  { id: "privacy", icon: "lock", label: "lock.privacy", Page: PrivacyPage, phone: true },
  { id: "blocked", icon: "block", label: "safety.blocked", Page: BlockedUsersPage },
  { id: "devices", icon: "computer", label: "devices.title", Page: DevicesPage },
  { id: "appearance", icon: "moon", label: "accountSettings.appearance", Page: AppearancePage },
  { id: foldersPageId, icon: "folder", label: "folders.title", Page: FoldersPage },
  { id: "quarantined", icon: "shield", label: "groupLifecycle.quarantined", Page: QuarantinedGroupsPage },
  { id: "desktop", icon: "window", label: "desktop.page", Page: DesktopPage, desktop: true },
  ...systemSettingsPages,
];
