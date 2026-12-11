// SPDX-License-Identifier: AGPL-3.0-only
// Where calls start (#997): which chats offer them, the build that has no engine, and how a request reaches the call
// overlay. Pressing the buttons, and the overlay's refusal, are in ChatDetails.test.tsx and tests/browser/call-entry.spec.ts.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { PresentedChatRow } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend } from "../../backend/fake";
import { type CallRequest, offersCalls, onCallRequest, requestCall, useCallsAvailable, useCallsOffered, writableRow } from "./entry";
import { setCallsEnabled } from "./enabled";

const own = "aa".repeat(32);
const peer = "bb".repeat(32);

function chat(
  kind: "direct" | "group",
  peerId: string | null,
  row: Partial<PresentedChatRow["row"]> = {},
): PresentedChatRow {
  return {
    row: {
      conversationKind: kind,
      selfMembership: "member",
      pendingConfirmation: false,
      disbanding: false,
      leaveRequestPending: false,
      ...row,
    },
    presentation: { peerId },
  } as unknown as PresentedChatRow;
}

const offered = { ownAccountIdHex: own, available: true, blocked: false, canWrite: true };

afterEach(() => {
  cleanup();
});

describe("which chats offer calls", () => {
  it("a chat of two with someone else, that can be written in, in a build that can call", () => {
    expect(offersCalls({ ...offered, chat: chat("direct", peer) })).toBe(true);
    expect(offersCalls({ ...offered, chat: chat("direct", peer.toUpperCase()) })).toBe(true);
  });

  it("in a group too, since the mesh (#1013)", () => {
    expect(offersCalls({ ...offered, chat: chat("group", null) })).toBe(true);
    expect(offersCalls({ ...offered, chat: chat("group", null), canWrite: false })).toBe(false);
    expect(offersCalls({ ...offered, chat: chat("group", null), available: false })).toBe(false);
  });

  it("not a note to self, or a chat not known yet", () => {
    expect(offersCalls({ ...offered, chat: chat("direct", own.toUpperCase()) })).toBe(false);
    expect(offersCalls({ ...offered, chat: chat("direct", null) })).toBe(false);
    expect(offersCalls({ ...offered, chat: undefined })).toBe(false);
  });

  it("not where the build has no engine, with someone blocked, or in a chat that cannot be written in", () => {
    expect(offersCalls({ ...offered, chat: chat("direct", peer), available: false })).toBe(false);
    expect(offersCalls({ ...offered, chat: chat("direct", peer), blocked: true })).toBe(false);
    expect(offersCalls({ ...offered, chat: chat("direct", peer), canWrite: false })).toBe(false);
  });

  it("a chat's row can be written in while the account is a member, has taken the invitation, and is not leaving", () => {
    expect(writableRow(chat("direct", peer))).toBe(true);
    expect(writableRow(chat("direct", peer, { selfMembership: "left" }))).toBe(false);
    expect(writableRow(chat("direct", peer, { selfMembership: "removed" }))).toBe(false);
    expect(writableRow(chat("direct", peer, { pendingConfirmation: true }))).toBe(false);
    expect(writableRow(chat("direct", peer, { disbanding: true }))).toBe(false);
    expect(writableRow(chat("direct", peer, { leaveRequestPending: true }))).toBe(false);
  });
});

function wrapper(backend: FakeBackend) {
  return ({ children }: { children: ReactNode }) => <BackendProvider backend={backend}>{children}</BackendProvider>;
}

describe("whether the build can make calls", () => {
  it("is the back end's answer, and no until it came", async () => {
    const backend = createFakeBackend();
    const { result } = renderHook(() => useCallsAvailable(), { wrapper: wrapper(backend) });
    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
    cleanup();

    const without = createFakeBackend();
    without.calling.setAvailable(false);
    const none = renderHook(() => useCallsAvailable(), { wrapper: wrapper(without) });
    await act(async () => {});
    expect(none.result.current).toBe(false);
  });
});

describe("whether a call can be started here (#508)", () => {
  it("is no while calls are off on this device, the default, and follows the switch at once", async () => {
    localStorage.clear();
    const backend = createFakeBackend();
    const { result } = renderHook(() => useCallsOffered(), { wrapper: wrapper(backend) });
    await act(async () => {});
    expect(result.current).toBe(false);
    act(() => setCallsEnabled(true));
    await waitFor(() => expect(result.current).toBe(true));
    act(() => setCallsEnabled(false));
    expect(result.current).toBe(false);
  });

  it("is no on, in a build without a call engine", async () => {
    setCallsEnabled(true);
    const without = createFakeBackend();
    without.calling.setAvailable(false);
    const { result } = renderHook(() => useCallsOffered(), { wrapper: wrapper(without) });
    await act(async () => {});
    expect(result.current).toBe(false);
    setCallsEnabled(false);
  });
});

describe("a request", () => {
  it("reaches every listener until it stops listening, and says whether the call was placed", async () => {
    const heard: CallRequest[] = [];
    const stop = onCallRequest(async (request) => {
      heard.push(request);
      return request.video;
    });
    expect(await requestCall({ groupIdHex: "ab", video: true })).toBe(true);
    expect(await requestCall({ groupIdHex: "ab", video: false })).toBe(false);
    stop();
    expect(await requestCall({ groupIdHex: "cd", video: false })).toBe(false);
    expect(heard).toEqual([
      { groupIdHex: "ab", video: true },
      { groupIdHex: "ab", video: false },
    ]);
  });
});
