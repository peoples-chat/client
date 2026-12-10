// SPDX-License-Identifier: AGPL-3.0-only
// The old device's side of a link by code (docs/device-linking-protocol.md: flow A, flow B with the rows of 6.4, the
// approval of 6.6, the cases of section 7), worded as section 9, on Settings → Linked devices → Link a new device.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectedApp } from "../../app/ConnectedApp";
import type { CodeLinkState, Commands } from "../../backend/backend";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople, fakePhone, ok } from "../../backend/fake";
import { type FakePhone } from "../../backend/fake/areas/phone";
import { fakeCheckEmoji, fakeLinkTiming, fakeRightRow, fakeSourceCode } from "../../backend/fake/areas/linking";
import { hideContentKey } from "../lock/appLock";
import { deviceLinksOf } from "./useDeviceLinks";

const [ava] = fakePeople;
const id = ava?.accountIdHex ?? "";
const reason = "Link a new device to your profile";
const timing = { ...fakeLinkTiming };

let backend: FakeBackend;

afterEach(() => {
  cleanup();
  Object.assign(fakeLinkTiming, timing);
});

const say = (state: CodeLinkState) => act(() => backend.emit("codeLinkChanged", { state }));

/** Ava's chats, with Link a new device open, on a computer or a phone. */
async function openSheet(phone: FakePhone | null = null, overrides: Partial<Commands> = {}) {
  backend = createFakeBackend(overrides, { phone });
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava Lind")]);
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("chats");
  const links = deviceLinksOf(backend);
  act(() => links.want(id));
  await waitFor(() => expect(links.state().scope).not.toBeNull());
  act(() => links.present({ type: "codeLink" }));
  const sheet = await screen.findByTestId("code-link-sheet");
  return { sheet, links, scopeId: links.state().scope?.scopeId ?? "" };
}

/** Past the warning of 6.6: Continue. */
async function begin(sheet: HTMLElement) {
  const warning = within(sheet).getByTestId("link-warning");
  expect(warning.textContent).toBe(
    "Only link a device that is in front of you.Nobody from peoples.chat, and no group or contact, will ever ask you to do this.",
  );
  fireEvent.click(within(sheet).getByTestId("link-continue"));
}

describe("before the camera or the code", () => {
  it("warns first, and neither scans nor shows a code until Continue", async () => {
    const { sheet } = await openSheet();
    expect(within(sheet).getByTestId("link-warning")).toBeTruthy();
    expect(backend.calls("showSourceLinkCode")).toEqual([]);
    expect(backend.calls("scanLinkCode")).toEqual([]);
  });
});

describe("flow B on the old device: a computer shows its code", () => {
  it("shows where the code will be, saying it connects, within 200 ms while the relays are slow (#465)", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    fakeLinkTiming.connectAfter = 1000;
    const { sheet } = await openSheet();
    await begin(sheet);
    const opened = performance.now();
    const pending = await within(sheet).findByTestId("link-code-pending", {}, { timeout: 200 });
    expect(performance.now() - opened).toBeLessThan(200);
    expect(within(pending).getByRole("status").textContent).toBe("Connecting…");
    // The words around the code are there already, and no code before the relays connected.
    expect(sheet.textContent).toContain("Scan this with your new device.");
    expect(within(sheet).queryByTestId("qr-code")).toBeNull();
    await within(sheet).findByTestId("link-code", {}, { timeout: 3000 });
    expect(within(sheet).queryByTestId("link-code-pending")).toBeNull();
  });

  it("shows the code on a computer, worded as section 9, never as text to copy or share", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const { sheet, scopeId } = await openSheet();
    await begin(sheet);
    await within(sheet).findByTestId("link-code");
    expect(backend.calls("showSourceLinkCode")).toEqual([[scopeId]]);
    expect(sheet.textContent).toContain("Scan this with your new device.");
    expect(sheet.textContent).toContain("Keep this code to yourself. Don’t send it to anyone and don’t show it on a call.");
    expect(within(sheet).getByTestId("qr-code").getAttribute("aria-label")).toBe("Code for linking");
    expect(sheet.textContent).not.toContain(fakeSourceCode);
    expect(sheet.querySelector("[data-testid*='copy'], [data-testid*='share']")).toBeNull();
    // A computer has no camera to scan with instead.
    expect(within(sheet).queryByTestId("link-scan-instead")).toBeNull();
  });

  it("keeps the code out of recordings and the app switcher on a phone while it is shown (6.6 item 4)", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    // The setting is off here, so only the code hides the screen.
    localStorage.setItem(hideContentKey, "false");
    const phone = fakePhone();
    const { sheet } = await openSheet(phone);
    await begin(sheet);
    await within(sheet).findByText("Point at the code on your new device.");
    expect(sheet.textContent).toContain("No camera here?");
    expect(phone.privacy?.hideContent ?? false).toBe(false);
    fireEvent.click(within(sheet).getByTestId("link-show-instead"));
    await within(sheet).findByTestId("link-code");
    await waitFor(() => expect(phone.privacy?.hideContent).toBe(true));
    // Back to the camera: the code is gone, and so is the protection.
    fireEvent.click(within(sheet).getByTestId("link-scan-instead"));
    await within(sheet).findByText("Point at the code on your new device.");
    await waitFor(() => expect(phone.privacy?.hideContent).toBe(false));
    expect(backend.calls("cancelCodeLink")).toHaveLength(1);
    localStorage.removeItem(hideContentKey);
  });

  it("shows three rows and None of these once scanned, and links with the right row (6.4)", async () => {
    fakeLinkTiming.scanAfter = 10;
    const { sheet } = await openSheet();
    await begin(sheet);
    const rows = await within(sheet).findByTestId("link-rows", {}, { timeout: 3000 });
    expect(sheet.textContent).toContain("Link “Anna's laptop”?");
    expect(sheet.textContent).toContain("Your new device shows three pictures. Tap the same row here.");
    expect(sheet.textContent).toContain("It will be able to read and send your messages as you.");
    expect(within(sheet).getByTestId("link-device").textContent).toBe("Anna's laptopmacOS");
    const buttons = within(rows).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    expect(buttons[fakeRightRow]?.getAttribute("aria-label")).toBe(
      `Row ${fakeRightRow + 1}: ${fakeCheckEmoji.map(({ description }) => description).join(", ")}`,
    );
    expect(within(sheet).getByTestId("link-none").textContent).toBe("None of these");
    fireEvent.click(buttons[fakeRightRow] as HTMLElement);
    expect(backend.calls("pickLinkRow")).toEqual([[fakeRightRow, reason]]);
    const linked = await within(sheet).findByTestId("link-linked", {}, { timeout: 3000 });
    expect(linked.textContent).toBe("Linked.You can remove it at any time in Settings → Linked devices.");
    fireEvent.click(within(sheet).getByTestId("link-done"));
    await waitFor(() => expect(screen.queryByTestId("code-link-sheet")).toBeNull());
  });

  it.each([
    ["a wrong row", 0],
    ["None of these", null],
  ] as const)("stops with %s, and says to cancel on the new device too (6.4)", async (_, row) => {
    fakeLinkTiming.scanAfter = 10;
    const { sheet } = await openSheet();
    await begin(sheet);
    await within(sheet).findByTestId("link-rows", {}, { timeout: 3000 });
    fireEvent.click(within(sheet).getByTestId(row === null ? "link-none" : `link-row-${row}`));
    expect(backend.calls("pickLinkRow")).toEqual([[row, reason]]);
    const ended = await within(sheet).findByTestId("link-ended-notMatched");
    expect(ended.textContent).toContain("Stopped.");
    expect(ended.textContent).toContain("You didn’t tap the row your new device shows, so nothing was shared. Tap Cancel on your new device too.");
  });

  it("keeps the rows when the owner was not proven", async () => {
    const { sheet } = await openSheet(null, { pickLinkRow: async () => ok(false) });
    await begin(sheet);
    say({ type: "pickRow", deviceName: "Anna’s laptop", platform: "macOS", accountIdHex: id, rows: [fakeCheckEmoji], join: false });
    fireEvent.click(await within(sheet).findByTestId("link-row-0"));
    expect((await within(sheet).findByTestId("link-not-proven")).textContent).toBe(
      "Your device didn’t confirm that it’s you, so nothing was shared.",
    );
    expect(within(sheet).getByTestId("link-rows")).toBeTruthy();
  });

  it("says that two devices scanned the code, and shows a new one on Try again (section 7)", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const { sheet } = await openSheet();
    await begin(sheet);
    await within(sheet).findByTestId("link-code");
    say({ type: "ended", reason: "twoAnswers" });
    const ended = await within(sheet).findByTestId("link-ended-twoAnswers");
    expect(ended.textContent).toBe(
      "Stopped.Two devices scanned this code. Make sure nobody else can see your screen, then try again.Try again",
    );
    fireEvent.click(within(ended).getByTestId("link-retry"));
    await within(sheet).findByTestId("link-code");
    expect(backend.calls("showSourceLinkCode")).toHaveLength(2);
  });

  it("ends the link when the sheet is closed", async () => {
    fakeLinkTiming.scanAfter = 60_000;
    const { sheet, links } = await openSheet();
    await begin(sheet);
    await within(sheet).findByTestId("link-code");
    act(() => links.sheetDismissed());
    await waitFor(() => expect(backend.calls("cancelCodeLink")).toHaveLength(1));
  });
});

describe("flow A on the old device: a phone scans", () => {
  it("asks to approve the scanned device with the words of section 9, and the system's authentication (6.6)", async () => {
    const { sheet } = await openSheet(fakePhone());
    await begin(sheet);
    await within(sheet).findByText("Point at the code on your new device.");
    say({ type: "approve", deviceName: "Anna’s phone", platform: "iOS", accountIdHex: id, join: false });
    expect(await within(sheet).findByText("Link this device to Ava Lind’s profile?")).toBeTruthy();
    expect(sheet.textContent).toContain(
      "It will be able to read and send your messages as you. Only continue if you are holding it.",
    );
    expect(within(sheet).getByTestId("link-device").textContent).toBe("Anna’s phoneiOS");
    fireEvent.click(within(sheet).getByTestId("link-approve"));
    await waitFor(() => expect(backend.calls("approveCodeLink")).toEqual([[reason]]));
  });

  // U33 took the name field and the switches out of the approval by emoji; a link by scanning had none, and still asks.
  it("still asks for the warning and the device's own unlock, and nothing else (U33, 6.6)", async () => {
    const { sheet } = await openSheet(fakePhone());
    expect(within(sheet).getByTestId("link-warning")).toBeTruthy();
    await begin(sheet);
    say({ type: "approve", deviceName: "Anna’s phone", platform: "iOS", accountIdHex: id, join: false });
    await within(sheet).findByTestId("link-approve");
    expect(within(sheet).queryAllByRole("textbox")).toEqual([]);
    expect(within(sheet).queryAllByRole("switch")).toEqual([]);
    // Nothing is approved until the user approves, and then only with the system's unlock and its reason.
    expect(backend.calls("approveCodeLink")).toEqual([]);
    fireEvent.click(within(sheet).getByTestId("link-approve"));
    await waitFor(() => expect(backend.calls("approveCodeLink")).toEqual([[reason]]));
    expect(backend.calls("linkDevice")).toEqual([]);
  });

  it("does not link when the owner was not proven, and says so", async () => {
    const { sheet } = await openSheet(fakePhone(), { approveCodeLink: async () => ok(false) });
    await begin(sheet);
    say({ type: "approve", deviceName: "Anna’s phone", platform: "iOS", accountIdHex: id, join: false });
    fireEvent.click(await within(sheet).findByTestId("link-approve"));
    await within(sheet).findByTestId("link-not-proven");
    expect(within(sheet).getByTestId("link-approve")).toBeTruthy();
  });

  it("stops on Cancel, and nothing is shared", async () => {
    const { sheet } = await openSheet(fakePhone());
    await begin(sheet);
    say({ type: "approve", deviceName: "Anna’s phone", platform: "iOS", accountIdHex: id, join: false });
    fireEvent.click(await within(sheet).findByTestId("link-cancel"));
    await waitFor(() => expect(backend.calls("cancelCodeLink")).toHaveLength(1));
    say({ type: "ended", reason: "cancelled" });
    expect((await within(sheet).findByTestId("link-ended-cancelled")).textContent).toContain("Nothing was shared.");
  });

  it("opens the camera again when a scanned code had no answer (section 7)", async () => {
    const { sheet } = await openSheet(fakePhone());
    await begin(sheet);
    await within(sheet).findByText("Point at the code on your new device.");
    say({ type: "ended", reason: "noAnswer" });
    expect((await within(sheet).findByTestId("link-no-answer")).textContent).toBe(
      "No answer from that code. A code changes every two minutes, so that one may have expired. Scan the code it shows now.",
    );
  });

  it("says what to do when it scanned a code of a device that already has the profile (section 7)", async () => {
    const { sheet } = await openSheet(fakePhone());
    await begin(sheet);
    say({ type: "ended", reason: "sameRole" });
    const ended = await within(sheet).findByTestId("link-ended-sameRole");
    expect(ended.textContent).toContain("That code is from a device that already has your profile.");
    fireEvent.click(within(ended).getByTestId("link-retry"));
    await within(sheet).findByText("Point at the code on your new device.");
  });
});

describe("ends without a way to try again from here", () => {
  it.each([
    ["rateLimited", "Too many links this hour."],
    ["remoteSigner", "There is no key to send."],
    ["linkFailed", "The new device has your profile, but isn’t linked yet."],
  ] as const)("%s", async (endReason, title) => {
    const { sheet } = await openSheet();
    await begin(sheet);
    say({ type: "ended", reason: endReason });
    const ended = await within(sheet).findByTestId(`link-ended-${endReason}`);
    expect(within(ended).getByRole("heading").textContent).toBe(title);
    expect(within(ended).queryByTestId("link-retry")).toBeNull();
  });
});
