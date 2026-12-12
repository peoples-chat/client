// SPDX-License-Identifier: AGPL-3.0-only
// The pages of the settings, in the order of the settings home and Advanced (UI spec U13, #415). A feature adds its own
// here; a row without a page is not shown. Where each page's row is: `pageIds.ts`.
import type { ComponentType } from "react";
import type { MessageKey } from "../../../i18n";
import type { IconName } from "../../../ui";
import { DevicesPage } from "../../devices/DevicesPage";
import { SyncStatusPage } from "../../devices/SyncStatusPage";
import { PrivacyPage } from "../../lock/PrivacyPage";
import { OwnProfilePage } from "../../profile/OwnProfilePage";
import { BlockedUsersPage } from "../../safety/BlockedUsersPage";
import { DesktopPage } from "../../desktop/DesktopPage";
import { PairRadioPage } from "../../radio/PairRadioPage";
import { pairRadioPageId, RadioPage, radioPageId } from "../../radio/RadioPage";
import { RadioPrivacyPage, radioPrivacyPageId } from "../../radio/RadioPrivacy";
import { RadioLogPage, radioLogPageId } from "../../radio/RadioLog";
import { ThisRadioPage, thisRadioPageId } from "../../radio/ThisRadio";
import { HelpPage } from "../about/HelpPage";
import { NotificationsPage } from "../system/NotificationsPage";
import { StoragePage } from "../system/StoragePage";
import { AdvancedPage } from "./AdvancedPage";
import { advancedPages } from "./advancedPages";
import { AppearancePage } from "./AppearancePage";
import { advancedPageId, blockedPageId, parentOf, privacyPageId, profilePageId, syncStatusPageId } from "./pageIds";

export interface SettingsPage {
  id: string;
  icon: IconName;
  label: MessageKey;
  /** The page's title, where it is not its row's label. */
  title?: MessageKey;
  /** The line under its row. */
  subtitle?: MessageKey;
  /** A home row whose line is shown beside the pane too, where the home's rows have one line (d-settings). */
  hintBeside?: boolean;
  Page: ComponentType;
  /** Only on a phone. */
  phone?: boolean;
  /** Only on a computer. */
  desktop?: boolean;
  /** No hairline under its header on a phone, as m-profile. */
  undivided?: boolean;
  /** Only where the device can pair a radio. */
  radio?: boolean;
}

export const settingsPages: SettingsPage[] = [
  // Opened by the profile row at the top of the home, not by a row of its own (m-settings).
  { id: profilePageId, icon: "user", label: "profile.own", Page: OwnProfilePage, undivided: true },
  // The home (U13, boards 7.9.1 and 7.9.13): "Invite people" (not a page) first, then Linked devices, Notifications,
  // Appearance, Privacy, Chats and storage, Radio, Desktop on a computer, Help, and Advanced (#530).
  { id: "devices", icon: "computer", label: "devices.title", Page: DevicesPage },
  // Linked devices' "Sync status" row (#424, UI spec U35; board 7.9.15).
  { id: syncStatusPageId, icon: "activity", label: "devices.sync-status", Page: SyncStatusPage },
  { id: "notifications", icon: "bell", label: "systemSettings.notifications", Page: NotificationsPage },
  { id: "appearance", icon: "moon", label: "accountSettings.appearance", Page: AppearancePage },
  { id: privacyPageId, icon: "lock", label: "lock.privacy", Page: PrivacyPage },
  // Privacy's first row, with its count (m-privacy, d-settings).
  { id: blockedPageId, icon: "block", label: "safety.blocked", Page: BlockedUsersPage },
  { id: "storage", icon: "message", label: "systemSettings.storage", Page: StoragePage },
  // Only where the device can pair a radio (#1031): over USB on a computer, for now.
  { id: radioPageId, icon: "radio", label: "radio.title", Page: RadioPage, radio: true },
  // Opened from Radio.
  { id: pairRadioPageId, icon: "plus", label: "radio.pair", Page: PairRadioPage, radio: true },
  // Opened from Radio (#1032).
  { id: radioPrivacyPageId, icon: "eye", label: "radio.privacy-title", Page: RadioPrivacyPage, radio: true },
  // The radio card's chevron (#1071).
  { id: thisRadioPageId, icon: "info", label: "radio.this-title", Page: ThisRadioPage, radio: true },
  // This radio → Advanced (#498).
  { id: radioLogPageId, icon: "file", label: "radio.log-title", Page: RadioLogPage, radio: true },
  // The ninth row, on a computer only (U13).
  { id: "desktop", icon: "window", label: "desktop.page", Page: DesktopPage, desktop: true },
  { id: "help", icon: "help", label: "help.title", Page: HelpPage },
  // The home's last row, after Help (#530, Brian's decision overriding U13, which had it as Privacy's last row; board
  // 7.9.11), and its pages. Its hint is shown on a computer too, as it was on Privacy.
  {
    id: advancedPageId,
    icon: "sliders",
    label: "accountSettings.advanced",
    subtitle: "accountSettings.advanced-hint",
    hintBeside: true,
    Page: AdvancedPage,
  },
  ...advancedPages,
];

/** Whether the page can be shown on this kind of device. */
export const fitsDevice = (page: SettingsPage, phone: boolean) => (!page.phone || phone) && (!page.desktop || !phone);

/** The rows of the settings home, below the profile row. `radio`: the device can pair a radio. */
export const homePages = (phone: boolean, radio = false) =>
  settingsPages.filter(
    (page) =>
      page.id !== profilePageId && parentOf(page.id) === null && fitsDevice(page, phone) && (radio || !page.radio),
  );

/** The rows of a page that opens other pages. */
export const pagesWithin = (parent: string, phone: boolean) =>
  settingsPages.filter((page) => parentOf(page.id) === parent && fitsDevice(page, phone));
