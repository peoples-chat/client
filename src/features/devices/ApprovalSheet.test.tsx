// SPDX-License-Identifier: AGPL-3.0-only
// A request to link on the device that is signed in (board 7.9.14). White Noise's DeviceLinkApprovalView.swift compares
// MDK's emoji here and links; devices link by QR code only (Brian, 2026-12-10, #473), so it links nothing.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConnectedApp } from "../../app/ConnectedApp";
import type { DeviceLinkPrompt } from "../../backend/backend";
import {
  createFakeBackend,
  type FakeBackend,
  fakeAccount,
  fakeLinkCode,
  fakeLinkedDevice,
  fakePeople,
  fakePhone,
} from "../../backend/fake";
import type { FakePhone } from "../../backend/fake/areas/phone";
import { deviceLinksOf } from "./useDeviceLinks";

const [ava] = fakePeople;
const id = ava?.accountIdHex ?? "";
const here = "11".repeat(32);
const empty = { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] };
const prompt: DeviceLinkPrompt = {
  promptId: "p1",
  slotIdHex: "5".repeat(64),
  requestedAt: 1,
  state: { type: "comparing", code: fakeLinkCode },
};

let backend: FakeBackend;

afterEach(cleanup);

/** Ava's chats, with a device asking to be linked. `ownName` is this device's name in the list, if it is listed. */
async function openApproval(phone: FakePhone | null = null, ownName: string | null = "MacBook") {
  backend = createFakeBackend({}, { phone });
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava Lind")]);
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("chats");
  const links = deviceLinksOf(backend);
  act(() => links.want(id));
  await waitFor(() => expect(links.state().scope).not.toBeNull());
  const scopeId = links.state().scope?.scopeId ?? "";
  act(() => {
    if (ownName !== null)
      backend.setDevices(id, { linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true, label: ownName })] });
    backend.setDevices(id, { snapshot: { ...empty, prompts: [prompt] } } as never);
  });
  const sheet = await screen.findByTestId("approve-link");
  return { sheet, scopeId };
}

// Spike #474 question 1, answered by Brian on 10 December 2026 ("no Yes/No comparison anywhere"): a request from outside a
// link by code is a sign-in to review, with "This was not me", and "To link it, scan its code".
describe("a request of a device that signed in with its key, from outside a link by code (spike #474 question 1)", () => {
  it.each([
    ["a computer", null],
    ["an iPhone", "ios"],
  ] as const)("is a sign-in to review: no emoji, no Yes or No, scan its code, This was not me and Not now, on %s", async (_, system) => {
    const { sheet } = await openApproval(system === null ? null : fakePhone({ system }));
    expect(within(sheet).queryByTestId("emoji-code")).toBeNull();
    expect(within(sheet).queryByTestId("link-device")).toBeNull();
    expect(within(sheet).queryByText(/They match|Do they match|emoji/i)).toBeNull();
    expect(sheet.textContent).not.toMatch(/emoji|match/i);
    expect(within(sheet).getByRole("heading", { level: 2 }).textContent).toBe("New sign-in");
    expect(sheet.textContent).toContain("A device signed in with your profile key");
    expect(sheet.textContent).toContain("To link it, scan its code.");
    expect(within(sheet).getByTestId("outside-scan").textContent).toBe("Scan its code");
    expect(within(sheet).getByTestId("mismatch").textContent).toBe("This was not me");
    expect(within(sheet).getByTestId("not-now").textContent).toBe("Not now");
    // Not now once, beside This was not me, not under the sheet again.
    expect(within(sheet).getAllByTestId("not-now")).toHaveLength(1);
    expect(within(sheet).queryAllByRole("textbox")).toEqual([]);
    expect(within(sheet).queryAllByRole("switch")).toEqual([]);
  });

  it("is a sign-in to review while MDK still prepares it, too", async () => {
    const { sheet } = await openApproval();
    act(() =>
      backend.setDevices(id, { snapshot: { ...empty, prompts: [{ ...prompt, state: { type: "preparing" } }] } } as never),
    );
    await waitFor(() => expect(within(sheet).getByTestId("sign-in-review")).toBeTruthy());
    expect(sheet.textContent).toContain("To link it, scan its code.");
  });

  it("opens Link a new device on Scan its code, links nothing itself, and keeps the request", async () => {
    const { sheet } = await openApproval(fakePhone());
    fireEvent.click(within(sheet).getByTestId("outside-scan"));
    const link = await screen.findByTestId("code-link-sheet");
    expect(within(link).getByTestId("link-warning")).toBeTruthy();
    expect(screen.queryByTestId("approve-link")).toBeNull();
    expect(backend.calls("linkDevice")).toEqual([]);
    expect(backend.calls("declineDeviceLink")).toEqual([]);
    expect(deviceLinksOf(backend).prompt("p1")).toBeDefined();
  });

  it("declines on This was not me, after saying someone else may have the key", async () => {
    const { sheet } = await openApproval();
    fireEvent.click(within(sheet).getByTestId("mismatch"));
    const alert = await screen.findByTestId("mismatch-alert");
    expect(alert.textContent).toContain("someone else may have your profile key");
    expect(backend.calls("linkDevice")).toEqual([]);
    fireEvent.click(within(alert).getByTestId("cancel"));
    await waitFor(() => expect(backend.calls("declineDeviceLink")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("approve-link")).toBeNull());
  });

  it("declines on Not now", async () => {
    const { sheet } = await openApproval();
    fireEvent.click(within(sheet).getByTestId("not-now"));
    await waitFor(() => expect(backend.calls("declineDeviceLink")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId("approve-link")).toBeNull());
    expect(backend.calls("linkDevice")).toEqual([]);
  });
});
