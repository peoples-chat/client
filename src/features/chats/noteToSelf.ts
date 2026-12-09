// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no note to self (docs/ui-decisions.md, item 11). Made with White Noise's
// whitenoise-ios/whitenoise-ios/Chats/NewChatFlowViewModel.swift (createGroup), which makes a group with nobody else in it
// when it has a name (docs/new-group.md).
// The chat a new profile has with itself (#395, board 7.1.8). It is an ordinary group: the account its only member, and
// "Note to self" its stored name. Other apps show it as a group of that name.
import type { Backend, Commands, PresentedChatRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { createdDespite } from "../people/startChat";

/** The name it is stored with, in English on every device: the app shows it translated. */
export const noteToSelfName = "Note to self";

/** groupMemberIdsPage takes no more. */
const pageSize = 100;

/** Exactly that name, and the account alone. */
export function isNoteToSelf(name: string, memberIdsHex: readonly string[], ownAccountIdHex: string): boolean {
  return (
    name === noteToSelfName &&
    memberIdsHex.length === 1 &&
    memberIdsHex[0]?.toLowerCase() === ownAccountIdHex.toLowerCase()
  );
}

/** A row that may be one: only its members say whether it is. */
export const mayBeNoteToSelf = ({ row }: PresentedChatRow) => row.groupName === noteToSelfName;

/** Every note to self whose members were read, of any account: a group id is no other account's group. */
const recognised = new Set<string>();

/**
 * Whether `chat` is known to be a note to self, for what is written without a hook (its title). A screen that shows one
 * reads it with `useIsNoteToSelf`, which draws it again once it is known.
 */
export const isKnownNoteToSelf = (chat: PresentedChatRow) =>
  mayBeNoteToSelf(chat) && recognised.has(chat.row.groupIdHex.toLowerCase());

function pages<T>(all: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < all.length; at += pageSize) out.push(all.slice(at, at + pageSize));
  return out;
}

/** Which of `groupIdsHex` have the account alone in them. */
async function aloneIn(commands: Commands, scopeId: string, ownAccountIdHex: string, groupIdsHex: readonly string[]) {
  const alone = new Set<string>();
  for (const page of pages(groupIdsHex)) {
    for (const { groupIdHex, memberIdsHex } of await unwrap(commands.groupMemberIdsPage(scopeId, page))) {
      if (isNoteToSelf(noteToSelfName, memberIdsHex, ownAccountIdHex)) alone.add(groupIdHex.toLowerCase());
    }
  }
  return alone;
}

/** The account's note to self, if it has one among its chats, archived ones too. */
export async function findNoteToSelf(commands: Commands, scopeId: string, ownAccountIdHex: string) {
  const ids: string[] = [];
  for (const view of ["chats", "archived"] as const) {
    ids.push(...(await unwrap(commands.chatListIds(scopeId, { view, filter: [] }))));
  }
  for (const groupIdHex of await aloneIn(commands, scopeId, ownAccountIdHex, ids)) {
    const chat = await unwrap(commands.presentedChatListRow(scopeId, groupIdHex));
    if (chat && mayBeNoteToSelf(chat)) {
      recognised.add(groupIdHex);
      return chat;
    }
  }
  return null;
}

/**
 * Makes the note to self of a new profile, pinned, unless it has one: a sign-up that is resumed, after it was made, makes
 * no second one. Throws when it could not be made.
 */
export async function makeNoteToSelf(commands: Commands, scopeId: string, ownAccountIdHex: string): Promise<string> {
  const found = await findNoteToSelf(commands, scopeId, ownAccountIdHex);
  let groupIdHex = found?.row.groupIdHex ?? null;
  if (groupIdHex === null) {
    try {
      const { created } = await unwrap(
        commands.createGroup(scopeId, noteToSelfName, [], { description: null, initialImage: null, disappearingMessageSecs: 0 }),
      );
      if (!created) throw new Error("The note to self was not made.");
      groupIdHex = created.groupIdHex;
    } catch (error) {
      // Made, though the answer says otherwise: never made again.
      groupIdHex = createdDespite(error);
      if (groupIdHex === null) throw error;
    }
  }
  recognised.add(groupIdHex.toLowerCase());
  if (!found?.row.pinned) await unwrap(commands.setChatPinned(scopeId, groupIdHex, true));
  return groupIdHex;
}

/** What is known of the rows' members, per account scope: whether each is the account's note to self. */
function createNoteStore(commands: Commands, scopeId: string, ownAccountIdHex: string) {
  const known = new Map<string, boolean>();
  const asking = new Set<string>();
  const listeners = new Set<() => void>();
  let version = 0;
  let queued: string[] = [];

  async function ask(ids: string[]) {
    try {
      const alone = await aloneIn(commands, scopeId, ownAccountIdHex, ids);
      for (const id of ids) {
        known.set(id, alone.has(id));
        if (alone.has(id)) recognised.add(id);
      }
    } catch {
      // Asked again when a row that may be one is shown again.
    } finally {
      for (const id of ids) asking.delete(id);
      version += 1;
      for (const listener of [...listeners]) listener();
    }
  }

  return {
    version: () => version,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    is: (groupIdHex: string) => known.get(groupIdHex.toLowerCase()) === true,
    /** Whether its members were read: `is` answers for good. */
    knows: (groupIdHex: string) => known.has(groupIdHex.toLowerCase()),
    /** Asks once for each of `groupIdsHex` not known yet, together with those asked for in the same moment. */
    check(groupIdsHex: readonly string[]) {
      const ids = groupIdsHex.map((id) => id.toLowerCase()).filter((id) => !known.has(id) && !asking.has(id));
      if (ids.length === 0) return;
      for (const id of ids) asking.add(id);
      if (queued.length === 0) {
        queueMicrotask(() => {
          const all = queued;
          queued = [];
          void ask(all);
        });
      }
      queued.push(...ids);
    },
  };
}

export type NoteStore = ReturnType<typeof createNoteStore>;

const stores = new WeakMap<Backend, Map<string, NoteStore>>();

/** One for each account scope of `backend`, kept while the app runs: it is a few ids. */
export function noteStoreOf(backend: Backend, scopeId: string, ownAccountIdHex: string): NoteStore {
  let byScope = stores.get(backend);
  if (!byScope) stores.set(backend, (byScope = new Map()));
  const key = `${scopeId}/${ownAccountIdHex.toLowerCase()}`;
  let store = byScope.get(key);
  if (!store) byScope.set(key, (store = createNoteStore(backend.commands, scopeId, ownAccountIdHex)));
  return store;
}
