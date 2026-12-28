// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (profileAddress), Shared/DeepLink.swift (url, on our web address),
// whitenoise-ios/whitenoise-ios/Settings/ProfileEditView.swift (ProfileEditFormFields, ProfileEditMetadataDraft,
// ProfileEditFieldSeeding, ProfileEditDraftSnapshot.swift), Settings/ProfileEditViewModel.swift (SaveFailure), Profile/ProfileIdentityHeader.swift (how an
// address is shortened) and Profile/ProfileFollowModel.swift (canFollow)
import { commandErrorOf, type UserProfile } from "../../backend/backend";
import { displayName, imageUrl, isNonPublicHost, multilineText } from "../onboarding/sanitize";
import { singleLine } from "../chats/text";
import { webHost } from "../lock/links";

/** A well-formed Nostr address (NIP-05) on a public host, as `profile_address` in core/crates/rules/src/address.rs. */
export function profileAddress(raw: string | null | undefined): string | null {
  // Invisible characters are kept there, and then refused; a cut one could be another address.
  const text = singleLine(raw, 255)?.toLowerCase() ?? "";
  if (text.length > 254) return null;
  const [name = "", domain = "", ...more] = text.split("@");
  if (more.length > 0 || !/^[a-z0-9._+-]{1,64}$/.test(name)) return null;
  const labels = domain.split(".");
  const isDomain =
    domain.length <= 253 &&
    labels.length > 1 &&
    labels.every((label) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(label)) &&
    /[a-z]/.test(labels.at(-1) ?? "") &&
    !isNonPublicHost(domain);
  return isDomain ? `${name}@${domain}` : null;
}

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

export interface ProfileDraft {
  displayName: string;
  about: string;
  picture: string;
  nip05: string;
  /** Not edited here, and published again as they are. */
  banner: string | null;
  lud16: string | null;
}

export const emptyDraft: ProfileDraft = { displayName: "", about: "", picture: "", nip05: "", banner: null, lud16: null };

export function draftOf(profile: UserProfile): ProfileDraft {
  return {
    displayName: displayName(profile.displayName ?? "") ?? displayName(profile.name ?? "") ?? "",
    about: profile.about ?? "",
    picture: profile.picture ?? "",
    nip05: profile.nip05 ?? "",
    banner: profile.banner || null,
    lud16: profile.lud16 || null,
  };
}

/** Whether the form differs from what is published: then, and only then, there is something to save (5.1.t). */
export const isChanged = (draft: ProfileDraft, published: ProfileDraft): boolean =>
  draft.displayName !== published.displayName ||
  draft.about !== published.about ||
  draft.picture !== published.picture ||
  draft.nip05 !== published.nip05;

export function invalidField({ picture, nip05 }: ProfileDraft): "picture" | "nip05" | null {
  if (picture.trim() !== "" && imageUrl(picture) === null) return "picture";
  return nip05.trim() !== "" && profileAddress(nip05) === null ? "nip05" : null;
}

/** What is published; `null` while a field is invalid. */
export function publishedProfile(draft: ProfileDraft): UserProfile | null {
  if (invalidField(draft) !== null) return null;
  const name = displayName(draft.displayName);
  return {
    // One field for the name leaves no other name behind.
    name,
    displayName: name,
    about: multilineText(draft.about),
    picture: imageUrl(draft.picture),
    banner: draft.banner,
    nip05: profileAddress(draft.nip05),
    lud16: draft.lud16,
  };
}

export type SaveFailure = "publish" | "tooLarge";

/** The same text would be refused for its size again. */
export const saveFailure = (error: unknown): SaveFailure =>
  commandErrorOf(error)?.code === "EventTooLarge" ? "tooLarge" : "publish";
