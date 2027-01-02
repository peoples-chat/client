// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-linux/tests/app/thread_send_test.odin: no send path goes out while the root is checked, unavailable or could
// not be checked, and what was written stays. Who is mentioned and what is sent are the core's
// (conversation/composer/text_tests.rs); here is what the screen shows of them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unwrap } from "../../../backend/call";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { createComposer } from "../composer/model";
import { maxMessageLength } from "../composer/sizeLimit";
import { createThreadComposer } from "./model";
import type { Placement } from "./rules";

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1];
const groupIdHex = seedChats(self).find(({ row }) => row.title === "Weekend trip")?.row.groupIdHex ?? "";
const pass = () => vi.advanceTimersByTimeAsync(0);
let backend: FakeBackend;
let placement: Placement;
let root: string;

async function composer() {
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  root = backend.receiveMessage(groupIdHex, "Where do we meet?");
  // Its members are the chat composer's.
  createComposer({ backend, scopeId, groupIdHex }).follow();
  const model = createThreadComposer({ backend, scopeId, groupIdHex, parent: () => root, placement: () => placement });
  model.follow();
  await pass();
  return model;
}

beforeEach(() => {
  vi.useFakeTimers();
  backend = createFakeBackend();
  placement = "ready";
});
afterEach(() => {
  toasts.dismiss();
  vi.useRealTimers();
});

describe("the composer of a thread", () => {
  for (const [paused, text] of [
    ["checking", "Checking the original message…"],
    ["unavailable", "Original message unavailable"],
    ["error", "Couldn't check the original message. Please try again."],
  ] as const) {
    it(`sends nothing while the root is ${paused}, says so and keeps the text`, async () => {
      placement = paused;
      const model = await composer();
      model.setText("hello");
      expect(model.send(true)).toBe(false);
      await pass();
      expect(model.state().text).toBe("hello");
      expect(toasts.active()?.title).toBe(text);
      expect(backend.calls("sendThreadMessage")).toHaveLength(0);
    });
  }

  it("sends nothing blank, nor while the conversation cannot send", async () => {
    const model = await composer();
    model.setText("   ");
    expect(model.send(true)).toBe(false);
    model.setText("hi");
    expect(model.send(false)).toBe(false);
    await pass();
    expect(backend.calls("sendThreadMessage")).toHaveLength(0);
  });

  it("sends the mentions as keys, and empties itself", async () => {
    const model = await composer();
    model.setText("hi @An");
    model.pickMention({ accountIdHex: ana?.accountIdHex ?? "", npub: ana?.npub ?? "", displayName: "Ana" });
    await pass();
    expect(model.state().text).toMatch(/^hi @\S.* $/);
    const shown = model.state().text;
    expect(model.send(true)).toBe(true);
    expect(model.state().text).toBe("");
    expect(model.isEmpty()).toBe(true);
    await pass();
    expect(backend.calls("sendThreadMessage")[0]?.slice(2)).toEqual([root, `hi @${ana?.npub}`, []]);
    expect(shown).not.toContain("npub");
  });

  it("gives back a text that was refused, and says why", async () => {
    const model = await composer();
    model.setText("hello");
    await pass();
    backend.fail("sendThreadMessage", { code: "Runtime", details: "thread parent is unavailable" });
    expect(model.send(true)).toBe(true);
    expect(model.state().text).toBe("");
    await pass();
    expect(model.state().text).toBe("hello");
    expect(toasts.active()?.title).toBe("Original message unavailable");
  });

  it("refuses a text that is too long, as the conversation's composer does", async () => {
    const model = await composer();
    model.setText("x".repeat(maxMessageLength + 3));
    await pass();
    expect(model.overage()).toBe(3);
    expect(model.send(true)).toBe(false);
    expect(model.state().text).toHaveLength(maxMessageLength + 3);
  });
});
