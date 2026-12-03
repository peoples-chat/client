// SPDX-License-Identifier: AGPL-3.0-only
// Thread messages over the fake, and what the real command sends. After the rules of MDK v0.19.0's send_thread_message, as
// src-tauri/src/conversation/threads_tests.rs pins them.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it } from "vitest";
import type { Commands, ConversationWindowUpdate, OpenCommandResult, OpenError, SendSummary } from "./backend";
import { applyConversationUpdate, type ConversationState } from "./conversation";
import { createFakeBackend, fakePeople } from "./fake";
import { createTauriBackend } from "./tauri";

afterEach(clearMocks);

const [alice] = fakePeople;
const bookClub = (3).toString(16).padStart(32, "0");
const missing = "00".repeat(32);

async function data<Data>(answer: Promise<OpenCommandResult<Data>>): Promise<Data> {
  const result = await answer;
  if (result.status === "error") throw new Error(result.error.code);
  return result.data;
}

async function club() {
  const backend = createFakeBackend();
  const { commands } = backend;
  const { scopeId } = await data(commands.activateAccountScope(alice?.npub ?? ""));
  let state: ConversationState | null = null;
  const channel = backend.channel<ConversationWindowUpdate>((message) => {
    if (message.type !== "update") return;
    state = applyConversationUpdate(state, message.data);
    void commands.ackSubscription(message.subId);
  });
  const opened = await data(commands.openConversationWindow(scopeId, bookClub, { type: "latest" }, null, 0, channel));
  state = applyConversationUpdate(state, opened.snapshot);
  const rows = () => (state as ConversationState | null)?.messages.map(({ timeline }) => timeline) ?? [];
  const root = rows().at(-1)?.messageIdHex ?? "";
  return { backend, commands, scopeId, rows, root };
}

const code = (answer: OpenCommandResult<SendSummary>) => (answer.status === "error" ? answer.error.code : null);

describe("a thread message", () => {
  it("is typed as the Rust command is", () => {
    expectTypeOf<Commands["sendThreadMessage"]>().parameters.toEqualTypeOf<
      [string, string, string, string, string[][], ({ headers: HeadersInit } | undefined)?]
    >();
    expectTypeOf<Awaited<ReturnType<Commands["sendThreadMessage"]>>>().toEqualTypeOf<OpenCommandResult<SendSummary>>();
  });

  it("names its root and parent, at any depth, and quotes its parent for a client without threads", async () => {
    const { commands, scopeId, rows, root } = await club();
    const [first] = (await data(commands.sendThreadMessage(scopeId, bookClub.toUpperCase(), root.toUpperCase(), "first", []))).messageIds;
    const [nested] = (await data(commands.sendThreadMessage(scopeId, bookClub, first ?? "", "nested", []))).messageIds;
    await new Promise((resolve) => setTimeout(resolve, 0));
    const of = (id: string | undefined) => rows().find(({ messageIdHex }) => messageIdHex === id);
    expect(of(first)).toMatchObject({
      kind: 1111,
      plaintext: "first",
      thread: { rootMessageIdHex: root, parentMessageIdHex: root },
      replyToMessageIdHex: root,
    });
    expect(of(nested)).toMatchObject({
      thread: { rootMessageIdHex: root, parentMessageIdHex: first },
      replyToMessageIdHex: first,
    });
  });

  it("needs a parent that is here, text, and leaves the thread's tags to MDK", async () => {
    const { commands, scopeId, root } = await club();
    for (const bad of ["", "zz", "abcd"]) expect(code(await commands.sendThreadMessage(scopeId, bookClub, bad, "x", []))).toBe("InvalidHex");
    expect(await commands.sendThreadMessage(scopeId, bookClub, missing, "x", [])).toEqual({
      status: "error",
      error: { code: "Runtime", details: "invalid app message payload: thread parent is unavailable" },
    });
    expect(code(await commands.sendThreadMessage(scopeId, bookClub, root, "  ", []))).toBe("Runtime");
    for (const name of ["E", "K", "P", "e", "k"]) {
      expect(code(await commands.sendThreadMessage(scopeId, bookClub, root, "x", [[name, root]]))).toBe("Runtime");
    }
    await data(commands.sendThreadMessage(scopeId, bookClub, root, "hi :wave:", [["emoji", "wave", "https://example.invalid/w.png"]]));
  });

  it("is refused after a switch of accounts", async () => {
    const { commands, root } = await club();
    const answer = await commands.sendThreadMessage("999", bookClub, root, "x", []);
    expect((answer as { status: "error"; error: OpenError }).error).toEqual({ code: "scopeClosed" });
  });

  it("goes to Rust with the names Tauri expects", async () => {
    const calls: [string, unknown][] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return { published: 1, messageIds: ["ab"], acceptDisposition: "published", maintenanceDisposition: "ready" };
    });
    await createTauriBackend().commands.sendThreadMessage("1", "ab", "cd", "text", [["emoji", "a", "b"]]);
    expect(calls).toEqual([
      [
        "send_thread_message",
        { scopeId: "1", groupIdHex: "ab", parentMessageIdHex: "cd", text: "text", tags: [["emoji", "a", "b"]] },
      ],
    ]);
  });
});
