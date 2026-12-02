// SPDX-License-Identifier: AGPL-3.0-only
// Name This Device after linking: "Name saved" only for the name that was sent, as whitenoise-ios
// Devices/NewDeviceLinkView.swift (NameThisDeviceField) re-reads the live draft when the rename answers.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ConnectedApp } from "../../app/ConnectedApp";
import { createFakeBackend, type FakeBackend, fakeAccount, fakeLinkedDevice, fakePeople } from "../../backend/fake";
import { deviceLinksOf } from "./useDeviceLinks";

afterEach(cleanup);

const [ava] = fakePeople;
const id = ava?.accountIdHex ?? "";
const here = "1".repeat(64);

/** The new device's flow, linked, with this device listed and named by the approving device. */
async function linked(): Promise<{ backend: FakeBackend; sheet: HTMLElement }> {
  const backend = createFakeBackend();
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava")]);
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("chats");
  const links = deviceLinksOf(backend);
  act(() => links.want(id));
  await waitFor(() => expect(links.state().available).toBe(true));
  act(() => links.present({ type: "linkThisDevice" }));
  fireEvent.click(await screen.findByTestId("start-linking"));
  await waitFor(() => expect(backend.calls("startDeviceLink")).toHaveLength(1));
  act(() =>
    backend.setDevices(id, {
      snapshot: { newDevice: { type: "linked" }, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] },
      linkedDevices: [
        fakeLinkedDevice(here, { isThisDevice: true, label: "New Device" }),
        fakeLinkedDevice("2".repeat(64), { label: "MacBook" }),
      ],
    }),
  );
  const sheet = await screen.findByTestId("new-device-link");
  await within(sheet).findByTestId("own-name");
  return { backend, sheet };
}

const nameField = (sheet: HTMLElement) => within(sheet).getByTestId<HTMLInputElement>("own-name");
const typeName = (sheet: HTMLElement, value: string) => fireEvent.change(nameField(sheet), { target: { value } });

it("says Name saved for the name that was sent", async () => {
  const { backend, sheet } = await linked();
  typeName(sheet, "Desk");
  fireEvent.click(within(sheet).getByTestId("save-own-name"));
  expect((await within(sheet).findByTestId("name-saved")).textContent).toBe("Name saved");
  expect(backend.calls("renameLinkedDevice").at(-1)?.slice(1)).toEqual([here, "Desk"]);
});

it("does not say Name saved when the name was edited while it was being sent", async () => {
  const { backend, sheet } = await linked();
  const gate = backend.hold("renameLinkedDevice");
  typeName(sheet, "Desk");
  fireEvent.click(within(sheet).getByTestId("save-own-name"));
  await gate.reached;
  typeName(sheet, "Desk at home");
  await act(async () => gate.release());
  await waitFor(() => expect(within(sheet).getByTestId<HTMLButtonElement>("save-own-name").disabled).toBe(false));
  expect(within(sheet).queryByTestId("name-saved")).toBeNull();
  expect(nameField(sheet).value).toBe("Desk at home");
  // The newer name is saved with its own press.
  fireEvent.click(within(sheet).getByTestId("save-own-name"));
  expect(await within(sheet).findByTestId("name-saved")).toBeTruthy();
  expect(backend.calls("renameLinkedDevice").at(-1)?.slice(1)).toEqual([here, "Desk at home"]);
});

it("does not say Name saved when the rename failed", async () => {
  const { backend, sheet } = await linked();
  backend.fail("renameLinkedDevice", { code: "RuntimeBusy" });
  typeName(sheet, "Desk");
  fireEvent.click(within(sheet).getByTestId("save-own-name"));
  await waitFor(() => expect(backend.calls("renameLinkedDevice").length).toBeGreaterThan(0));
  await waitFor(() => expect(within(sheet).getByTestId<HTMLButtonElement>("save-own-name").disabled).toBe(false));
  expect(within(sheet).queryByTestId("name-saved")).toBeNull();
});
