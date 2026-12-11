// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise draws a group without a picture with its icon (whitenoise-ios/Components/WNAvatarPreview.swift).
// The two member faces of such a group are Brian's decision of 11 December 2026 (#505, board 7.4.8 A,
// docs/ui-decisions.md item 132): the first two members other than the account, in the order MDK lists them.
import type { Backend, Commands } from "../../backend/backend";
import { unwrap } from "../../backend/call";

/** One of the two faces: whose, and what this device knows of their profile. */
export interface Face {
  accountIdHex: string;
  name: string | null;
  pictureUrl: string | null;
}

/** groupMemberIdsPage and cachedIdentities take no more. */
const pageSize = 100;

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/**
 * The ids of the two faces, the front one first: the first two members other than the account, in the order MDK lists
 * them. MDK keeps no join time; it lists accounts by their first MLS leaf (marmot-app `groups::member_accounts`), which is
 * the order they joined, except that a newcomer may take the empty leaf of somebody who left. With one other member, that
 * member and the account; with nobody else, none (the group keeps its icon). Who wrote last plays no part, so the picture
 * stays the same.
 */
export function faceIdsOf(memberIdsHex: readonly string[], ownAccountIdHex: string): string[] {
  const others = memberIdsHex.filter((id) => !same(id, ownAccountIdHex));
  if (others.length === 0) return [];
  const [first, second] = others;
  return first === undefined ? [] : [first, second ?? ownAccountIdHex];
}

function pages<T>(all: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < all.length; at += pageSize) out.push(all.slice(at, at + pageSize));
  return out;
}

/** The faces of `groupIdsHex`, by lowercase group id. */
async function readFaces(commands: Commands, scopeId: string, ownAccountIdHex: string, groupIdsHex: readonly string[]) {
  const idsOf = new Map<string, string[]>();
  const members = async (page: string[]) => {
    for (const { groupIdHex, memberIdsHex } of await unwrap(commands.groupMemberIdsPage(scopeId, page))) {
      idsOf.set(groupIdHex.toLowerCase(), faceIdsOf(memberIdsHex, ownAccountIdHex));
    }
  };
  for (const page of pages(groupIdsHex)) {
    try {
      await members(page);
    } catch (error) {
      // MDK refuses the whole page for one group it does not know (any more): the others are asked alone.
      if (page.length === 1) throw error;
      for (const id of page) await members([id]).catch(() => {});
    }
  }
  const people = [...new Set([...idsOf.values()].flat())];
  const known = new Map<string, Face>();
  for (const page of pages(people)) {
    for (const identity of await unwrap(commands.cachedIdentities(page))) {
      known.set(identity.requestedId, {
        accountIdHex: identity.accountIdHex ?? identity.requestedId,
        name: identity.resolvedName,
        pictureUrl: identity.pictureUrl,
      });
    }
  }
  const faces = new Map<string, Face[]>();
  for (const [groupIdHex, ids] of idsOf) {
    faces.set(
      groupIdHex,
      ids.map((id) => known.get(id) ?? { accountIdHex: id, name: null, pictureUrl: null }),
    );
  }
  return faces;
}

/** The faces of the groups on screen, per account scope. A group is read again when its row changes. */
function createFaceStore(commands: Commands, scopeId: string, ownAccountIdHex: string) {
  const faces = new Map<string, Face[]>();
  /** The row revision each group was last read (or is being read) at. */
  const readAt = new Map<string, string>();
  const listeners = new Set<() => void>();
  let version = 0;
  let queued: string[] = [];

  async function read(ids: string[]) {
    try {
      for (const [id, found] of await readFaces(commands, scopeId, ownAccountIdHex, ids)) faces.set(id, found);
    } catch {
      // Read again when the row changes or is shown again; until then it keeps what it had, or its icon.
      for (const id of ids) readAt.delete(id);
    } finally {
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
    /** What is known; undefined until its members were read. Kept while they are read again. */
    faces: (groupIdHex: string): readonly Face[] | undefined => faces.get(groupIdHex.toLowerCase()),
    /** Reads the members of a group not read at `revision` yet, together with the others asked for in the same moment. */
    check(groupIdHex: string, revision: string) {
      const id = groupIdHex.toLowerCase();
      if (readAt.get(id) === revision) return;
      readAt.set(id, revision);
      if (queued.length === 0) {
        queueMicrotask(() => {
          const all = queued;
          queued = [];
          void read(all);
        });
      }
      if (!queued.includes(id)) queued.push(id);
    },
  };
}

export type FaceStore = ReturnType<typeof createFaceStore>;

const stores = new WeakMap<Backend, Map<string, FaceStore>>();

/** One for each account scope of `backend`, kept while the app runs: two ids and names per group. */
export function faceStoreOf(backend: Backend, scopeId: string, ownAccountIdHex: string): FaceStore {
  let byScope = stores.get(backend);
  if (!byScope) stores.set(backend, (byScope = new Map()));
  const key = `${scopeId}/${ownAccountIdHex.toLowerCase()}`;
  let store = byScope.get(key);
  if (!store) byScope.set(key, (store = createFaceStore(backend.commands, scopeId, ownAccountIdHex)));
  return store;
}
