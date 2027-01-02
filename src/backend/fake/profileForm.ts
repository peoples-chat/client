// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ProfileEditView.swift (ProfileEditFormFields,
// ProfileEditFieldSeeding) and whitenoise-ios/Shared/ContentSanitizer.swift (profileAddress)
// As the core's identity/profile_form.rs: the form of the own profile.
import type { ProfileCheck, ProfileDraft, UserProfile } from "../backend";
import { displayName, imageUrl, isNonPublicHost, multilineText } from "../../features/onboarding/sanitize";
import { singleLine } from "../../features/chats/text";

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

export function profileDraft(profile: Partial<UserProfile> | null): ProfileDraft {
  if (profile === null) return { displayName: "", about: "", picture: "", nip05: "", banner: null, lud16: null };
  return {
    displayName: displayName(profile.displayName ?? "") ?? displayName(profile.name ?? "") ?? "",
    about: profile.about ?? "",
    picture: profile.picture ?? "",
    nip05: profile.nip05 ?? "",
    banner: profile.banner || null,
    lud16: profile.lud16 || null,
  };
}

/** The form as the page sends it: what it does not edit may be left out. */
type Typed = Omit<ProfileDraft, "banner" | "lud16"> & Partial<Pick<ProfileDraft, "banner" | "lud16">>;

export function checkProfile(draft: Typed): ProfileCheck {
  const name = displayName(draft.displayName);
  const picture = imageUrl(draft.picture);
  const nip05 = profileAddress(draft.nip05);
  const invalid =
    draft.picture.trim() !== "" && picture === null
      ? "picture"
      : draft.nip05.trim() !== "" && nip05 === null
        ? "nip05"
        : null;
  const profile =
    invalid === null && name !== null
      ? {
          name,
          displayName: name,
          about: multilineText(draft.about),
          picture,
          banner: draft.banner ?? null,
          nip05,
          lud16: draft.lud16 ?? null,
        }
      : null;
  return { named: name !== null, invalid, picture, profile };
}
