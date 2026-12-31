// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (`.equatable()`): what is not shown does not draw the
// timeline again (#952).
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { saveDelay } from "../../../backend/fake/composer";
import { createComposer } from "../composer/model";
import { createConversationWindow, type ConversationWindowState } from "./conversationWindow";
import { sameData, sameOnScreen } from "./shown";

const self = fakePeople[0]?.accountIdHex ?? "";
const club = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";
const pass = (milliseconds = 0) => vi.advanceTimersByTimeAsync(milliseconds);

beforeEach(() => void vi.useFakeTimers({ now: new Date("2026-03-02T09:30:00Z") }));
afterEach(() => vi.useRealTimers());

async function openClub() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  const conversation = createConversationWindow({ backend, scopeId, groupIdHex: club });
  conversation.start();
  await pass();
  return { backend, scopeId, conversation };
}

describe("an update of the window", () => {
  test("that brings a saved draft shows nothing new, though its revision is newer", async () => {
    const { backend, scopeId, conversation } = await openClub();
    const before = conversation.state();
    const composer = createComposer({ backend, scopeId, groupIdHex: club });
    composer.follow();
    await pass();
    composer.setText("Half a thought");
    await pass(saveDelay + 10);

    const after = conversation.state();
    // MDK sends the window again with the draft and a new revision (a_draft_comes_with_the_window_and_its_revision_stays_in_rust).
    expect(after.window?.draft.draft?.content).toBe("Half a thought");
    expect(after.window?.revision).not.toEqual(before.window?.revision);
    expect(sameOnScreen(before, after)).toBe(true);
  });

  test("that only moves the revision is passed on: the votes and reactions sheets read again for it", async () => {
    const { conversation } = await openClub();
    const before = conversation.state() as ConversationWindowState & { window: NonNullable<ConversationWindowState["window"]> };
    const { revision } = before.window;
    const next = { ...revision, sequence: String(Number(revision.sequence) + 1) };
    // Rust sends no message again when a vote or reaction was taken back and the same one given by another (window.rs, `update`).
    expect(sameOnScreen(before, { ...before, window: { ...before.window, revision: next } })).toBe(false);
    // The same revision, read again, is the same.
    expect(sameOnScreen(before, { ...before, window: { ...before.window, revision: { ...revision } } })).toBe(true);
  });

  test("that brings a message shows something new", async () => {
    const { backend, scopeId, conversation } = await openClub();
    const before = conversation.state();
    await unwrap(backend.commands.sendTextWithClientToken(scopeId, club, "A new one", [], "token-952"));
    await pass(100);
    expect(conversation.state().window?.messages.length).toBeGreaterThan(before.window?.messages.length ?? 0);
    expect(sameOnScreen(before, conversation.state())).toBe(false);
  });

  test("that changes the header or the paging shows something new", async () => {
    const { conversation } = await openClub();
    const before = conversation.state() as ConversationWindowState & { window: NonNullable<ConversationWindowState["window"]> };
    const window = before.window;
    expect(sameOnScreen(before, { ...before, window: { ...window, header: { ...window.header, memberCount: 99 } } })).toBe(false);
    expect(sameOnScreen(before, { ...before, window: { ...window, hasMoreBefore: !window.hasMoreBefore } })).toBe(false);
    expect(sameOnScreen(before, { ...before, loadingOlder: !before.loadingOlder })).toBe(false);
    // A message that was read again is another object, which is drawn again.
    const [first, ...rest] = window.messages;
    if (!first) throw new Error("the club has messages");
    expect(sameOnScreen(before, { ...before, window: { ...window, messages: [{ ...first }, ...rest] } })).toBe(false);
  });
});

describe("sameData", () => {
  test("compares plain data by what it holds", () => {
    expect(sameData({ a: [1, { b: "c" }], d: null }, { a: [1, { b: "c" }], d: null })).toBe(true);
    expect(sameData({ a: [1] }, { a: [2] })).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameData([1], { 0: 1 })).toBe(false);
  });
});
