// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no note to self (docs/ui-decisions.md, item 11). The core makes it at sign-up.
// The chat a new profile has with itself (#395, board 7.1.8). It is an ordinary group: the account its only member, and
// "Note to self" its stored name. Other apps show it as a group of that name.

/** The name it is stored with, in English on every device: the app shows it translated. */
export const noteToSelfName = "Note to self";

/**
 * Exactly that name, and the account alone: for the group's own screens, which read its members. A chat row says it
 * itself (`PresentedChatRow.noteToSelf`, the core's `notes.rs`).
 */
export function isNoteToSelf(name: string, memberIdsHex: readonly string[], ownAccountIdHex: string): boolean {
  return (
    name === noteToSelfName &&
    memberIdsHex.length === 1 &&
    memberIdsHex[0]?.toLowerCase() === ownAccountIdHex.toLowerCase()
  );
}
