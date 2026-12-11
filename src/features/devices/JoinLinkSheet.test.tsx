// SPDX-License-Identifier: AGPL-3.0-only
// Link this device on a device that signed in with the profile key and is not linked: a join by code (spike #474, card 3).
// White Noise's NewDeviceLinkView.swift asks over the relays and compares MDK's emoji; here the device shows its code or
// scans the other device's, and nobody compares anything.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectedApp } from "../../app/ConnectedApp";
import type { CodeLinkState } from "../../backend/backend";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople, fakePhone } from "../../backend/fake";
import type { FakePhone } from "../../backend/fake/areas/phone";
import { fakeCheckEmoji, fakeLinkTiming } from "../../backend/fake/areas/linking";
import { deviceLinksOf } from "./useDeviceLinks";

const [ava] = fakePeople;
const id = ava?.accountIdHex ?? "";
const timing = { ...fakeLinkTiming };

let backend: FakeBackend;

afterEach(() => {
  cleanup();
  Object.assign(fakeLinkTiming, timing);
});

const say = (state: CodeLinkState) => act(() => backend.emit("codeLinkChanged", { state }));

/** Ava's chats on a device that is not linked, with Link this device open, on a computer or a phone. */
async function openJoin(phone: FakePhone | null = null) {
  backend = createFakeBackend({}, { phone });
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava Lind")]);
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("chats");
  const links = deviceLinksOf(backend);
  act(() => links.want(id));
  await waitFor(() => expect(links.state().scope).not.toBeNull());
  act(() => links.present({ type: "joinLink" }));
  const sheet = await screen.findByTestId("join-link-sheet");
  return { sheet, links, scopeId: links.state().scope?.scopeId ?? "" };
}

describe("flow A: this device shows its code", () => {
  it("shows its code on a computer at once, for the account that is open, with no key and no emoji", async () => {
    const { sheet, scopeId } = await openJoin();
    await within(sheet).findByTestId("link-code");
    expect(within(sheet).getByRole("heading", { level: 2, name: "Link this computer" })).toBeTruthy();
    expect(sheet.textContent).toContain("Scan this with your other device.");
    expect(sheet.textContent).toContain("On your other device, open Settings → Linked devices → Link a new device.");
    await waitFor(() => expect(backend.calls("showJoinCode")).toHaveLength(1));
    expect(backend.calls("showJoinCode")[0]?.[0]).toBe(scopeId);
    expect(backend.calls("showJoinCode")[0]?.[1]).toBe("Computer");
    // Not the keyless handover of a new install, and not MDK's request with its emoji comparison.
    expect(backend.calls("showLinkCode")).toEqual([]);
    expect(backend.calls("startDeviceLink")).toEqual([]);
    expect(sheet.textContent).not.toMatch(/emoji|match/i);
    // A computer has no camera to scan with.
    expect(within(sheet).queryByTestId("link-scan-instead")).toBeNull();
  });

  it("is linked once the other device scanned and approved, and then shows what came over", async () => {
    fakeLinkTiming.scanNewDeviceAfter = 10;
    fakeLinkTiming.approveAfter = 10;
    const { sheet, links } = await openJoin();
    const linked = await within(sheet).findByTestId("link-linked", {}, { timeout: 3000 });
    expect(linked.textContent).toContain("Linked.");
    expect(linked.textContent).toContain("Your chats appear here as your other device adds this one to them.");
    expect(backend.calls("confirmDeviceLinkMatch")).toEqual([]);
    // The fake's device group: this device and the other one.
    await waitFor(() => expect(links.state().devices).toHaveLength(2));
    fireEvent.click(within(sheet).getByTestId("link-done"));
    await waitFor(() => expect(links.state().sheet).toEqual({ type: "linkSummary" }));
    expect(screen.queryByTestId("join-link-sheet")).toBeNull();
  });

  it("waits while the other device's user approves", async () => {
    const { sheet } = await openJoin();
    await within(sheet).findByTestId("link-code");
    say({ type: "waitingForApproval" });
    expect((await within(sheet).findByTestId("link-waiting")).textContent).toBe("Waiting for your other device…");
    say({ type: "linking", accountIdHex: id });
    expect((await within(sheet).findByTestId("link-waiting")).textContent).toBe("Linking…");
  });

  it("ends the join when the sheet is closed while it runs", async () => {
    const { sheet, links } = await openJoin();
    await within(sheet).findByTestId("link-code");
    act(() => links.sheetDismissed());
    await waitFor(() => expect(backend.calls("cancelCodeLink")).toHaveLength(1));
  });
});

describe("flow B: a phone scans the other device's code", () => {
  it("offers the camera instead of its code, and the way back to the code", async () => {
    const { sheet } = await openJoin(fakePhone({ system: "ios" }));
    await within(sheet).findByTestId("link-code");
    expect(within(sheet).getByRole("heading", { level: 2, name: "Link this phone" })).toBeTruthy();
    expect(backend.calls("showJoinCode")[0]?.[1]).toBe("iPhone");
    expect(backend.calls("showJoinCode")[0]?.[2]).toBe("iOS");
    fireEvent.click(within(sheet).getByTestId("link-scan-instead"));
    expect(await within(sheet).findByText("Point at the code on your other device.")).toBeTruthy();
    // The code no longer runs while the camera is on.
    await waitFor(() => expect(backend.calls("cancelCodeLink")).toHaveLength(1));
    expect(within(sheet).queryByTestId("link-code")).toBeNull();
    fireEvent.click(within(sheet).getByTestId("link-show-instead"));
    await within(sheet).findByTestId("link-code");
    expect(backend.calls("showJoinCode")).toHaveLength(2);
  });

  it("shows the three pictures to tap on the other device, then links", async () => {
    const { sheet } = await openJoin(fakePhone({ system: "ios" }));
    await within(sheet).findByTestId("link-code");
    say({ type: "checkEmoji", emoji: fakeCheckEmoji });
    expect(await within(sheet).findByText("Tap these on your other device.")).toBeTruthy();
    expect(within(sheet).getByTestId("check-emoji").textContent).toBe("🐶Dog🐱Cat🦁Lion");
    say({ type: "linked", accountIdHex: id });
    expect(await within(sheet).findByTestId("link-linked")).toBeTruthy();
  });
});

describe("how a join ends", () => {
  it.each([
    ["otherProfile", "The two devices are signed in to different profiles, so nothing was shared.", false],
    ["otherDeviceOutdated", "Your other device has an older version of peoples.chat. Update it and try again.", false],
    ["answeredElsewhere", "Another of your devices answered this request.", true],
    ["notVerified", "The devices couldn’t verify each other, so they weren’t linked.", true],
  ] as const)("says %s, and offers to try again only where that can help", async (reason, words, retry) => {
    const { sheet } = await openJoin();
    await within(sheet).findByTestId("link-code");
    say({ type: "ended", reason });
    const ended = await within(sheet).findByTestId(`link-ended-${reason}`);
    expect(ended.textContent).toContain(words);
    expect(ended.textContent).not.toMatch(/emoji/i);
    expect(within(sheet).queryByTestId("link-retry") !== null).toBe(retry);
    if (retry) {
      fireEvent.click(within(sheet).getByTestId("link-retry"));
      await waitFor(() => expect(backend.calls("showJoinCode")).toHaveLength(2));
    }
  });
});
