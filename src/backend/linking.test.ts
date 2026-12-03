// SPDX-License-Identifier: AGPL-3.0-only
// The linking area of the fake, which answers as src-tauri/src/commands/linking.rs does (flow A).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CodeLinkState } from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import { fakeLinkTiming, fakeSourceCode, fakeTargetCode } from "./fake/areas/linking";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");

afterEach(() => vi.useRealTimers());

async function device() {
  const backend = createFakeBackend();
  const { commands } = backend;
  const told: CodeLinkState["type"][] = [];
  await backend.listen("codeLinkChanged", ({ state }) => told.push(state.type));
  return { backend, commands, told };
}

describe("the new device", () => {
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

describe("the old device", () => {
  it("asks to approve a new device's code, and links it", async () => {
    vi.useFakeTimers();
    const { commands } = await device();
    const { scopeId } = await unwrap(commands.activateAccountScope(ava.accountIdHex));
    expect(await unwrap(commands.approveCodeLink("Link a device"))).toBe(false);
    const asked = await unwrap(commands.scanLinkCode(scopeId, fakeTargetCode));
    expect(asked).toEqual({ type: "approve", deviceName: "Anna's phone", platform: "iOS", accountIdHex: ava.accountIdHex });
    expect(await unwrap(commands.approveCodeLink("Link a device"))).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(await commands.codeLinkState()).toEqual({ type: "linked", accountIdHex: ava.accountIdHex });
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
