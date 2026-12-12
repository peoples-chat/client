// SPDX-License-Identifier: AGPL-3.0-only
// Where each settings page is reached from (UI spec U13, #415): the profile row opens the profile; Privacy's first row
// opens Blocked (m-privacy). Advanced, which holds what most people never need (the servers, the profile key, the signer
// app, the quarantined groups and the developer tools), is the home's last row (#530, Brian: "It makes no sense to have
// advanced under privacy."). Kept apart from the pages themselves, so that a feature can open one without importing them
// all.
import type { Navigation } from "../../../app/navigation";

export const profilePageId = "profile";
export const keysPageId = "keys";
export const privacyPageId = "privacy";
export const advancedPageId = "advanced";
export const signerPageId = "signer";
export const blockedPageId = "blocked";
/** What each chat waits for on the account's devices (#424, UI spec U35). */
export const syncStatusPageId = "sync-status";

/** The page a page is opened from; one not named here is a row of the settings home. */
export const pageParents: Readonly<Record<string, string>> = {
  // The first row of Privacy (m-privacy, d-settings).
  [blockedPageId]: privacyPageId,
  // Linked devices' "Sync status" row (#424, board 7.9.4), also opened by the chat list's notice card and a link's summary.
  [syncStatusPageId]: "devices",
  // Pairing a radio is opened from Radio (#1031).
  "radio-pair": "radio",
  // Radio and privacy too (#1032).
  "radio-privacy": "radio",
  // And This radio, behind the radio card's chevron (#1071).
  "radio-this": "radio",
  // The radio log, under This radio's Advanced (#498).
  "radio-log": "radio-this",
  // Advanced (board 7.9.11), in its order.
  relays: advancedPageId,
  [keysPageId]: advancedPageId,
  [signerPageId]: advancedPageId,
  quarantined: advancedPageId,
  developer: advancedPageId,
};

export const parentOf = (id: string): string | null => pageParents[id] ?? null;

/** Opens a settings page from anywhere, with back leading to where its row is, or to `within` where it has two. */
export function openSettingsPage(navigation: Navigation, id: string, within: string | null = parentOf(id)) {
  navigation.showSection("settings");
  navigation.select(id, within);
}
