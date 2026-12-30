// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise, in whitenoise-ios/whitenoise-iosTests/: MessageMutationPresentationTests.swift,
// MessageDeletionTests.swift, MessageEditHistoryTests.swift, QuickReactionChoicesTests.swift, ReactionDetailsPresentationTests.swift,
// MessageClusterAndReactionLayoutTests.swift, MessageActionsOverlayLayoutTests.swift and ChatListSelectionTests.swift
// (MessageBulkCopyTests) (what is checked)
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationReactions, TimelineMessageRecord, TimelineUserReaction } from "../../../backend/backend";
import { fakePeople } from "../../../backend/fake";
import { t } from "../../../i18n";
import { conversationKey, forgetHiddenMessages, hiddenKey, hiddenMessages, hideMessage } from "./hiddenMessages";
import { menuLayout, type MenuLayoutInput } from "./menuLayout";
import { addRecentReaction, defaultReactions, normalized, quickKey, quickReactions, recentKey } from "./quickReactions";
import { canRemoveAlone, detailsContent, keptFilter, pressOf, type ReactionsRead, reactorsOf, unconfirmed, withChange } from "./reactions";
import {
  availableActions,
  canCopy,
  canEdit,
  canReply,
  combinedText,
  copyText,
  deleteCapability,
  deleteRows,
  editedText,
  exactTime,
  expiryText,
  hasActions,
  isBubble,
  isUnsent,
  pendingEditToken,
  type Viewer,
  withVersions,
} from "./rules";

afterEach(() => void vi.useRealTimers());

const hex = (byte: string) => byte.repeat(32);
const [self, ana, ben] = fakePeople.map(({ accountIdHex }) => accountIdHex) as [string, string, string];

function record(change: Partial<TimelineMessageRecord> = {}): TimelineMessageRecord {
  return {
    clientToken: null,
    hasReports: false,
    poll: null,
    messageIdHex: hex("11"),
    sourceMessageIdHex: hex("11"),
    sourceEpoch: null,
    retentionSeconds: null,
    retentionExpiresAt: null,
    direction: "received",
    groupIdHex: "ab".repeat(16),
    sender: ana,
    plaintext: "hello",
    body: { blocks: [], truncated: false, parsed: false, links: [], previewLinks: [], previewReference: null },
    kind: 9,
    tags: [],
    sticker: null,
    timelineAt: 1,
    receivedAt: 1,
    replyToMessageIdHex: null,
    replyPreview: null,
    thread: null,
    media: [],
    groupSystem: null,
    edit: null,
    deleted: false,
    deletionSource: "unknown",
    deletedByMessageIdHex: null,
    invalidationStatus: null,
    recipientConfirmed: false,
    importedFrom: null,
    historyImportProvenance: null,
    ...change,
  };
}
const own = (change: Partial<TimelineMessageRecord> = {}) => record({ direction: "sent", sender: self, ...change });
const viewer: Viewer = { ownAccountIdHex: self, group: true, isAdmin: false, canSend: true };
const edited = { editCount: 2, latestEditMessageIdHex: hex("22"), editedAt: 5 };

describe("editing", () => {
  it("is for own messages that are there", () => {
    expect(canEdit(own(), viewer)).toBe(true);
    expect(canEdit(own({ deleted: true }), viewer)).toBe(false);
    expect(canEdit(own(), { ...viewer, canSend: false })).toBe(false);
    expect(canEdit(record(), viewer)).toBe(false);
    expect(canEdit(own({ invalidationStatus: "rejected" }), viewer)).toBe(false);
    for (const kind of [5, 7, 1009, 1068, 1201, 1210, 4242]) expect(canEdit(own({ kind }), viewer)).toBe(false);
    expect(canEdit(own({ messageIdHex: "pending:1" }), viewer)).toBe(false);
  });

  it("is also for what another device of the account sent", () => {
    expect(canEdit(record({ sender: self }), viewer)).toBe(true);
    expect(canEdit(record({ sender: self }), { ...viewer, ownAccountIdHex: self.toUpperCase() })).toBe(true);
  });

  it("trims the text and refuses one that is blank or too long", () => {
    expect(editedText("  replacement  ")).toBe("replacement");
    expect(editedText(" \n ")).toBeNull();
    expect(editedText("x".repeat(8000))).toBe("x".repeat(8000));
    expect(editedText("x".repeat(8001))).toBeNull();
  });

  it("goes by the token while the message may not be published", () => {
    expect(pendingEditToken(own({ clientToken: "a", sourceMessageIdHex: null }), self)).toBe("a");
    expect(pendingEditToken(own({ clientToken: "a" }), self)).toBeNull();
    expect(pendingEditToken(own({ sourceMessageIdHex: null }), self)).toBeNull();
  });
});

describe("deleting", () => {
  it.each([
    ["own, direct", true, false, false, true],
    ["other's, direct", false, false, false, false],
    ["other's, direct, admin", false, false, true, false],
    ["own, group", true, true, false, true],
    ["other's, group, admin", false, true, true, true],
    ["other's, group", false, true, false, false],
  ])("%s", (_, mine, group, isAdmin, forEveryone) => {
    const row = mine ? own() : record();
    expect(deleteCapability(row, { ...viewer, group, isAdmin })).toEqual({ forMe: true, forEveryone });
  });

  it("is not offered for what is gone already or has no id", () => {
    const nothing = { forMe: false, forEveryone: false };
    expect(deleteCapability(own({ deleted: true }), viewer)).toEqual(nothing);
    expect(deleteCapability(own(), viewer, true)).toEqual(nothing);
    expect(deleteCapability(own({ messageIdHex: "not-hex" }), viewer)).toEqual(nothing);
  });

  it("lets an admin remove others' valid chat messages only", () => {
    const admin = { ...viewer, isAdmin: true };
    expect(deleteCapability(record({ kind: 1068 }), admin).forEveryone).toBe(false);
    expect(deleteCapability(record({ invalidationStatus: "Invalidated" }), admin).forEveryone).toBe(false);
  });

  it("retracts what is one's own, but not what nobody received", () => {
    const unsent = own({ invalidationStatus: "local_publish_failed", sourceMessageIdHex: null });
    expect(deleteCapability(unsent, viewer)).toEqual({ forMe: true, forEveryone: false });
    expect(isUnsent(unsent)).toBe(true);
    for (const row of [own({ invalidationStatus: "Invalidated" }), { ...unsent, recipientConfirmed: true }]) {
      expect(deleteCapability(row, viewer).forEveryone).toBe(true);
      expect(isUnsent(row)).toBe(false);
    }
  });

  it("is for the user only where nothing can be sent", () => {
    const left = { ...viewer, canSend: false };
    expect(deleteCapability(own(), left)).toEqual({ forMe: true, forEveryone: false });
    expect(deleteCapability(record(), { ...left, isAdmin: true })).toEqual({ forMe: true, forEveryone: false });
  });

  it("offers both ways as rows, or one Delete for this device (5.2.20)", () => {
    expect(deleteRows({ forMe: true, forEveryone: true })).toBe("both");
    expect(deleteRows({ forMe: true, forEveryone: false })).toBe("thisDevice");
    expect(deleteRows(deleteCapability(record(), { ...viewer, isAdmin: true }))).toBe("both");
    expect(deleteRows(deleteCapability(record(), viewer))).toBe("thisDevice");
  });
});

describe("the menu", () => {
  it("has what can be done, in the design's order", () => {
    expect(availableActions(own({ edit: edited }), viewer)).toEqual(["reply", "forward", "copy", "edit", "select", "info", "delete"]);
    expect(availableActions(record(), viewer)).toEqual(["reply", "forward", "copy", "select", "info", "delete"]);
    expect(availableActions(record(), { ...viewer, canSend: false })).toEqual(["forward", "copy", "select", "info", "delete"]);
    expect(availableActions(record({ plaintext: " " }), viewer)).toEqual(["reply", "select", "info", "delete"]);
    expect(availableActions(own({ invalidationStatus: "local_publish_failed", sourceMessageIdHex: null }), viewer)[0]).toBe("retry");
  });

  it("offers Forward for what has text or attachments, also where nothing can be written", () => {
    const media = [{ type: "accepted" as const, attachmentIndex: 0, reference: { mediaType: "image/png", locators: [] } as never }];
    expect(availableActions(record({ plaintext: "", media }), viewer)).toContain("forward");
    expect(availableActions(record({ kind: 1068 }), viewer)).not.toContain("forward");
  });

  it("leaves the edit history to the Edited label", () => {
    expect(availableActions(own({ edit: edited }), viewer)).not.toContain("history");
  });

  it("is there for bubbles MDK knows", () => {
    expect(hasActions(record(), t)).toBe(true);
    expect(hasActions(record({ deleted: true }), t)).toBe(false);
    expect(hasActions(own({ messageIdHex: "pending:1" }), t)).toBe(false);
    for (const kind of [5, 7, 1009, 1202, 1210]) expect(isBubble(record({ kind }), t)).toBe(false);
    expect(isBubble(record({ kind: 1201, plaintext: "no JSON" }), t)).toBe(false);
    expect(isBubble(record({ kind: 1201, plaintext: '{"text":"Reading"}' }), t)).toBe(true);
    expect(canReply(record({ deleted: true }), viewer)).toBe(false);
  });
});

describe("copying", () => {
  const nobody = () => null;
  it("copies the text as it was written, with names", () => {
    const npub = fakePeople[1]?.npub ?? "";
    const row = record({ plaintext: `**Hi** @${npub},\n  see‮ it` });
    expect(copyText(row, () => "Ana", t)).toBe("**Hi** @Ana,\n  see‮ it");
    expect(copyText(row, nobody, t)).toBe(row.plaintext);
  });

  it("copies an unsupported event as a whole, also an empty one", () => {
    const row = record({ kind: 4242, plaintext: "" });
    expect(canCopy(row)).toBe(true);
    expect(JSON.parse(copyText(row, nobody, t))).toMatchObject({ kind: 4242, content: "" });
    expect(canCopy(record({ plaintext: "" }))).toBe(false);
  });

  it("names a poll, and reads an agent's text only", () => {
    expect(copyText(record({ kind: 1068, plaintext: "Tea?" }), nobody, t)).toBe("📊 Poll: Tea?");
    expect(copyText(record({ kind: 1201, plaintext: '{"text":"Reading","status":"x"}' }), nobody, t)).toBe("Reading");
  });

  it("joins several in their order, without those that are blank", () => {
    expect(combinedText(["first", "  ", "second", ""])).toBe("first\n\nsecond");
    expect(combinedText([" ", ""])).toBe("");
  });

  it("keeps long texts and their white space when several are copied", () => {
    const first = `  **Heading**\n\n${"First message\n".repeat(150)}\n`;
    const second = "\t```swift\nlet value = 1\n```\n\n[link](https://example.com)  ";
    expect(combinedText(["", first, second, " \n\t"])).toBe(`${first}\n\n${second}`);
  });
});

describe("the edit history", () => {
  const version = (id: string, editedAt: number) => ({ messageIdHex: id, editedAt, plaintext: `text\n${id}` });
  it("is newest first and numbered from the first edit, over its pages", () => {
    const first = withVersions([], [version("b", 2), version("c", 3)], 3);
    expect(first.map(({ id, number, isCurrent }) => [id, number, isCurrent])).toEqual([["c", 3, true], ["b", 2, false]]);
    expect(first[0]?.text).toBe("text c");
    const all = withVersions(first, [version("a", 1), version("b", 2)].slice(0, 1), 3);
    expect(all.map(({ id, number }) => [id, number])).toEqual([["c", 3], ["b", 2], ["a", 1]]);
    expect(withVersions(all, [version("a", 1)], 3)).toHaveLength(3);
  });

  it("bounds a version to 1000 characters", () => {
    expect(withVersions([], [{ ...version("a", 1), plaintext: "x".repeat(5000) }], 1)[0]?.text).toHaveLength(1000);
  });
});

describe("moments", () => {
  const now = 1_700_000_000;
  const expiry = (retentionExpiresAt: number | null, retentionSeconds: number | null = 60) =>
    expiryText({ retentionSeconds, retentionExpiresAt }, now * 1000, "en-US", t);

  it("are left out when they are not known", () => {
    expect(exactTime(0, "en-US")).toBeNull();
    expect(exactTime(1, "en-US")).not.toBe("");
  });

  it("say in words when a message disappears, also beyond a day", () => {
    expect(expiry(now + 45)).toBe("in 45 seconds");
    expect(expiry(now + 300)).toBe("in 5 minutes");
    expect(expiry(now + 7200)).toBe("in 2 hours");
    expect(expiry(now + 86_399)).toBe("in 23 hours");
    expect(expiry(now + 172_800)).toBe("in 2 days");
    expect(expiry(now + 6 * 86_400 + 3600)).toBe("in 6 days");
    expect(expiry(now)).toBe("Expired");
    expect(expiry(null)).toBeNull();
    expect(expiry(now + 1, 0)).toBeNull();
  });
});

describe("hidden messages", () => {
  function storage() {
    const values = new Map<string, string>();
    return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
  }
  const group = "ab".repeat(16);

  it("are kept for each account and conversation, once", () => {
    const kept = storage();
    expect([...hideMessage("a", group, hex("11").toUpperCase(), kept)]).toEqual([hex("11")]);
    expect([...hideMessage("a", group.toUpperCase(), hex("11"), kept)]).toEqual([hex("11")]);
    hideMessage("b", group, hex("22"), kept);
    expect(hiddenMessages("a", "cd".repeat(16), kept).size).toBe(0);
    expect([...hiddenMessages("a", group, kept)]).toEqual([hex("11")]);
  });

  it("are forgotten with their account only", () => {
    const kept = storage();
    hideMessage("a", group, hex("11"), kept);
    hideMessage("b", group, hex("22"), kept);
    forgetHiddenMessages("a", kept);
    expect(hiddenMessages("a", group, kept).size).toBe(0);
    expect(hiddenMessages("b", group, kept).size).toBe(1);
  });

  it("need real ids, and a place to be kept", () => {
    const kept = storage();
    expect(hideMessage("a", group, "not-hex", kept).size).toBe(0);
    expect(hideMessage("a", "not-hex", hex("11"), kept).size).toBe(0);
    expect(conversationKey("ab:c", group)).not.toBe(conversationKey("ab", group));
    expect(conversationKey(" ", group)).toBeNull();
    expect(hideMessage("a", group, hex("11"), { getItem: () => null, setItem: () => {} }).size).toBe(0);
  });

  it("are none when what is stored is something else", () => {
    for (const stored of ["no JSON", "null", "[]", '{"1:a":"x"}', `{"1:a:${group}":[1,"zz"]}`]) {
      const kept = storage();
      kept.setItem(hiddenKey, stored);
      expect(hiddenMessages("a", group, kept).size).toBe(0);
    }
  });
});

describe("quick reactions", () => {
  function storage(values: Record<string, unknown> = {}) {
    const all = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
    return { getItem: (key: string) => all.get(key) ?? null, setItem: (key: string, value: string) => void all.set(key, value) };
  }

  it("are the design's six at first", () => {
    expect(defaultReactions).toEqual(["❤️", "👍", "😂", "😮", "😢", "🙏"]);
    expect(quickReactions(storage())).toEqual(["❤️", "👍", "😂", "😮", "😢", "🙏"]);
  });

  it("are six, different ones, filled with the usual ones", () => {
    expect(normalized(["🔥", "🔥", "\u{202E}", "👍"])).toEqual(["🔥", "👍", "❤️", "😂", "😮", "😢"]);
    expect(normalized([])).toEqual(defaultReactions);
    expect(normalized(["❤", "❤️"]).filter((emoji) => emoji.startsWith("❤"))).toHaveLength(1);
    expect(quickReactions(storage())).toEqual(defaultReactions);
  });

  it("are the latest, or those the user chose", () => {
    expect(quickReactions(storage({ [recentKey]: ["🔥"] }))).toEqual(["🔥", "❤️", "👍", "😂", "😮", "😢"]);
    const chosen = ["🚀", "✅", "🎉", "👀", "🙏", "💯"];
    expect(quickReactions(storage({ [quickKey]: chosen, [recentKey]: ["🔥"] }))).toEqual(chosen);
  });

  it("remember the latest first", () => {
    const kept = storage();
    for (const emoji of ["🔥", "🎉", "🔥"]) addRecentReaction(emoji, kept);
    expect(quickReactions(kept).slice(0, 2)).toEqual(["🔥", "🎉"]);
  });
});

describe("reactions", () => {
  const tally = (items: [string, string[]][], omittedKinds = 0): ConversationReactions => ({
    items: items.map(([emoji, reactors]) => ({
      emoji,
      count: reactors.length,
      reactors,
      viewerReacted: reactors.includes(self),
      reactionMessageIdHex: null,
    })),
    totalCount: items.reduce((sum, [, reactors]) => sum + reactors.length, 0),
    totalKinds: items.length + omittedKinds,
    omittedKinds,
  });
  const change = (added: string[], removed: string[] = []) => ({ added: new Set(added), removed: new Set(removed) });

  it("show before MDK has them", () => {
    const before = tally([["👍", [self, ana]], ["🎉", [self]]], 1);
    const after = withChange(before, change(["🔥"], ["👍", "🎉"]), self);
    expect(after.items.map(({ emoji, count, viewerReacted }) => [emoji, count, viewerReacted])).toEqual([
      ["👍", 1, false],
      ["🔥", 1, true],
    ]);
    expect(after).toMatchObject({ totalCount: 2, totalKinds: 3, omittedKinds: 1 });
    expect(withChange(tally([["👍", [ana]]]), change(["👍"]), self).items[0]).toMatchObject({ count: 2, reactors: [ana, self] });
    expect(withChange(before, undefined, self)).toBe(before);
  });

  it("need nothing of their own once MDK shows them", () => {
    const left = unconfirmed(change(["👍", "🔥"], ["🎉", "🚀"]), tally([["👍", [self]], ["🎉", [self]]]));
    expect([[...left.added], [...left.removed]]).toEqual([["🔥"], ["🎉"]]);
  });

  it("are taken back only when nothing else goes with them", () => {
    expect(canRemoveAlone("🥾", tally([["🥾", [self]], ["🎉", [ana]]]))).toBe(true);
    expect(canRemoveAlone("🥾", tally([["🥾", [self]]], 1))).toBe(false);
    expect(canRemoveAlone("🥾", tally([["🥾", [self]], ["🎉", [self]]]))).toBe(false);
  });

  it("are toggled by a press when they are emoji", () => {
    const press = (emoji: string, mine = false, omitted = 0) => pressOf(emoji, tally([[emoji, [mine ? self : ana]]], omitted));
    expect(press("❤️")).toBe("toggle");
    expect(press("1")).toBe("showDetails");
    expect(press("©")).toBe("showDetails");
    expect(press(`😀${"́".repeat(100)}`)).toBe("showDetails");
    expect(press(":party:")).toBe("showDetails");
    expect(press(":party:", true)).toBe("toggle");
    expect(press(":party:", true, 1)).toBe("showDetails");
    expect(pressOf("🎉", tally([]))).toBe("showDetails");
  });

  const by = (emoji: string, sender: string): TimelineUserReaction => ({
    reactionMessageIdHex: hex("33"),
    targetMessageIdHex: hex("11"),
    sender,
    emoji,
    reactedAt: 1,
  });
  const loaded = (...reactions: TimelineUserReaction[]): ReactionsRead => ({ phase: "loaded", reactions, error: null });
  const loading: ReactionsRead = { phase: "loading", reactions: null, error: null };
  const failed: ReactionsRead = { phase: "failed", reactions: null, error: "x" };
  const groups = (content: ReturnType<typeof detailsContent>) =>
    content.type === "details" ? content.groups.map(({ emoji, senders }) => [emoji, senders]) : content.type;

  it("are listed at once when the row names everybody", () => {
    expect(groups(detailsContent(loading, tally([["👍", [ana]]]), self))).toEqual([["👍", [ana]]]);
    expect(groups(detailsContent(loading, tally([["👍", [ana]]], 1), self))).toBe("loading");
    expect(groups(detailsContent(loading, null, self))).toBe("loading");
  });

  it("are all that was read, by how many there are", () => {
    const content = detailsContent(loaded(by("🎉", ana), by("👍", ana), by("👍", ben), by("👍", ben)), null, self);
    expect(groups(content)).toEqual([["👍", [ana, ben]], ["🎉", [ana]]]);
  });

  it("follow the row in what the user just did", () => {
    const read = loaded(by("👍", self), by("👍", ana), by("🎉", ben));
    expect(groups(detailsContent(read, tally([["👍", [ana]], ["🔥", [self]]]), self))).toEqual([["👍", [ana]], ["🔥", [self]]]);
    // A row that leaves kinds out says nothing of those it does not have.
    expect(groups(detailsContent(read, tally([], 2), self))).toEqual([["👍", [ana, self]], ["🎉", [ben]]]);
  });

  it("say when there are none, or they could not be read", () => {
    expect(detailsContent(loaded(), null, self).type).toBe("empty");
    expect(detailsContent(failed, tally([["👍", [ana]]]), self).type).toBe("failed");
    expect(detailsContent({ ...loaded(by("👍", ana)), phase: "failed" }, null, self)).toMatchObject({ refreshFailed: true });
    expect(detailsContent({ ...loaded(), phase: "failed" }, null, self).type).toBe("failed");
  });

  it("list the user first, then by name", () => {
    const all = [
      { emoji: "👍", senders: [ben, ana, self], count: 3 },
      { emoji: "🎉", senders: [ana], count: 1 },
    ];
    const names = (id: string) => ({ [ana]: "ana", [ben]: "Ben" })[id] ?? "Zoe";
    expect(reactorsOf(all, null, self, names)).toEqual([
      { sender: self, emojis: ["👍"] },
      { sender: ana, emojis: ["👍", "🎉"] },
      { sender: ben, emojis: ["👍"] },
    ]);
    expect(reactorsOf(all, "🎉", self, names)).toEqual([{ sender: ana, emojis: ["🎉"] }]);
  });

  it("keep the chosen emoji until the list has it no more", () => {
    const details = detailsContent(loaded(by("👍", ana)), null, self);
    expect(keptFilter("🎉", { type: "loading" })).toBe("🎉");
    expect(keptFilter("👍", details)).toBe("👍");
    expect(keptFilter("🎉", details)).toBeNull();
  });
});

describe("the menu's place", () => {
  const input: MenuLayoutInput = {
    width: 390,
    height: 844,
    bubble: { left: 100, top: 300, width: 280, height: 60 },
    bodyHeight: 40,
    menuHeight: 290,
    reactions: 7,
    alignsRight: true,
  };
  it("keeps the bubble where it is when there is room", () => {
    expect(menuLayout(input)).toEqual({ top: 238, left: 58, width: 320, previewHeight: 60, excerptHeight: null, menuHeight: 290 });
    expect(menuLayout({ ...input, reactions: 0, alignsRight: false })).toMatchObject({ top: 300, left: 100, width: 240 });
  });

  it("moves what does not fit into the screen", () => {
    expect(menuLayout({ ...input, bubble: { ...input.bubble, top: 780 } }).top).toBe(844 - 12 - (62 + 60 + 10 + 290));
    expect(menuLayout({ ...input, bubble: { ...input.bubble, top: -500 } }).top).toBe(12);
    expect(menuLayout({ ...input, bubble: { ...input.bubble, left: 4, width: 60 } }).left).toBe(12);
  });

  it("cuts a long text, and a menu that is higher than the screen", () => {
    const long = menuLayout({ ...input, bubble: { ...input.bubble, height: 1000 }, bodyHeight: 960 });
    expect(long).toMatchObject({ excerptHeight: 220, previewHeight: 260 });
    const low = menuLayout({ ...input, height: 360 });
    expect(low.menuHeight).toBe(360 - 24 - 100 - 10 - 62);
    expect(menuLayout({ ...input, bubble: { ...input.bubble, height: 1000 }, bodyHeight: null }).previewHeight).toBe(844 - 24 - 62 - 10 - 290);
  });
});
