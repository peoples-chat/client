// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-android/app/src/test/java/dev/ipf/whitenoise/android/state/ChatFolderQueryTest.kt and
// core/ChatFolderRulesTest.kt: what each rule asks MDK, and what MDK then answers with the fake back end's matcher.
import { describe, expect, it } from "vitest";
import { createFakeBackend } from "../../../backend/fake";
import { unwrap } from "../../../backend/call";
import { chatId, designChats } from "../fixtures";
import { type ChatFolderRule, defaultRuleFor, emptyRule } from "./model";
import { folderQuery, MAX_KEYWORD_BYTES, QUERY_MAX_DEPTH, QUERY_MAX_GROUP_IDS, unreadQueryLevels, withinLimits } from "./query";

const rule = (part: Partial<ChatFolderRule>): ChatFolderRule => ({ ...emptyRule, ...part });

async function matches(folderRule: ChatFolderRule | undefined, chosen: string[] = []) {
  const backend = createFakeBackend({}, { seedChats: () => designChats() });
  const accounts = await unwrap(backend.commands.listAccounts());
  const label = accounts.accounts[0]?.label ?? "";
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(label));
  const { chats, unread } = folderQuery(folderRule, chosen);
  const ids = await unwrap(backend.commands.chatListIds(scopeId, chats));
  const unreadIds = await unwrap(backend.commands.chatListIds(scopeId, unread));
  const number = (id: string) => parseInt(id, 16);
  return { chats: ids.map(number).sort((a, b) => a - b), unread: unreadIds.map(number).sort((a, b) => a - b) };
}

describe("a folder's query", () => {
  it("is the whole Chats view for the Chats default", () => {
    expect(folderQuery(defaultRuleFor("chats"), []).chats).toEqual({ view: "chats", filter: [] });
    expect(folderQuery(defaultRuleFor("chats"), []).unread).toEqual({
      view: "chats",
      filter: [{ type: "condition", condition: "unread" }],
    });
  });

  it("covers the archived chats for an archived rule, and the active ones otherwise", () => {
    expect(folderQuery(defaultRuleFor("archived"), []).chats.view).toBe("archived");
    expect(folderQuery(defaultRuleFor("unread"), []).chats.view).toBe("chats");
  });

  it("puts the chosen chats and the rule side by side, the chosen ones in lower case and once", () => {
    const { chats } = folderQuery(rule({ unreadOnly: true }), ["AB", "ab", " cd "]);
    expect(chats.filter).toEqual([
      { type: "any", children: [1, 2] },
      { type: "groupIds", groupIds: ["ab", "cd"] },
      { type: "all", children: [3, 4] },
      { type: "condition", condition: "unread" },
      { type: "not", child: 5 },
      { type: "condition", condition: "muted" },
    ]);
  });

  it("matches nothing for a rule that selects nothing and no chosen chats", () => {
    expect(folderQuery(emptyRule, []).chats.filter).toEqual([{ type: "any", children: [] }]);
    expect(folderQuery(undefined, []).chats.filter).toEqual([{ type: "any", children: [] }]);
  });

  it("keeps groups as Not Direct, so that a chat of unknown kind stays a group", () => {
    expect(folderQuery(rule({ groupsOnly: true, includeMuted: true }), []).chats.filter).toEqual([
      { type: "any", children: [1] },
      { type: "all", children: [2] },
      { type: "not", child: 3 },
      { type: "condition", condition: "direct" },
    ]);
  });

  it("cuts a long keyword to what leaves room for the rest, and stays within MDK's limits", () => {
    const keyword = "ø".repeat(MAX_KEYWORD_BYTES);
    const { chats, unread } = folderQuery(rule({ keyword }), []);
    const text = chats.filter.find((node) => node.type === "text");
    expect(text && new TextEncoder().encode(text.text).length).toBe(MAX_KEYWORD_BYTES);
    expect(withinLimits(unread.filter, unreadQueryLevels(rule({ keyword }), []))).toBe(true);
  });

  it("takes at most as many chosen chats as MDK does", () => {
    const many = Array.from({ length: QUERY_MAX_GROUP_IDS + 20 }, (_, index) => chatId(index + 1));
    const { unread } = folderQuery(rule({ unreadOnly: true }), many);
    const ids = unread.filter.flatMap((node) => (node.type === "groupIds" ? node.groupIds : []));
    expect(ids.length).toBe(QUERY_MAX_GROUP_IDS);
    expect(withinLimits(unread.filter, unreadQueryLevels(rule({ unreadOnly: true }), many))).toBe(true);
  });

  it("is never deeper than MDK allows, with every category at once", () => {
    const every = rule({
      keyword: "x",
      unreadOnly: true,
      unreadMentionsOnly: true,
      pinnedOnly: true,
      groupsOnly: true,
      archivedOnly: true,
    });
    expect(unreadQueryLevels(every, ["ab"])).toBeLessThanOrEqual(QUERY_MAX_DEPTH);
    expect(withinLimits(folderQuery(every, ["ab"]).unread.filter, unreadQueryLevels(every, ["ab"]))).toBe(true);
  });
});

// designChats: 1 Astrid (direct, pinned), 2 Familien (group, unread), 3 Karen, 4 Jonas (direct, muted), 5 Lars, 6 Sofie,
// 7 Mikkel (direct, unread), 8 neighbours (group, unread), 9 Old flat (archived), 10 and 11 left.
describe("what MDK answers for a folder", () => {
  it("is what the old filters showed for the defaults", async () => {
    expect((await matches(defaultRuleFor("chats"))).chats).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await matches(defaultRuleFor("unread"))).chats).toEqual([2, 7, 8]);
    expect((await matches(defaultRuleFor("groups"))).chats).toEqual([2, 8]);
    expect((await matches(defaultRuleFor("archived"))).chats).toEqual([9]);
  });

  it("counts the folder's unread chats for its chip", async () => {
    expect((await matches(defaultRuleFor("groups"))).unread).toEqual([2, 8]);
    expect((await matches(defaultRuleFor("chats"))).unread).toEqual([2, 7, 8]);
  });

  it("leaves muted chats out unless the rule includes them", async () => {
    expect((await matches(rule({ directChatsOnly: true }))).chats).not.toContain(4);
    expect((await matches(rule({ directChatsOnly: true, includeMuted: true }))).chats).toContain(4);
  });

  it("needs every category, and the keyword with them", async () => {
    expect((await matches(rule({ directChatsOnly: true, unreadOnly: true }))).chats).toEqual([7]);
    expect((await matches(rule({ pinnedOnly: true }))).chats).toEqual([1]);
    expect((await matches(rule({ keyword: "NEIGHBOURS" }))).chats).toEqual([8]);
    expect((await matches(rule({ keyword: "o", directChatsOnly: true, includeMuted: true }))).chats).toEqual([1, 4, 6]);
    expect((await matches(rule({ keyword: "  " }))).chats).toEqual([]);
  });

  it("adds the chosen chats to what the rule matches, but only in the folder's view", async () => {
    expect((await matches(rule({ unreadOnly: true }), [chatId(3)])).chats).toEqual([2, 3, 7, 8]);
    expect((await matches(emptyRule, [chatId(1), chatId(9)])).chats).toEqual([1]);
    expect((await matches(rule({ archivedOnly: true, includeMuted: true }), [chatId(1)])).chats).toEqual([9]);
  });

  it("with groups and direct both set, matches nothing", async () => {
    expect((await matches(rule({ groupsOnly: true, directChatsOnly: true, includeMuted: true }))).chats).toEqual([]);
  });
});
