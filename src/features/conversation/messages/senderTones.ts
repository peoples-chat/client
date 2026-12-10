// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNIdentityPalette.swift (paletteIndex: a colour
// per person from their key), given out per group here so that eight members never share one (UI spec U26).
// The colour of a person's name in a group.
import { paletteIndex } from "../../../ui";

/** The names' colours, in order: the design's plum and blue, the link green, and five of U26. None is honey (U15). */
export const senderTones = ["plum", "blue", "green", "brick", "teal", "indigo", "rose", "olive"] as const;
export type SenderTone = (typeof senderTones)[number];

/** By key, the same on every device: FNV-1a, as White Noise picks one of its nine. */
export const hashedTone = (accountIdHex: string): SenderTone =>
  senderTones[paletteIndex(accountIdHex.toLowerCase(), senderTones.length)] ?? "plum";

/**
 * The colours of a group's members, by account id in lower case. Each takes its hashed colour, or the next one nobody has,
 * in the order of their keys: every member's device gives out the same, and up to eight members all differ. Past eight
 * they share again, by the hash.
 */
export function groupTones(memberIdsHex: Iterable<string>): ReadonlyMap<string, SenderTone> {
  const members = [...new Set([...memberIdsHex].map((id) => id.toLowerCase()))].sort();
  const taken = new Set<number>();
  const tones = new Map<string, SenderTone>();
  for (const id of members) {
    const wanted = paletteIndex(id, senderTones.length);
    let index = wanted;
    if (taken.size < senderTones.length) {
      while (taken.has(index)) index = (index + 1) % senderTones.length;
      taken.add(index);
    }
    tones.set(id, senderTones[index] ?? "plum");
  }
  return tones;
}

/** Somebody who is no longer a member, or a group not read yet: the hashed colour. */
export const toneOf = (tones: ReadonlyMap<string, SenderTone> | undefined, accountIdHex: string): SenderTone =>
  tones?.get(accountIdHex.toLowerCase()) ?? hashedTone(accountIdHex);
