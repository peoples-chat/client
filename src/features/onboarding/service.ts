// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// (CreateIdentityServicing): the names of what a sign-up makes. The core makes it (identity/sign_up/).
import type { ProfilePhoto as CorePhoto } from "../../backend/backend";

export interface IdentityAccount {
  accountRef: string;
  accountIdHex: string;
  signedOut: boolean;
}

/** A profile as it is published (Nostr kind 0). */
export interface ProfileMetadata {
  name: string | null;
  displayName: string | null;
  about: string | null;
  picture: string | null;
  banner: string | null;
  nip05: string | null;
  lud16: string | null;
}

/** A photo ready to be uploaded: its `data` is base64. */
export type ProfilePhoto = CorePhoto;
