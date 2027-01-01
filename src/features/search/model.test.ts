// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests (ConversationSearchViewModel, GlobalMessageSearchEngine tests) and
// whitenoise-ios/whitenoise-iosTests (SharedMediaLibraryViewModel and AttachmentHistoryPager tests), with the fake back end
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AttachmentEntry,
  AttachmentPageRead,
  Commands,
  MediaAttachmentReference,
  OpenCommandResult,
  TimelineMessageRecord,
  TimelinePage,
} from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { createConversationSearch, currentMatchOf, positionOf } from "./conversationSearch";
import { findConversationMatches, RESULT_LIMIT, searchAllMessages, type SenderNames } from "./engine";
import { createSharedMediaLibrary, HISTORY_PAGE_LIMIT } from "./libraryModel";
import { described } from "../../backend/fake/kinds";

const self = fakePeople[0]?.accountIdHex ?? "";
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function scoped(overrides: Partial<Commands> = {}) {
  const backend = createFakeBackend(overrides);
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  return { backend, scopeId };
}

async function history(backend: FakeBackend, scopeId: string, groupIdHex: string): Promise<TimelineMessageRecord[]> {
  const page = await unwrap(backend.commands.timelineMessages(scopeId, { groupIdHex, limit: 200 }));
  return page.messages;
}

describe("the search of a conversation", () => {
  async function opened(title = "Weekend trip", overrides: Partial<Commands> = {}) {
    const { backend, scopeId } = await scoped(overrides);
    const groupIdHex = groupOf(title);
    const shown: string[] = [];
    const search = createConversationSearch({
      findMatches: (words) => findConversationMatches(backend, scopeId, groupIdHex, words),
      navigate: (id) => shown.push(id),
    });
    return { backend, scopeId, groupIdHex, search, shown };
  }

  it("asks Rust for every match of the history, once for each query, and never reads the pages itself", async () => {
    const { backend, search, groupIdHex } = await opened();
    search.activate();
    await pass(120);
    expect(backend.calls("conversationSearchMatches")).toEqual([]);
    search.setQuery("Thanks!");
    await pass(120);
    expect(backend.calls("conversationSearchMatches").map(([, group, words]) => [group, words])).toEqual([
      [groupIdHex, ["thanks"]],
    ]);
    // Weekend trip: 260 messages, every sixth of the earlier ones says "Thanks": more than one page of 200.
    expect(search.state().matches.length).toBe(43);
    search.setQuery("thank");
    await pass(120);
    expect(backend.calls("conversationSearchMatches").length).toBe(2);
    expect(backend.calls("timelineMessages")).toEqual([]);
  });

  it("lands on the newest match, which reads 1 of all, and brings it on screen", async () => {
    const { search, shown } = await opened();
    search.activate();
    await pass(0);
    search.setQuery("Thanks");
    await pass(119);
    expect(search.state().searching).toBe(true);
    await pass(1);
    const state = search.state();
    expect(positionOf(state)).toBe(1);
    expect(currentMatchOf(state)).toBe(state.matches.at(-1));
    expect(shown).toEqual([state.matches.at(-1)]);
  });

  it("steps to older and newer matches, asks for each, and stops at the ends", async () => {
    const { search, shown } = await opened("Book club");
    search.activate();
    search.setQuery("morning");
    await pass(120);
    const { matches } = search.state();
    expect(matches.length).toBe(2);
    search.goToNewer();
    expect(positionOf(search.state())).toBe(1);
    search.goToOlder();
    expect(positionOf(search.state())).toBe(2);
    search.goToOlder();
    expect(positionOf(search.state())).toBe(2);
    search.goToNewer();
    expect(shown).toEqual([matches[1], matches[0], matches[1]]);
  });

  it("has no matches for a query without words, and says No matches for one that finds none", async () => {
    const { search } = await opened("Book club");
    search.activate();
    search.setQuery("?!");
    await pass(120);
    expect(search.state()).toMatchObject({ matches: [], currentIndex: null, searching: false });
    search.setQuery("zebra");
    await pass(120);
    expect(search.state()).toMatchObject({ matches: [], currentIndex: null, searching: false });
  });

  it("fails when the matches cannot be found, and a refresh that fails keeps what was found", async () => {
    const { backend, search } = await opened("Book club");
    backend.fail("conversationSearchMatches", { code: "AccountWorkerBusy" });
    search.activate();
    search.setQuery("morning");
    await pass(120);
    expect(search.state()).toMatchObject({ failed: true, searching: false, matches: [] });

    // The next query tries again.
    search.setQuery("morning ");
    await pass(120);
    expect(search.state()).toMatchObject({ failed: false });
    expect(search.state().matches.length).toBe(2);
    backend.fail("conversationSearchMatches", { code: "AccountWorkerBusy" });
    search.historyDidChange();
    await pass(400);
    expect(search.state()).toMatchObject({ failed: false });
    expect(search.state().matches.length).toBe(2);
  });

  it("reads again when the chat's newest message changes, and a recount does not move the reader", async () => {
    const { backend, search, groupIdHex, shown } = await opened("Book club");
    search.activate();
    search.setQuery("morning");
    await pass(120);
    search.goToOlder();
    const reader = currentMatchOf(search.state());
    backend.receiveMessage(groupIdHex, "good morning again");
    search.historyDidChange();
    search.historyDidChange();
    await pass(399);
    expect(search.state().matches.length).toBe(2);
    await pass(1);
    expect(search.state().matches.length).toBe(3);
    expect(currentMatchOf(search.state())).toBe(reader);
    expect(positionOf(search.state())).toBe(3);
    expect(shown.length).toBe(2);
  });

  it("forgets a match that left the conversation and moves on in the direction of the steps", async () => {
    const { search, shown } = await opened("Weekend trip");
    search.activate();
    search.setQuery("thanks");
    await pass(120);
    search.goToOlder();
    const [, , third] = [...search.state().matches].reverse();
    const current = currentMatchOf(search.state())!;
    search.matchUnavailable(current);
    expect(search.state().matches).not.toContain(current);
    expect(currentMatchOf(search.state())).toBe(third);
    expect(shown.at(-1)).toBe(third);
  });

  it("opens from a search of all messages on the message that was chosen", async () => {
    const { search } = await opened("Book club");
    search.activateWithQuery("  morning ", null);
    await pass(120);
    const [older] = search.state().matches;
    search.end();
    search.activateWithQuery("morning", older!);
    await pass(120);
    expect(currentMatchOf(search.state())).toBe(older);
    expect(search.state().query).toBe("morning");
  });

  it("finds nothing the account does not see, and counts again when that changes", async () => {
    const { backend, scopeId, groupIdHex, search } = await opened("Book club");
    search.activate();
    search.setQuery("morning");
    await pass(120);
    const [first, second] = search.state().matches;
    expect(second).toBeDefined();
    // The core leaves out what was deleted for oneself (conversation/withheld.rs); the conversation says it changed.
    await unwrap(backend.commands.hideMessage(scopeId, groupIdHex, first!));
    search.historyDidChange();
    await pass(400);
    expect(search.state().matches).toEqual([second]);
  });

  it("drops a read that lands after it was closed", async () => {
    const { backend, search } = await opened("Book club");
    const gate = backend.hold("conversationSearchMatches");
    search.activate();
    search.setQuery("morning");
    await pass(120);
    search.end();
    gate.release();
    await pass(10);
    expect(search.state()).toMatchObject({ active: false, matches: [], query: "" });
  });

  it("gives the field the focus again when it is opened while open", async () => {
    const { search } = await opened("Book club");
    search.activate();
    const focus = search.state().focusRequest;
    search.activate();
    expect(search.state().focusRequest).toBe(focus + 1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("the search of all messages", () => {
  const names: SenderNames = async (ids) => new Map(ids.map((id) => [id, `name of ${id.slice(0, 4)}`]));
  const scopes = (...titles: string[]) => titles.map((title) => ({ groupId: groupOf(title), title }));

  it("keeps the newest 50 matches of all chats, newest first", async () => {
    const { backend, scopeId } = await scoped();
    const found = await searchAllMessages(backend, scopeId, scopes("Weekend trip", "Book club", "Ana"), "e", names);
    expect(found.length).toBe(RESULT_LIMIT);
    const times = found.map(({ timelineAt }) => timelineAt);
    expect(times).toEqual([...times].sort((a, b) => b - a));
    expect(new Set(found.map(({ id }) => id)).size).toBe(RESULT_LIMIT);
  });

  it("names the chat and the sender, and cuts the snippet around the match", async () => {
    const { backend, scopeId } = await scoped();
    const [result] = await searchAllMessages(backend, scopeId, scopes("Old flat"), "everything", names);
    expect(result).toMatchObject({
      chatTitle: "Old flat",
      groupId: groupOf("Old flat"),
      snippet: { leading: "Thanks for ", match: "everything", trailing: "" },
    });
    expect(result?.senderName).toMatch(/^name of /);
  });

  it("finds nothing for a query without words, and does not ask", async () => {
    const { backend, scopeId } = await scoped();
    expect(await searchAllMessages(backend, scopeId, scopes("Book club"), " ?! ", names)).toEqual([]);
    expect(await searchAllMessages(backend, scopeId, [], "plan", names)).toEqual([]);
    expect(backend.calls("searchMessages")).toEqual([]);
  });

  it("asks Rust once, with the chats and the words, and never reads the pages itself", async () => {
    const { backend, scopeId } = await scoped();
    const many = groupOf("Weekend trip");
    for (let index = 0; index < RESULT_LIMIT; index += 1) backend.receiveMessage(many, `thanks ${index}`);
    const found = await searchAllMessages(backend, scopeId, scopes("Weekend trip", "Book club"), "Thanks!", names);
    expect(found.length).toBe(RESULT_LIMIT);
    expect(found.every(({ snippet }) => snippet.match.toLowerCase() === "thanks")).toBe(true);
    expect(backend.calls("searchMessages")).toEqual([[scopeId, [many, groupOf("Book club")], ["thanks"]]]);
    expect(backend.calls("timelineMessages")).toEqual([]);
  });

  it("fails as the back end does", async () => {
    const { backend, scopeId } = await scoped();
    backend.fail("searchMessages", { code: "AccountWorkerBusy" });
    await expect(searchAllMessages(backend, scopeId, scopes("Book club"), "plan", names)).rejects.toThrow("AccountWorkerBusy");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

const reference = (mediaType: string, fileName: string): MediaAttachmentReference =>
  described({
    locators: [{ kind: "blossom-v1", value: `https://media.example/${fileName}` }],
    ciphertextSha256: "11".repeat(32),
    plaintextSha256: "22".repeat(32),
    nonceHex: "33".repeat(12),
    fileName,
    mediaType,
    version: "v1",
    sourceEpoch: "1",
    sourceEpochIdentity: null,
    dim: null,
    thumbhash: null,
  });

function attach(backend: FakeBackend, groupIdHex: string, mediaType: string, fileName: string, plaintext = "") {
  return backend.receiveEvent(groupIdHex, {
    timeline: { plaintext, media: [{ type: "accepted", attachmentIndex: 0, reference: reference(mediaType, fileName) }] },
  });
}

describe("the shared media library", () => {
  it("reads the newest page and sorts the attachments by kind", async () => {
    const { backend, scopeId } = await scoped();
    const group = groupOf("Book club");
    attach(backend, group, "image/png", "a.png");
    attach(backend, group, "audio/ogg", "v.ogg");
    attach(backend, group, "application/pdf", "doc.pdf");
    const library = createSharedMediaLibrary(backend, scopeId, group);
    const loading = library.load();
    expect(library.state().loading).toBe(true);
    await loading;
    const { items, didLoad, hasMore, loading: still } = library.state();
    expect({ didLoad, hasMore, still }).toEqual({ didLoad: true, hasMore: false, still: false });
    expect(items.map(({ fileName, entry }) => [fileName, entry.category])).toEqual([
      ["doc.pdf", "file"],
      ["v.ogg", "audio"],
      ["a.png", "image"],
    ]);
  });

  it("pages on with Load more, 100 at a time, without repeating an attachment", async () => {
    const { backend, scopeId } = await scoped();
    const group = groupOf("Book club");
    for (let index = 0; index < HISTORY_PAGE_LIMIT + 5; index += 1) attach(backend, group, "image/png", `${index}.png`);
    const library = createSharedMediaLibrary(backend, scopeId, group);
    await library.load();
    expect(library.state()).toMatchObject({ hasMore: true });
    expect(library.state().items.length).toBe(HISTORY_PAGE_LIMIT);
    await library.load({ nextPage: true });
    expect(library.state().items.length).toBe(HISTORY_PAGE_LIMIT + 5);
    expect(library.state().hasMore).toBe(false);
    expect(backend.calls("attachmentHistoryPage").map(([, , limit]) => limit)).toEqual([100, 100]);
  });

  it("reads past pages of custom emoji only, 20 at most", async () => {
    const emojiPage = (index: number): AttachmentPageRead => ({
      type: "page",
      entries: [{ role: "inlineEmoji", category: "image", messageIdHex: `${index}`, attachment: { attachmentIndex: 0 } } as AttachmentEntry],
      version: "1",
      nextCursor: `${index + 1}`,
      hasMore: true,
    });
    let reads = 0;
    const attachmentHistoryPage: Commands["attachmentHistoryPage"] = async () => {
      reads += 1;
      return { status: "ok", data: emojiPage(reads) } as OpenCommandResult<AttachmentPageRead>;
    };
    const { backend, scopeId } = await scoped({ attachmentHistoryPage });
    const library = createSharedMediaLibrary(backend, scopeId, groupOf("Book club"));
    await library.load();
    expect(reads).toBe(21);
    expect(library.state()).toMatchObject({ didLoad: true, items: [], hasMore: true });
  });

  it("starts from the newest once more when the collection changed under it, and fails the second time", async () => {
    let answers: AttachmentPageRead[] = [{ type: "restartRequired" }, { type: "page", entries: [], version: "1", nextCursor: null, hasMore: false }];
    const attachmentHistoryPage: Commands["attachmentHistoryPage"] = async () =>
      ({ status: "ok", data: answers.shift() }) as OpenCommandResult<AttachmentPageRead>;
    const { backend, scopeId } = await scoped({ attachmentHistoryPage });
    const library = createSharedMediaLibrary(backend, scopeId, groupOf("Book club"));
    await library.load();
    expect(library.state()).toMatchObject({ didLoad: true, loadError: false });

    answers = [{ type: "cursorMismatch" }, { type: "restartRequired" }];
    await library.load({ force: true });
    expect(library.state()).toMatchObject({ loadError: true, loading: false });
  });

  it("says that it could not load, and loads again on retry", async () => {
    const { backend, scopeId } = await scoped();
    const group = groupOf("Book club");
    attach(backend, group, "image/png", "a.png");
    backend.fail("attachmentHistoryPage", { code: "AccountWorkerBusy" });
    const library = createSharedMediaLibrary(backend, scopeId, group);
    await library.load();
    expect(library.state()).toMatchObject({ loadError: true, didLoad: false, items: [] });
    await library.load({ force: true });
    expect(library.state()).toMatchObject({ loadError: false, didLoad: true });
    expect(library.state().items.length).toBe(1);
  });

  it("offers Refresh when something was sent since, and starts again when something went", async () => {
    const { backend, scopeId } = await scoped();
    const group = groupOf("Book club");
    const first = attach(backend, group, "image/png", "a.png");
    const library = createSharedMediaLibrary(backend, scopeId, group);
    await library.load();
    await library.refreshVersion();
    expect(library.state().hasNewAttachments).toBe(false);

    attach(backend, group, "image/png", "b.png");
    await library.refreshVersion();
    expect(library.state().hasNewAttachments).toBe(true);
    expect(library.state().items.length).toBe(1);

    backend.removeMessage(group, first);
    await library.refreshVersion();
    expect(library.state()).toMatchObject({ hasNewAttachments: false, didLoad: true });
    expect(library.state().items.map(({ fileName }) => fileName)).toEqual(["b.png"]);
  });

  it("takes the links of the messages, newest first", async () => {
    const { backend, scopeId } = await scoped();
    const group = groupOf("Book club");
    backend.receiveMessage(group, "see https://one.example/a.");
    backend.receiveMessage(group, "and (https://two.example)");
    const library = createSharedMediaLibrary(backend, scopeId, group);
    await library.loadLinks();
    const { links, didLoadLinks, linksTruncated } = library.state();
    expect({ didLoadLinks, linksTruncated }).toEqual({ didLoadLinks: true, linksTruncated: false });
    expect(links.map(({ url }) => url)).toEqual(["https://two.example", "https://one.example/a", "https://example.com"]);
  });

  it("stops the link scan after 2000 messages and says so", async () => {
    let page = 0;
    const timelineMessages: Commands["timelineMessages"] = async () => {
      page += 1;
      const messages = Array.from({ length: 200 }, (_, index) => ({
        messageIdHex: `${page}-${index}`,
        kind: 9,
        deleted: false,
        plaintext: index === 0 ? `https://p${page}.example` : "",
        timelineAt: 100_000 - page * 200 + index,
      })) as TimelineMessageRecord[];
      return { status: "ok", data: { messages, hasMoreBefore: true, hasMoreAfter: false } } as OpenCommandResult<TimelinePage>;
    };
    const { backend, scopeId } = await scoped({ timelineMessages });
    const library = createSharedMediaLibrary(backend, scopeId, groupOf("Book club"));
    await library.loadLinks();
    expect(page).toBe(10);
    expect(library.state()).toMatchObject({ linksTruncated: true });
    expect(library.state().links.length).toBe(10);
  });

  it("says that the links could not be read, and reads them again", async () => {
    const { backend, scopeId } = await scoped();
    backend.fail("timelineMessages", { code: "AccountWorkerBusy" });
    const library = createSharedMediaLibrary(backend, scopeId, groupOf("Book club"));
    await library.loadLinks();
    expect(library.state()).toMatchObject({ linksError: true, didLoadLinks: false });
    await library.loadLinks({ force: true });
    expect(library.state()).toMatchObject({ linksError: false, didLoadLinks: true });
    expect((await history(backend, scopeId, groupOf("Book club"))).length).toBeGreaterThan(0);
  });
});
