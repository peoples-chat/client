// SPDX-License-Identifier: AGPL-3.0-only
// The radio path over the fake, and what the real commands send. The rules are those of src-tauri/src/radio/ (#1029).
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it } from "vitest";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import { HOURLY_AIRTIME_MS } from "./fake/areas/radio";
import { createTauriBackend } from "./tauri";

const [alice, bob] = fakePeople;
if (!alice || !bob) throw new Error("the fake knows too few people");

afterEach(() => clearMocks());

describe("the radio path over the fake", () => {
  it("has no radio, the hour's airtime free, and every chat on the internet", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    expect(await unwrap(commands.radioState(scopeId))).toEqual({
      radio: null,
      airtime: { usedMs: 0, capMs: 36_000, left: true, freesAtMs: null },
      transmissions: [],
    });
    expect(HOURLY_AIRTIME_MS).toBe(36 * 1000);
    const group = "ab".repeat(32);
    expect(await unwrap(commands.chatReach(scopeId, group.toUpperCase()))).toEqual({ reach: "internet", radioIssue: null });
    expect(await unwrap(commands.radioMessages(scopeId, group))).toEqual([]);
    expect(await commands.chatReach(scopeId, "not hex")).toMatchObject({ status: "error", error: { code: "InvalidHex" } });
  });

  it("opens the radio's changes with `radio`", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    const opened = await unwrap(commands.openRadioChanges(scopeId, "channel-1"));
    expect(opened.snapshot).toEqual({ kind: "radio" });
  });

  it("answers only the active account's scope", async () => {
    const { commands } = createFakeBackend();
    const { scopeId } = await unwrap(commands.activateAccountScope(alice.accountIdHex));
    await unwrap(commands.activateAccountScope(bob.accountIdHex));
    const closed = { status: "error", error: { code: "scopeClosed" } };
    expect(await commands.radioState(scopeId)).toMatchObject(closed);
    expect(await commands.openRadioChanges(scopeId, "channel-2")).toMatchObject(closed);
  });
});

describe("the real commands", () => {
  it("send the scope and the chat", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => {
      calls.push([command, args]);
      return command === "chat_reach" ? { reach: "radio", radioIssue: null } : [];
    });
    const { commands } = createTauriBackend();
    expect(await unwrap(commands.chatReach("7", "c1c1"))).toEqual({ reach: "radio", radioIssue: null });
    await unwrap(commands.radioMessages("7", "c1c1"));
    expect(calls).toEqual([
      ["chat_reach", { scopeId: "7", groupIdHex: "c1c1" }],
      ["radio_messages", { scopeId: "7", groupIdHex: "c1c1" }],
    ]);
  });
});
