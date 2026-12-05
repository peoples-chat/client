// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/state/ChatFolderPreferencesTest.kt and
// ChatFolderDraftCommitTest.kt
import { describe, expect, it } from "vitest";
import { forgetAccount } from "../../settings/account/forget";
import { defaultRuleFor, emptyRule, systemFolderIds } from "./model";
import { createFolderStore, folderKeyPrefix, folderStore } from "./store";

function memory() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

const account = "AB12";
let ids = 0;
const store = (storage = memory()) => createFolderStore(storage, () => `folder-${++ids}`);
const draft = { name: "Work", description: "", chatIds: [], rule: emptyRule, showWhenEmpty: false };

describe("the folder store", () => {
  it("seeds Chats, Unread, Archived and Groups with their rules on an account's first read", () => {
    const storage = memory();
    const state = store(storage).stateOf(account);
    expect(state.folders.map((folder) => [folder.id, folder.systemKind, folder.name, folder.showWhenEmpty])).toEqual([
      ["system:chats", "chats", "", true],
      ["system:unread", "unread", "", false],
      ["system:archived", "archived", "", false],
      ["system:groups", "groups", "", false],
    ]);
    expect(state.rules[systemFolderIds.unread]).toEqual(defaultRuleFor("unread"));
    expect(storage.items.has(`${folderKeyPrefix}ab12`)).toBe(true);
  });

  it("keeps an emptied list, and seeds again only what cannot be read", () => {
    const storage = memory();
    const first = store(storage);
    for (const folder of first.stateOf(account).folders) first.delete(account, folder.id);
    expect(store(storage).stateOf(account).folders).toEqual([]);
    storage.setItem(`${folderKeyPrefix}ab12`, "{not json");
    expect(store(storage).stateOf(account).folders.length).toBe(4);
  });

  it("is per account", () => {
    const folders = store();
    folders.commit(account, null, draft);
    expect(folders.stateOf(account).folders.length).toBe(5);
    expect(folders.stateOf("CD34").folders.length).toBe(4);
  });

  it("creates a folder only with a name, at the end, with its chats in lower case and its rule", () => {
    const folders = store();
    expect(folders.commit(account, null, { ...draft, name: "  " })).toBeNull();
    expect(folders.commit(account, null, { ...draft, name: null })).toBeNull();
    const rule = { ...emptyRule, unreadOnly: true, keyword: "  work " };
    const saved = folders.commit(account, null, { ...draft, name: " Work ", chatIds: ["AA", "aa", "BB"], rule });
    const state = folders.stateOf(account);
    expect(saved).toMatchObject({ name: "Work", order: 4, systemKind: null });
    expect(state.folders.at(-1)?.id).toBe(saved?.id);
    expect(state.membership[saved?.id ?? ""]).toEqual(["aa", "bb"]);
    expect(state.rules[saved?.id ?? ""]).toEqual({ ...rule, keyword: "work" });
  });

  it("keeps an existing folder's name when the draft has none, and drops a rule that selects nothing", () => {
    const folders = store();
    folders.commit(account, systemFolderIds.unread, { ...draft, name: null, rule: emptyRule, description: " note " });
    const state = folders.stateOf(account);
    expect(state.folders[1]).toMatchObject({ name: "", systemKind: "unread", description: "note" });
    expect(state.rules[systemFolderIds.unread]).toBeUndefined();
  });

  it("does not create a deleted folder again", () => {
    const folders = store();
    folders.delete(account, systemFolderIds.groups);
    expect(folders.commit(account, systemFolderIds.groups, draft)).toBeNull();
    expect(folders.stateOf(account).folders.length).toBe(3);
  });

  it("moves a folder up and down, not past the ends", () => {
    const folders = store();
    const order = () => folders.stateOf(account).folders.map((folder) => folder.systemKind);
    expect(folders.move(account, systemFolderIds.chats, -1)).toBe(false);
    folders.move(account, systemFolderIds.groups, -1);
    expect(order()).toEqual(["chats", "unread", "groups", "archived"]);
    folders.move(account, systemFolderIds.chats, 1);
    expect(order()).toEqual(["unread", "chats", "groups", "archived"]);
    expect(folders.move(account, systemFolderIds.archived, 1)).toBe(false);
  });

  it("restores only the missing defaults, after the others, with their rules", () => {
    const folders = store();
    expect(folders.restoreDefaults(account)).toBe(false);
    folders.commit(account, systemFolderIds.unread, { ...draft, name: "Mine", rule: { ...emptyRule, pinnedOnly: true } });
    folders.delete(account, systemFolderIds.chats);
    folders.delete(account, systemFolderIds.groups);
    expect(folders.restoreDefaults(account)).toBe(true);
    const state = folders.stateOf(account);
    expect(state.folders.map((folder) => folder.id)).toEqual([
      systemFolderIds.unread,
      systemFolderIds.archived,
      systemFolderIds.chats,
      systemFolderIds.groups,
    ]);
    expect(state.folders[0]?.name).toBe("Mine");
    expect(state.rules[systemFolderIds.unread]).toEqual({ ...emptyRule, pinnedOnly: true });
    expect(state.rules[systemFolderIds.chats]).toEqual(defaultRuleFor("chats"));
  });

  it("forgets an account's folders when the account leaves the device", () => {
    folderStore.commit(account, null, draft);
    expect(localStorage.getItem(`${folderKeyPrefix}ab12`)).not.toBeNull();
    forgetAccount({ label: "x", accountIdHex: account });
    expect(localStorage.getItem(`${folderKeyPrefix}ab12`)).toBeNull();
    expect(folderStore.stateOf(account).folders.length).toBe(4);
  });

  it("tells who listens when something changes", () => {
    const folders = store();
    let calls = 0;
    const stop = folders.subscribe(() => calls++);
    folders.commit(account, null, draft);
    stop();
    folders.commit(account, null, draft);
    expect(calls).toBe(1);
  });
});
