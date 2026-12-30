// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): the radio status and the chats' reach its state kept
// (src/state, `radio` and `Chat.reach`). Brian allowed taking the radio code from main (2026-12-03). White Noise has no radio.
// What the chat list, the banner and a chat show of the radio (#1032), as core/crates/domain/src/api/radio.rs tells it: one
// `openRadioChanges` per account while anything shows it, `radioState` and `radioContacts` on each `radio` change, and the
// reach of the chats on screen, asked once with `chatReach` and then followed by its `reach` changes.
import { useEffect, useSyncExternalStore } from "react";
import { useActiveScopeId } from "../../app/context";
import type { Backend, ChatReachView, RadioChange, RadioState } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useOptionalBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";

export interface RadioLive {
  /** Null until read. */
  state: RadioState | null;
  /** When the paired radio last heard each contact's radio, in the last day, by account. */
  heard: ReadonlyMap<string, number>;
  /** The reach of the chats asked about. */
  reach: ReadonlyMap<string, ChatReachView>;
}

const nothing: RadioLive = { state: null, heard: new Map(), reach: new Map() };

interface Store {
  get(): RadioLive;
  subscribe(listener: () => void): () => void;
  ask(groupIdHex: string): void;
}

const stores = new WeakMap<Backend, Map<string, Store>>();

function storeOf(backend: Backend, scopeId: string): Store {
  let byScope = stores.get(backend);
  if (!byScope) {
    byScope = new Map();
    stores.set(backend, byScope);
  }
  const known = byScope.get(scopeId);
  if (known) return known;
  const made = createStore(backend, scopeId);
  byScope.set(scopeId, made);
  return made;
}

function createStore(backend: Backend, scopeId: string): Store {
  const { commands } = backend;
  let live = nothing;
  const listeners = new Set<() => void>();
  const asked = new Set<string>();
  let stop: (() => void) | null = null;
  let reads = 0;

  const set = (change: Partial<RadioLive>) => {
    live = { ...live, ...change };
    for (const listener of [...listeners]) listener();
  };

  const read = async () => {
    const read = ++reads;
    try {
      const [state, contacts] = await Promise.all([
        unwrap(commands.radioState(scopeId)),
        unwrap(commands.radioContacts(scopeId)),
      ]);
      // Only the newest read counts.
      if (read !== reads || stop === null) return;
      set({ state, heard: new Map(contacts.heard.map(({ accountIdHex, atMs }) => [accountIdHex.toLowerCase(), atMs])) });
    } catch {
      // What was read before stays; the next change reads again.
    }
  };

  const askReach = async (groupIdHex: string) => {
    try {
      const reach = await unwrap(commands.chatReach(scopeId, groupIdHex));
      if (stop !== null) set({ reach: new Map(live.reach).set(groupIdHex, reach) });
    } catch {
      // Asked again when the subscription opens again.
      asked.delete(groupIdHex);
    }
  };

  const start = () => {
    stop = followSubscription<RadioChange>(backend, (channel) => commands.openRadioChanges(scopeId, channel), {
      onSnapshot: () => {
        void read();
        // A new subscription follows nothing yet: what was asked is asked again.
        for (const groupIdHex of asked) void askReach(groupIdHex);
      },
      onUpdate: (change) => {
        if (change.kind === "radio") void read();
        else if (change.kind === "reach") set({ reach: new Map(live.reach).set(change.groupIdHex, change.reach) });
      },
    });
  };

  return {
    get: () => live,
    subscribe(listener) {
      listeners.add(listener);
      if (stop === null) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0 || stop === null) return;
        stop();
        stop = null;
        asked.clear();
        live = nothing;
      };
    },
    ask(groupIdHex) {
      if (asked.has(groupIdHex)) return;
      asked.add(groupIdHex);
      void askReach(groupIdHex);
    },
  };
}

const noStore = () => () => {};

/** The active account's radio as the chats show it, kept up to date while shown. Nothing without a back end. */
export function useRadioLive(): RadioLive {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const store = backend && scopeId !== null ? storeOf(backend, scopeId) : null;
  return useSyncExternalStore(store?.subscribe ?? noStore, store?.get ?? (() => nothing));
}

/** The chat's reach, asked for while `wanted`; null until known. */
export function useChatReach(groupIdHex: string, wanted: boolean): ChatReachView | null {
  const backend = useOptionalBackend();
  const scopeId = useActiveScopeId();
  const store = backend && scopeId !== null ? storeOf(backend, scopeId) : null;
  const live = useSyncExternalStore(store?.subscribe ?? noStore, store?.get ?? (() => nothing));
  useEffect(() => {
    if (wanted) store?.ask(groupIdHex);
  }, [store, groupIdHex, wanted]);
  return wanted ? (live.reach.get(groupIdHex) ?? null) : null;
}

/** A radio is paired, and its link is open. */
export const radioConnected = (live: RadioLive) => live.state?.radio?.connected === true;
