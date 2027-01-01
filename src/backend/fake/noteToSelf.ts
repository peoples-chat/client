// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no note to self. One for tests, pinned, as the core's sign-up makes it (`sign_up.rs`).
import type { Commands } from "../backend";
import { unwrap } from "../call";
import { noteToSelfName } from "./chats";

/** Makes the account's note to self in `scopeId`, pinned, and gives its group id. */
export async function makeNoteToSelf(commands: Commands, scopeId: string): Promise<string> {
  const { created } = await unwrap(commands.createGroup(scopeId, noteToSelfName, [], {}));
  if (!created) throw new Error("The note to self was not made.");
  await unwrap(commands.setChatPinned(scopeId, created.groupIdHex, true));
  return created.groupIdHex;
}
