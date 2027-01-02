// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/DeepLink.swift (url, on our web address),
// whitenoise-ios/whitenoise-ios/Settings/ProfileEditDraftSnapshot.swift (whether the form changed),
// Settings/ProfileEditViewModel.swift (SaveFailure), Profile/ProfileIdentityHeader.swift (how an address is shortened)
// and Profile/ProfileFollowModel.swift (canFollow). The form's rules are the core's (identity/profile_form.rs).
import { commandErrorOf, type ProfileDraft } from "../../backend/backend";
import { webHost } from "../lock/links";

export const shortAddress = (address: string) =>
  address.length > 38 ? `${address.slice(0, 18)}…${address.slice(-19)}` : address;

/**
 * The link of the code and of Share and Copy: the web link of decision 3 in docs/invite-links.md, which a camera without
 * the app opens as the profile page, and the app opens as the profile. White Noise's `marmot://profile/<npub>` is read,
 * not made.
 */
export const profileLink = (npub: string) => `https://${webHost}/${encodeURIComponent(npub)}`;

export function canFollow(accountIdHex: string, localAccountIds: readonly string[]): boolean {
  if (!/^[0-9a-f]{64}$/i.test(accountIdHex)) return false;
  return !localAccountIds.some((id) => id.toLowerCase() === accountIdHex.toLowerCase());
}

/** The form before the profile is read. */
export const emptyDraft: ProfileDraft = { displayName: "", about: "", picture: "", nip05: "", banner: null, lud16: null };

/** Whether the form differs from what is published: then, and only then, there is something to save (5.1.t). */
export const isChanged = (draft: ProfileDraft, published: ProfileDraft): boolean =>
  draft.displayName !== published.displayName ||
  draft.about !== published.about ||
  draft.picture !== published.picture ||
  draft.nip05 !== published.nip05;

export type SaveFailure = "publish" | "tooLarge";

/** The same text would be refused for its size again. */
export const saveFailure = (error: unknown): SaveFailure =>
  commandErrorOf(error)?.code === "EventTooLarge" ? "tooLarge" : "publish";
