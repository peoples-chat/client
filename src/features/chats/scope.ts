// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Session/AccountScope.swift and
// whitenoise-mac/whitenoise-mac/Session/SessionState.swift (one scope, replaced with the account) and
// whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (ChatDestination: the tapped row opens the chat at once)
// The active account's scope, owned once for the app: every screen reads the same one, and the rows the list has shown.
import type { Backend, ChatListViewQuery, PresentedChatRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { followChatList } from "../../backend/chatList";
import type { Loadable } from "../../backend/hooks";
import type { Session } from "../../app/session";

export interface ChatScope {
  scopeId: string;
  accountIdHex: string;
}

const activating = new WeakMap<Backend, { accountRef: string; scope: Promise<ChatScope> }>();

/**
 * Activates an account, once for all who ask for the same one meanwhile: of two calls the back end answers the first with
 * `scopeClosed`.
 */
function activate(backend: Backend, accountRef: string): Promise<ChatScope> {
  const underWay = activating.get(backend);
  if (underWay?.accountRef === accountRef) return underWay.scope;
  const own = { accountRef, scope: unwrap(backend.commands.activateAccountScope(accountRef)) };
  activating.set(backend, own);
  const done = () => {
    if (activating.get(backend) === own) activating.delete(backend);
  };
  own.scope.then(done, done);
  return own.scope;
}

const loading: Loadable<never> = { status: "loading" };

/** The views a chat can be in. They do not overlap, and a chat that moves leaves one before it is in the other. */
const rowViews = ["chats", "archived", "left"] as const;

interface FollowedRow {
  row: PresentedChatRow | undefined;
  listeners: Set<() => void>;
  stop: () => void;
}

export function createScopeOwner(backend: Backend, session: Pick<Session, "state" | "subscribe">) {
  let state: Loadable<ChatScope | null> = loading;
  /** The account `state` is about. */
  let account: string | null = null;
  /** Only the latest question settles `state`. */
  let generation = 0;
  const listeners = new Set<() => void>();
  let running: { stop: () => void } | null = null;
  let stopping: ReturnType<typeof setTimeout> | null = null;

  /** Rows the list has drawn in the scope, so that a tapped chat opens without asking again. */
  let seen = { scopeId: "", rows: new Map<string, PresentedChatRow>() };
  const followed = new Map<string, FollowedRow>();

  function set(next: Loadable<ChatScope | null>) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function load() {
    const asked = ++generation;
    account = session.state().activeAccountRef;
    if (account === null) return set({ status: "ready", data: null });
    set(loading);
    activate(backend, account).then(
      (data) => asked === generation && set({ status: "ready", data }),
      (error: unknown) => asked === generation && set({ status: "failed", error }),
    );
  }

  /** The scope moved within the account, such as after a failed sign-out. Another account's scope is not for this one. */
  function follow(scope: ChatScope | null | undefined) {
    const held = state.status === "ready" ? state.data : null;
    if (!scope || !held || scope.accountIdHex !== held.accountIdHex || scope.scopeId === held.scopeId) return;
    generation += 1;
    set({ status: "ready", data: { scopeId: scope.scopeId, accountIdHex: scope.accountIdHex } });
  }

  function start() {
    let current = true;
    const unsubscribe = session.subscribe(() => {
      if (session.state().activeAccountRef !== account) load();
    });
    const listening = backend.listen("accountScopeChanged", ({ scope }) => current && follow(scope));
    listening.catch(() => console.error("Could not listen to accountScopeChanged"));
    load();
    running = {
      stop() {
        current = false;
        unsubscribe();
        listening.then(
          (stop) => stop(),
          () => {},
        );
      },
    };
  }

  function stop() {
    running?.stop();
    running = null;
    generation += 1;
    state = loading;
  }

  return {
    /** Loading while no screen reads it. */
    state: () => state,
    /** It is followed while one screen or more read it. */
    subscribe(listener: () => void) {
      listeners.add(listener);
      // A screen that replaces another in the same moment keeps it.
      if (stopping !== null) clearTimeout(stopping);
      stopping = null;
      if (!running) start();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0 || stopping !== null) return;
        stopping = setTimeout(() => {
          stopping = null;
          if (listeners.size === 0) stop();
        }, 0);
      };
    },
    reload() {
      if (running) load();
    },

    /**
     * Makes the shown account's scope the back end's one again, such as after an Add Profile that was dismissed: its setup
     * moved the back end to the new account while the screens still show this one.
     */
    async restore() {
      const accountRef = session.state().activeAccountRef;
      if (accountRef === null) return;
      const asked = generation;
      const fresh = () => running !== null && asked === generation && accountRef === account;
      try {
        const data = await activate(backend, accountRef);
        const held = state.status === "ready" ? state.data : null;
        if (!fresh() || held?.scopeId === data.scopeId) return;
        generation += 1;
        set({ status: "ready", data });
      } catch (error) {
        if (!fresh()) return;
        generation += 1;
        set({ status: "failed", error });
      }
    },

    /** Rows the list has drawn. */
    remember(scopeId: string, rows: readonly PresentedChatRow[]) {
      if (seen.scopeId !== scopeId) seen = { scopeId, rows: new Map() };
      for (const row of rows) seen.rows.set(row.row.groupIdHex, row);
    },

    /** One chat's row: the one followed, else the one the list drew. `undefined` while it is not known. */
    rowOf(scopeId: string, groupIdHex: string): PresentedChatRow | undefined {
      const own = followed.get(`${scopeId}/${groupIdHex}`)?.row;
      if (own) return own;
      return seen.scopeId === scopeId ? seen.rows.get(groupIdHex) : undefined;
    },

    /** Follows one chat's row for all who show it: the pane and its details share the windows. */
    followRow(scopeId: string, groupIdHex: string, listener: () => void): () => void {
      const key = `${scopeId}/${groupIdHex}`;
      let entry = followed.get(key);
      if (!entry) {
        const own: FollowedRow = { row: undefined, listeners: new Set(), stop: () => {} };
        const windows = rowViews.map((view) => {
          const query: ChatListViewQuery = { view, filter: [{ type: "groupIds", groupIds: [groupIdHex] }] };
          return followChatList(
            backend,
            scopeId,
            query,
            {
              onChange({ rows }) {
                // The last row stays while the chat moves between the views.
                if (!rows[0]) return;
                own.row = rows[0];
                if (seen.scopeId === scopeId) seen.rows.set(groupIdHex, rows[0]);
                for (const each of [...own.listeners]) each();
              },
            },
            1,
          );
        });
        own.stop = () => {
          for (const window of windows) window.stop();
        };
        followed.set(key, own);
        entry = own;
      }
      const shared = entry;
      shared.listeners.add(listener);
      return () => {
        shared.listeners.delete(listener);
        if (shared.listeners.size > 0) return;
        shared.stop();
        if (followed.get(key) === shared) followed.delete(key);
      };
    },
  };
}

export type ScopeOwner = ReturnType<typeof createScopeOwner>;
