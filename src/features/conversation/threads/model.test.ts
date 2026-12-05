// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-linux/tests/app/thread_send_test.odin: no send path goes out while the root is checked, unavailable or could
// not be checked, and what was written stays.
import { beforeEach, describe, expect, it } from "vitest";
import { createFakeBackend, type FakeBackend } from "../../../backend/fake";
import { toasts } from "../../../ui";
import { maxMessageLength } from "../composer/sizeLimit";
import { createThreadComposer } from "./model";
import type { Placement } from "./rules";

const root = "11".repeat(32);
const npub = `npub1${"q".repeat(58)}`;
let backend: FakeBackend;
let placement: Placement;

const composer = () =>
  createThreadComposer({
    backend,
    scopeId: "1",
    groupIdHex: "aa".repeat(32),
    parent: () => root,
    placement: () => placement,
    members: () => [{ accountIdHex: "bb".repeat(32), npub, displayName: "Ana" }],
  });

beforeEach(() => {
  backend = createFakeBackend();
  placement = "ready";
  toasts.dismiss();
});

describe("the composer of a thread", () => {
  for (const [paused, text] of [
    ["checking", "Checking the original message…"],
    ["unavailable", "Original message unavailable"],
    ["error", "Couldn't check the original message. Please try again."],
  ] as const) {
    it(`sends nothing while the root is ${paused}, says so and keeps the text`, () => {
      placement = paused;
      const model = composer();
      model.setText("hello");
      expect(model.send(true)).toBe(false);
      expect(model.state().text).toBe("hello");
      expect(toasts.active()?.title).toBe(text);
      expect(backend.calls("sendThreadMessage")).toHaveLength(0);
    });
  }

  it("sends nothing blank, nor while the conversation cannot send", () => {
    const model = composer();
    model.setText("   ");
    expect(model.send(true)).toBe(false);
    model.setText("hi");
    expect(model.send(false)).toBe(false);
    expect(backend.calls("sendThreadMessage")).toHaveLength(0);
  });

  it("sends the mentions as keys, and empties itself", () => {
    const model = composer();
    model.setText("hi @An");
    model.pickMention({ accountIdHex: "bb".repeat(32), npub, displayName: "Ana" });
    expect(model.state().text).toBe("hi @Ana ");
    expect(model.send(true)).toBe(true);
    expect(model.state().text).toBe("");
    expect(model.isEmpty()).toBe(true);
    expect(backend.calls("sendThreadMessage")[0]?.slice(2)).toEqual([root, `hi @${npub}`, []]);
  });

  it("refuses a text that is too long, as the conversation's composer does", () => {
    const model = composer();
    model.setText("x".repeat(maxMessageLength + 3));
    expect(model.overage()).toBe(3);
    expect(model.send(true)).toBe(false);
    expect(model.state().text).toHaveLength(maxMessageLength + 3);
  });
});
