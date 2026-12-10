// SPDX-License-Identifier: AGPL-3.0-only
// The approval on the device that is signed in (UI spec U33, board 7.9.14): the emoji and one button. No name field and no
// switches; both choices go on. White Noise's DeviceLinkApprovalView.swift asks for both (see docs/devices.md).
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
const other = "22".repeat(32);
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

describe("approving a device that asked to be linked", () => {
  it("shows the emoji and one button, with This was not me and Not now beside it, and no name or switches", async () => {
    const { sheet } = await openApproval();
    expect(within(sheet).getByTestId("emoji-code").querySelectorAll("li")).toHaveLength(7);
    expect(within(sheet).getByTestId("link-device").textContent).toBe("They match. Link it");
    expect(within(sheet).getByTestId("mismatch").textContent).toBe("This was not me");
    expect(within(sheet).getByTestId("not-now").textContent).toBe("Not now");
    // Not now once, beside the other answers, not under the sheet again.
    expect(within(sheet).getAllByTestId("not-now")).toHaveLength(1);
    expect(within(sheet).queryAllByRole("textbox")).toEqual([]);
    expect(within(sheet).queryAllByRole("switch")).toEqual([]);
    expect(within(sheet).queryByTestId("new-device-name")).toBeNull();
    expect(within(sheet).queryByTestId("this-device-name")).toBeNull();
  });

  it("sends both choices on, and names the new device New device", async () => {
    const { sheet, scopeId } = await openApproval();
    fireEvent.click(within(sheet).getByTestId("link-device"));
    await waitFor(() =>
      expect(backend.calls("linkDevice")).toEqual([
        [scopeId, "p1", { label: "New device", addToAllChats: true, bringHistory: true }],
      ]),
    );
    await within(sheet).findByText("Linking…");
    // This device has a name: it keeps it.
    expect(backend.calls("renameLinkedDevice")).toEqual([]);
  });

  it.each([
    ["a computer", null, "Computer"],
    ["an iPhone", "ios", "iPhone"],
  ] as const)("names this device what it is when it has no name yet, on %s", async (_, system, name) => {
    const { sheet, scopeId } = await openApproval(system === null ? null : fakePhone({ system }), null);
    fireEvent.click(within(sheet).getByTestId("link-device"));
    await waitFor(() => expect(backend.calls("linkDevice")).toHaveLength(1));
    // MDK makes the device group: this device is in it, without a name.
    act(() =>
      backend.setDevices(id, {
        linkedDevices: [fakeLinkedDevice(here, { isThisDevice: true, label: "" }), fakeLinkedDevice(other, { label: "New device" })],
      }),
    );
    await waitFor(() => expect(backend.calls("renameLinkedDevice")).toEqual([[scopeId, here, name]]));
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
