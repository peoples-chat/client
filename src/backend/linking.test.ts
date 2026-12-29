// SPDX-License-Identifier: AGPL-3.0-only
// The linking area of the fake, which answers as core/crates/domain/src/api/linking.rs does (flow A).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeLinkState } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import {
  fakeCheckEmoji,
  fakeLinkTiming,
  fakeRightRow,
  fakeSourceCode,
  fakeTargetCode,
} from "./fake/areas/linking";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");

afterEach(() => {
  vi.useRealTimers();
  fakeLinkTiming.scanNewDeviceAfter = null;
});

async function device() {
  const backend = createFakeBackend();
  const { commands } = backend;
  const told: CodeLinkState["type"][] = [];
  await backend.listen("codeLinkChanged", ({ state }) => told.push(state.type));
  return { backend, commands, told };
}

describe("the new device", () => {
  // The fake's other device scans a new device's code only when a test asks (#413).
  beforeEach(() => {
    fakeLinkTiming.scanNewDeviceAfter = fakeLinkTiming.scanAfter;
  });

  it("is not scanned unless a test asks", async () => {
    fakeLinkTiming.scanNewDeviceAfter = null;
    vi.useFakeTimers();
    const { commands } = await device();
    await unwrap(commands.showLinkCode("", ""));
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect((await commands.codeLinkState()).type).toBe("showingCode");
  });

  it("shows a code, is scanned, asks Sign in as …?, and is linked after a yes", async () => {
    vi.useFakeTimers();
    const { commands, told } = await device();
    const shown = await unwrap(commands.showLinkCode("Anna's phone", "iOS"));
    expect(shown).toMatchObject({ type: "showingCode", code: fakeTargetCode });
    await vi.advanceTimersByTimeAsync(fakeLinkTiming.scanAfter + fakeLinkTiming.approveAfter);
    expect(await commands.codeLinkState()).toMatchObject({ type: "confirmSignIn", displayName: "Anna" });
    expect(await commands.answerLinkSignIn(true)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect((await commands.codeLinkState()).type).toBe("linked");
    expect(told).toEqual(["showingCode", "waitingForApproval", "confirmSignIn", "signingIn", "linking", "linked"]);
  });

  it("stops at No, stop, and on cancel", async () => {
    vi.useFakeTimers();
    const { commands } = await device();
    await unwrap(commands.showLinkCode("", ""));
    expect(await commands.answerLinkSignIn(true)).toBe(false);
    await vi.advanceTimersByTimeAsync(fakeLinkTiming.scanAfter + fakeLinkTiming.approveAfter);
    expect(await commands.answerLinkSignIn(false)).toBe(true);
    expect(await commands.codeLinkState()).toEqual({ type: "ended", reason: "declined" });
    await unwrap(commands.showLinkCode("", ""));
    expect(await commands.cancelCodeLink()).toBe(true);
    expect(await commands.codeLinkState()).toEqual({ type: "ended", reason: "cancelled" });
    expect(await commands.cancelCodeLink()).toBe(false);
  });
});

describe("the new device, flow B", () => {
  it("scans the old device's code, shows three emoji, and asks Sign in as …?", async () => {
    vi.useFakeTimers();
    const { commands, told } = await device();
    const emoji = await commands.scanSourceLinkCode(fakeSourceCode, "Anna's laptop", "macOS");
    expect(emoji).toEqual({ type: "checkEmoji", emoji: fakeCheckEmoji });
    await vi.advanceTimersByTimeAsync(fakeLinkTiming.approveAfter);
    expect(await commands.codeLinkState()).toMatchObject({ type: "confirmSignIn", displayName: "Anna" });
    expect(await commands.answerLinkSignIn(true)).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(told).toEqual(["connecting", "checkEmoji", "confirmSignIn", "signingIn", "linking", "linked"]);
  });

  it("refuses a new device's code and what is not a code", async () => {
    const { commands } = await device();
    expect(await commands.scanSourceLinkCode(fakeTargetCode, "", "")).toEqual({ type: "ended", reason: "sameRole" });
    expect(await commands.scanSourceLinkCode("nsec1whatever", "", "")).toEqual({ type: "ended", reason: "notACode" });
    expect(await commands.scanSourceLinkCode("PCL1:AAAA", "", "")).toEqual({ type: "ended", reason: "damagedCode" });
    expect(await commands.codeLinkState()).toEqual({ type: "idle" });
  });
});

describe("a new device signed in with the key (a join, spike #474)", () => {
  it("shows a code, is scanned and approved, and is linked without Sign in as …?", async () => {
    fakeLinkTiming.scanNewDeviceAfter = fakeLinkTiming.scanAfter;
    vi.useFakeTimers();
    const { commands, told } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    const shown = await unwrap(commands.showJoinCode(scopeId, "Anna's phone", "iOS"));
    expect(shown).toMatchObject({ type: "showingCode", code: fakeTargetCode });
    await vi.advanceTimersByTimeAsync(fakeLinkTiming.scanAfter + fakeLinkTiming.approveAfter + 500);
    expect(await commands.codeLinkState()).toEqual({ type: "linked", accountIdHex: ava.accountIdHex });
    expect(told).toEqual(["showingCode", "waitingForApproval", "linking", "linked"]);
  });

  it("flow B: scans the old device's code, shows three emoji, and is linked without Sign in as …?", async () => {
    vi.useFakeTimers();
    const { commands, told } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    const emoji = await unwrap(commands.scanJoinCode(scopeId, fakeSourceCode, "Anna's laptop", "macOS"));
    expect(emoji).toEqual({ type: "checkEmoji", emoji: fakeCheckEmoji });
    await vi.advanceTimersByTimeAsync(fakeLinkTiming.approveAfter + 500);
    expect(told).toEqual(["connecting", "checkEmoji", "linking", "linked"]);
    expect(await unwrap(commands.scanJoinCode(scopeId, fakeTargetCode, "", ""))).toEqual({
      type: "ended",
      reason: "sameRole",
    });
    expect(await commands.scanJoinCode("999", fakeSourceCode, "", "")).toEqual({
      status: "error",
      error: { code: "scopeClosed" },
    });
  });
});

describe("the old device", () => {
  it("asks to approve a new device's code, and links it", async () => {
    vi.useFakeTimers();
    const { commands } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    expect(await unwrap(commands.approveCodeLink("Link a device"))).toBe(false);
    const asked = await unwrap(commands.scanLinkCode(scopeId, fakeTargetCode));
    expect(asked).toEqual({
      type: "approve",
      deviceName: "Anna's phone",
      platform: "iOS",
      accountIdHex: ava.accountIdHex,
      join: false,
    });
    expect(await unwrap(commands.approveCodeLink("Link a device"))).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(await commands.codeLinkState()).toEqual({ type: "linked", accountIdHex: ava.accountIdHex });
  });

  it("flow B: shows its code, offers three rows, and links after the right one", async () => {
    vi.useFakeTimers();
    const { commands, told } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    expect(await unwrap(commands.pickLinkRow(fakeRightRow, "Link a device"))).toBe(false);
    const shown = await unwrap(commands.showSourceLinkCode(scopeId));
    expect(shown).toMatchObject({ type: "showingCode", code: fakeSourceCode });
    await vi.advanceTimersByTimeAsync(fakeLinkTiming.scanAfter);
    const asked = await commands.codeLinkState();
    if (asked.type !== "pickRow") throw new Error(`rows, not ${asked.type}`);
    expect(asked.rows).toHaveLength(3);
    expect(asked.rows[fakeRightRow]).toEqual(fakeCheckEmoji);
    expect(await unwrap(commands.pickLinkRow(fakeRightRow, "Link a device"))).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(await commands.codeLinkState()).toEqual({ type: "linked", accountIdHex: ava.accountIdHex });
    expect(told).toEqual(["showingCode", "connecting", "pickRow", "sending", "linking", "linked"]);
  });

  it("flow B: another row or None of these stops it", async () => {
    vi.useFakeTimers();
    const { commands } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    for (const row of [0, null]) {
      await unwrap(commands.showSourceLinkCode(scopeId));
      await vi.advanceTimersByTimeAsync(fakeLinkTiming.scanAfter);
      expect(await unwrap(commands.pickLinkRow(row, "Link a device"))).toBe(false);
      expect(await commands.codeLinkState()).toEqual({ type: "ended", reason: "notMatched" });
    }
  });

  it("refuses what is not a new device's code, and a closed scope", async () => {
    const { commands } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    const scan = async (text: string) => unwrap(commands.scanLinkCode(scopeId, text));
    expect(await scan("nsec1whatever")).toEqual({ type: "ended", reason: "notACode" });
    expect(await scan("PCL1:AAAA")).toEqual({ type: "ended", reason: "damagedCode" });
    expect(await scan(fakeSourceCode)).toEqual({ type: "ended", reason: "sameRole" });
    expect(await commands.codeLinkState()).toEqual({ type: "idle" });
    expect(await commands.scanLinkCode("999", fakeTargetCode)).toEqual({
      status: "error",
      error: { code: "scopeClosed" },
    });
  });
});
