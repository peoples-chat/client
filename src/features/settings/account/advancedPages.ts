// SPDX-License-Identifier: AGPL-3.0-only
// The pages under Advanced, the settings home's last row (#530; board 7.9.11), in its order: what most people never need, each
// row with one line. White Noise has them on its settings home (whitenoise-ios/whitenoise-ios/Settings/SettingsView.swift:
// Relays, Profile Keys, Developer Tools; the signer in whitenoise-android's RemoteSignerAccountSection.kt). Its
// "Diagnostics & Improvements" is not offered (#1021). Kept apart from the home's pages: the words of the protocol may be
// used here only.
import { QuarantinedGroupsPage } from "../../groups/lifecycle/QuarantinedGroupsPage";
import { DeveloperPage } from "../system/DeveloperPage";
import { RelaysPage } from "../system/RelaysPage";
import type { SettingsPage } from "./pages";
import { keysPageId, signerPageId } from "./pageIds";
import { ProfileKeyPage, SignerPage } from "./ProfileKeyPage";

export const advancedPages: SettingsPage[] = [
  {
    id: "relays",
    icon: "globe",
    // The row and the page are named as m-relays and s-m-relays draw them (#1057): the page shows other servers too.
    label: "systemSettings.relays-and-servers",
    subtitle: "systemSettings.relays-hint",
    Page: RelaysPage,
  },
  {
    id: keysPageId,
    icon: "key",
    label: "accountSettings.profile-key-and-id",
    // The page is "Back up your profile" (#410, UI spec U8; board 7.9.3), from whichever row it is opened.
    title: "accountSettings.export-account-key",
    // The same page as the profile's "Back up your profile" (#410), which says whether the key was backed up.
    subtitle: "accountSettings.profile-key-and-id-hint",
    Page: ProfileKeyPage,
  },
  // Only for a profile whose key a signer app holds (AdvancedPage).
  {
    id: signerPageId,
    icon: "smartphone",
    label: "accountSettings.signer-app",
    subtitle: "accountSettings.signer-app-hint",
    Page: SignerPage,
  },
  {
    id: "quarantined",
    icon: "shield",
    label: "groupLifecycle.could-not-open",
    subtitle: "groupLifecycle.could-not-open-hint",
    Page: QuarantinedGroupsPage,
  },
  {
    id: "developer",
    icon: "code",
    label: "systemSettings.developer",
    subtitle: "systemSettings.developer-hint",
    Page: DeveloperPage,
  },
];
