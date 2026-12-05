// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/ChatFolderPreferences.kt
// (foldersFor, commitFolderDraft, deleteFolder, reorderFolders, restoreDefaultFolders, clearAllForAccount, the seeding)
// Chat folders, per account and only on this device: private organisation, never shared with a group or published.
import { useSyncExternalStore } from "react";
import { deviceStorage, type SessionStorage } from "../../../app/session";
import {
  type ChatFolder,
  type ChatFolderRule,
  defaultRuleFor,
  type FolderState,
  isEmptyRule,
  seededState,
  type SystemFolderKind,
  systemFolderKinds,
  systemFolders,
} from "./model";

export const folderKeyPrefix = "chatFolders.";
const STORE_VERSION = 1;

/** What the editor saves in one step. */
export interface FolderDraft {
  /** `null` keeps the stored name: an un-renamed default keeps following the language. */
  name: string | null;
  description: string;
  chatIds: readonly string[];
  rule: ChatFolderRule;
  showWhenEmpty: boolean;
}

const accountKey = (account: string) => {
  const id = account.trim().toLowerCase();
  return id === "" ? null : `${folderKeyPrefix}${id}`;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

function parseRule(value: unknown): ChatFolderRule | null {
  if (!isObject(value)) return null;
  const flag = (key: keyof ChatFolderRule) => value[key] === true;
  const keyword = typeof value.keyword === "string" && value.keyword.trim() !== "" ? value.keyword.trim() : null;
  return {
    unreadOnly: flag("unreadOnly"),
    includeMuted: flag("includeMuted"),
    keyword,
    groupsOnly: flag("groupsOnly"),
    archivedOnly: flag("archivedOnly"),
    unreadMentionsOnly: flag("unreadMentionsOnly"),
    directChatsOnly: flag("directChatsOnly"),
    pinnedOnly: flag("pinnedOnly"),
    includeAll: flag("includeAll"),
  };
}

function parseFolder(value: unknown): ChatFolder | null {
  if (!isObject(value) || typeof value.id !== "string" || value.id === "") return null;
  const kind = systemFolderKinds.find((each) => each === value.systemKind) ?? null;
  return {
    id: value.id,
    name: typeof value.name === "string" ? value.name : "",
    description: typeof value.description === "string" ? value.description : "",
    order: typeof value.order === "number" ? value.order : 0,
    systemKind: kind,
    showWhenEmpty: value.showWhenEmpty === true,
  };
}

/**
 * `null` only when it cannot be read; then the defaults are seeded again. A stored empty list is what the user chose:
 * every folder deleted.
 */
function parseState(raw: string): FolderState | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(value) || !Array.isArray(value.folders)) return null;
  const folders = value.folders.flatMap((each) => parseFolder(each) ?? []).sort((a, b) => a.order - b.order);
  const membership: Record<string, string[]> = {};
  const rules: Record<string, ChatFolderRule> = {};
  const storedMembership = isObject(value.membership) ? value.membership : {};
  const storedRules = isObject(value.rules) ? value.rules : {};
  for (const { id } of folders) {
    const chats = storedMembership[id];
    if (Array.isArray(chats)) membership[id] = chats.filter((chat): chat is string => typeof chat === "string");
    const rule = parseRule(storedRules[id]);
    if (rule) rules[id] = rule;
  }
  return { folders, membership, rules };
}

const normalizedChats = (chatIds: readonly string[]) =>
  [...new Set(chatIds.map((id) => id.trim().toLowerCase()).filter((id) => id !== ""))].sort();

const nextOrder = (folders: readonly ChatFolder[]) => Math.max(-1, ...folders.map((folder) => folder.order)) + 1;

export function createFolderStore(
  storage: SessionStorage = deviceStorage(),
  newId: () => string = () => crypto.randomUUID(),
) {
  const cache = new Map<string, FolderState>();
  const listeners = new Set<() => void>();

  function notify() {
    for (const listener of [...listeners]) listener();
  }

  function write(key: string, state: FolderState) {
    const folders = [...state.folders].sort((a, b) => a.order - b.order);
    const next = { ...state, folders };
    storage.setItem(key, JSON.stringify({ v: STORE_VERSION, ...next }));
    cache.set(key, next);
    notify();
  }

  /** Seeds the defaults on an account's first read. */
  function load(key: string): FolderState {
    const held = cache.get(key);
    if (held) return held;
    const raw = storage.getItem(key);
    const parsed = raw === null ? null : parseState(raw);
    if (parsed) {
      cache.set(key, parsed);
      return parsed;
    }
    const seeded = seededState();
    storage.setItem(key, JSON.stringify({ v: STORE_VERSION, ...seeded }));
    cache.set(key, seeded);
    return seeded;
  }

  function update(account: string, change: (state: FolderState) => FolderState | null): boolean {
    const key = accountKey(account);
    if (key === null) return false;
    const next = change(load(key));
    if (next === null) return false;
    write(key, next);
    return true;
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The account's folders, in order. The same object until they change. */
    stateOf(account: string): FolderState {
      const key = accountKey(account);
      return key === null ? emptyState : load(key);
    },

    /**
     * Saves every field of the editor at once. `folderId` null creates a folder, which needs a name that is not blank. A
     * folder that was deleted meanwhile is not created again. Answers the folder, or `null` when nothing was saved.
     */
    commit(account: string, folderId: string | null, draft: FolderDraft): ChatFolder | null {
      const name = draft.name?.trim() ?? null;
      if (name === "" || (folderId === null && name === null)) return null;
      let saved: ChatFolder | null = null;
      update(account, (state) => {
        const existing = folderId === null ? undefined : state.folders.find((folder) => folder.id === folderId);
        if (folderId !== null && !existing) return null;
        const folder: ChatFolder = existing
          ? { ...existing, name: name ?? existing.name, description: draft.description.trim(), showWhenEmpty: draft.showWhenEmpty }
          : {
              id: newId(),
              name: name ?? "",
              description: draft.description.trim(),
              order: nextOrder(state.folders),
              systemKind: null,
              showWhenEmpty: draft.showWhenEmpty,
            };
        saved = folder;
        const { [folder.id]: _rule, ...rules } = state.rules;
        const { [folder.id]: _chats, ...membership } = state.membership;
        const chats = normalizedChats(draft.chatIds);
        const rule = { ...draft.rule, keyword: draft.rule.keyword?.trim() || null };
        return {
          folders: existing ? state.folders.map((each) => (each.id === folder.id ? folder : each)) : [...state.folders, folder],
          membership: chats.length === 0 ? membership : { ...membership, [folder.id]: chats },
          rules: isEmptyRule(rule) ? rules : { ...rules, [folder.id]: rule },
        };
      });
      return saved;
    },

    /** Any folder, a default too, and for good. Its chats stay where they are. */
    delete(account: string, folderId: string): boolean {
      return update(account, (state) => {
        if (!state.folders.some((folder) => folder.id === folderId)) return null;
        const { [folderId]: _rule, ...rules } = state.rules;
        const { [folderId]: _chats, ...membership } = state.membership;
        return { folders: state.folders.filter((folder) => folder.id !== folderId), membership, rules };
      });
    },

    /** Moves a folder by `delta` places. */
    move(account: string, folderId: string, delta: number): boolean {
      return update(account, (state) => {
        const ids = state.folders.map((folder) => folder.id);
        const from = ids.indexOf(folderId);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= ids.length) return null;
        ids.splice(to, 0, ...ids.splice(from, 1));
        const byId = new Map(state.folders.map((folder) => [folder.id, folder]));
        return { ...state, folders: ids.flatMap((id, order) => ({ ...byId.get(id)!, order })) };
      });
    },

    /**
     * Adds whichever defaults are gone, with their default rules, after the others. Only when the user asks: a default that
     * was deleted never comes back by itself. Defaults that are there stay as they are.
     */
    restoreDefaults(account: string): boolean {
      return update(account, (state) => {
        const present = new Set(state.folders.map((folder) => folder.id));
        const missing = systemFolders().filter((folder) => !present.has(folder.id));
        if (missing.length === 0) return null;
        const order = nextOrder(state.folders);
        const restored = missing.map((folder, index) => ({ ...folder, order: order + index }));
        const rules = { ...state.rules };
        for (const folder of restored) rules[folder.id] = defaultRuleFor(folder.systemKind as SystemFolderKind);
        return { ...state, folders: [...state.folders, ...restored], rules };
      });
    },

    /** The account is gone, and its folders with it. */
    clear(account: string) {
      const key = accountKey(account);
      if (key === null) return;
      storage.removeItem(key);
      cache.delete(key);
      notify();
    },
  };
}

const emptyState: FolderState = { folders: [], membership: {}, rules: {} };

export type FolderStore = ReturnType<typeof createFolderStore>;

/** The app's one. */
export const folderStore = createFolderStore();

/** The account's folders, drawn again when they change. */
export function useFolderState(account: string, store: FolderStore = folderStore): FolderState {
  return useSyncExternalStore(store.subscribe, () => store.stateOf(account));
}

