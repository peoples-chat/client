// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NostrProfileReference.swift (normalizedNsec),
// whitenoise-mac/whitenoise-mac/Views/Onboarding/OnboardingKeyField.swift (singleLine) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/core/IdentityEntryInput.kt (encrypted secret keys,
// scannedValue)

const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const maxLength = 4096;

function polymod(values: number[]): number {
  let checksum = 1;
  for (const value of values) {
    const top = checksum >> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (const [bit, generator] of generators.entries()) if ((top >> bit) & 1) checksum ^= generator;
  }
  return checksum;
}

/** A private key as NIP-19 writes it, in lower case. `null` for anything else, also with a wrong checksum. */
export function normalizedNsec(raw: string): string | null {
  const text = raw.trim();
  if (text.length > maxLength) return null;
  const lower = text.toLowerCase();
  if (text !== lower && text !== text.toUpperCase()) return null;
  if (!lower.startsWith("nsec1")) return null;
  const values = [...lower.slice("nsec1".length)].map((character) => alphabet.indexOf(character));
  // 32 bytes are 52 groups of five bits, the last with four to spare. Six more are the checksum.
  if (values.length !== 58 || values.includes(-1)) return null;
  const prefix = [..."nsec"].map((letter) => letter.charCodeAt(0));
  const expanded = [...prefix.map((code) => code >> 5), 0, ...prefix.map((code) => code & 31)];
  if (polymod([...expanded, ...values]) !== 1) return null;
  if (((values[51] ?? 0) & 0b1111) !== 0) return null;
  return lower;
}

/** A key copied from a note or a terminal can be wrapped over lines. It has no spaces of its own. */
export const pastedKey = (text: string): string => text.replace(/\s+/g, "");

// NIP-49 copies are not of one length, so only their shape is checked here: the back end opens them (IdentityEntryInput).
const protectedBody = /^ncryptsec1[ac-hj-np-z02-9]{50,300}$/;

/**
 * A password-protected copy of a private key (NIP-49, `ncryptsec1…`) as it was pasted, scanned or read from a file: without
 * spaces, line breaks and a `nostr:` in front, in lower case. `null` for anything else. Whether it opens is the back end's.
 */
export function protectedKey(raw: string): string | null {
  const text = pastedKey(raw);
  if (text.length > maxLength) return null;
  if (text !== text.toLowerCase() && text !== text.toUpperCase()) return null;
  const lower = text.toLowerCase();
  const bare = lower.startsWith("nostr:") ? lower.slice("nostr:".length) : lower;
  return protectedBody.test(bare) ? bare : null;
}

/** What a code or a file holds that the key form takes: a private key, or its protected copy. `null` for anything else. */
export function readKey(raw: string): { kind: "nsec" | "protected"; text: string } | null {
  const text = pastedKey(raw);
  const nsec = normalizedNsec(text.toLowerCase().startsWith("nostr:") ? text.slice("nostr:".length) : text);
  if (nsec) return { kind: "nsec", text: nsec };
  const copy = protectedKey(text);
  return copy ? { kind: "protected", text: copy } : null;
}
