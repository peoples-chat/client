// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/conversation/share/
// UserShare.kt (formatUserShareText, parseSharedUserFromText)
// A person shared in a chat: on the wire a message whose whole text is `nostr:<npub>`, so that every app of the network reads
// it, and those that draw no card show a link to the person.
import { profileNpub } from "../messages/bech32";

/** The text of a contact share: the reference alone, so that no prose can pass for the person's name. */
export const contactShareText = (npub: string) => `nostr:${npub}`;

/**
 * The `npub` a message shares, when its whole text is one reference to a person (`npub1…` or `nostr:npub1…`). Any other
 * line, or anything else on the line, makes it an ordinary message.
 */
export function sharedContact(text: string): string | null {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (lines.length !== 1) return null;
  const [line = ""] = lines;
  const reference = /^nostr:/i.test(line) ? line.slice("nostr:".length) : line;
  if (!/^npub1/i.test(reference)) return null;
  return profileNpub(reference);
}
