// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createFakeBackend, fakeAccount, fakeOnboarding, fakePeople, fakeSignIn } from "../backend/fake";
import { deviceLinksOf } from "../features/devices/useDeviceLinks";
import { markBackedUp } from "../features/settings/account/backup";
import { ConnectedApp } from "./ConnectedApp";
import { themeStore } from "./theme/theme";

afterEach(cleanup);

it("tells the back end whether there is a connection, until it is gone", () => {
  const backend = createFakeBackend();
  const { unmount } = render(<ConnectedApp backend={backend} />);
  expect(backend.calls("setMediaConnectivity")).toEqual([[true]]);
  unmount();
  window.dispatchEvent(new Event("online"));
  expect(backend.calls("setMediaConnectivity")).toHaveLength(1);
});

// whitenoise-ios: Core/AppAppearance.swift (the window takes the choice, at start and on each change).
it("gives the app's theme to the system's own parts, at start and when it is chosen", () => {
  const backend = createFakeBackend();
  const { unmount } = render(<ConnectedApp backend={backend} />);
  expect(backend.calls("setAppearance")).toEqual([[{ theme: "system", dark: false }]]);
  act(() => themeStore.setTheme("dark"));
  expect(backend.calls("setAppearance").at(-1)).toEqual([{ theme: "dark", dark: true }]);
  unmount();
  act(() => themeStore.setTheme("system"));
  expect(backend.calls("setAppearance")).toHaveLength(2);
});

// whitenoise-ios: whitenoise_iosApp.swift (connectivityRestored → scheduleConnectivityCatchUp(connectivityRestored: true)).
it("tells the back end each time the network comes back, and not at the start or when it goes", () => {
  const backend = createFakeBackend();
  const { unmount } = render(<ConnectedApp backend={backend} />);
  expect(backend.calls("connectivityRestored")).toEqual([]);
  window.dispatchEvent(new Event("offline"));
  expect(backend.calls("connectivityRestored")).toEqual([]);
  window.dispatchEvent(new Event("online"));
  window.dispatchEvent(new Event("offline"));
  window.dispatchEvent(new Event("online"));
  expect(backend.calls("connectivityRestored")).toEqual([[], []]);
  unmount();
  window.dispatchEvent(new Event("online"));
  expect(backend.calls("connectivityRestored")).toHaveLength(2);
});

/** A profile whose setup on this device is held, and whose first sign-in check found the user's other device. */
function secondDevice() {
  const backend = createFakeBackend();
  const [ava] = fakePeople;
  const id = ava?.accountIdHex ?? "";
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava")]);
  backend.setOnboarding(id, fakeOnboarding(id));
  backend.setDevices(id, { signIns: [fakeSignIn("77".repeat(32), { beforeThisDevice: true })] });
  // The fake's chats have messages, which a device that just signed in would not have yet. Backed up, so the card that
  // backs up the profile (#410, before this one in the list's order) does not take the bring-chats card's place.
  markBackedUp(id, "file");
  const checks = backend.hold("advanceOnboarding");
  render(<ConnectedApp backend={backend} />);
  return { backend, id, checks };
}

// whitenoise-ios: AppState.swift:2395 (acknowledgesSingleDevice), finishAccountSetup (noteSetupFinished), and
// ChatsListView.swift ("Signed in on another device?"). White Noise's offer links by MDK's emoji comparison; devices link by
// QR code only (Brian, 2026-12-10, #473), so it opens Link this device, which shows this device's code (spike #474). Here
// the offer is a screen in place of the chats (#422, UI spec U34, board 7.3.7).
it("on a second device skips the single-device notice and says where the chats are, in place of the chats", async () => {
  const { backend, checks } = secondDevice();
  await screen.findByTestId("account-setup");
  expect(screen.queryByTestId("check-singleDevice")).toBeNull();
  expect(screen.queryByTestId("join-offer")).toBeNull();

  // Every check passes, so the chats open without a press (#433), and the screen takes their place.
  checks.release();
  const offer = await screen.findByTestId("join-offer");
  expect(screen.queryByTestId("chats")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(offer).getByRole("heading", { level: 1 }).textContent).toBe("Your chats are on your other device");
  expect(offer.textContent).toContain("You signed in with your profile key.");
  expect(offer.textContent).toContain("Your other device approves the link, and your chats come over.");
  expect(within(offer).getByTestId("join-offer-link").textContent).toBe("Link this computer");
  expect(within(offer).getByTestId("join-offer-no-device").textContent).toBe("I no longer have that device");
  fireEvent.click(within(offer).getByTestId("join-offer-link"));
  // Link this device shows its code for the other device to scan: a join, no key and no emoji comparison.
  const sheet = await screen.findByTestId("join-link-sheet");
  expect(await within(sheet).findByTestId("link-code")).toBeTruthy();
  const scopeId = deviceLinksOf(backend).state().scope?.scopeId;
  expect(backend.calls("showJoinCode").map(([scope]) => scope)).toEqual([scopeId]);
  expect(backend.calls("startDeviceLink")).toEqual([]);
  expect(backend.calls("showLinkCode")).toEqual([]);
  expect(backend.calls("startFresh")).toEqual([]);
  expect(screen.queryByTestId("join-offer")).toBeNull();
  expect(screen.getByTestId("chats")).toBeTruthy();

  // Closed without a link: the screen does not come back, the chat list's card leads there again.
  fireEvent.click(within(sheet).getByTestId("sheet-close"));
  const card = await screen.findByTestId("bring-chats-card");
  expect(screen.queryByTestId("join-offer")).toBeNull();
  expect(card.textContent).toContain("Bring your chats over");
  fireEvent.click(within(card).getByTestId("bring-chats-link"));
  expect(await screen.findByTestId("join-link-sheet")).toBeTruthy();
});

it("goes on to the chat list with I no longer have that device, where the card brings the chats over", async () => {
  const { backend, checks } = secondDevice();
  await screen.findByTestId("account-setup");
  checks.release();
  fireEvent.click(await screen.findByTestId("join-offer-no-device"));
  expect(await screen.findByTestId("chats")).toBeTruthy();
  expect(screen.queryByTestId("join-offer")).toBeNull();
  expect(screen.queryByTestId("join-link-sheet")).toBeNull();
  // It neither starts fresh nor links: it only goes on.
  expect(backend.calls("startFresh")).toEqual([]);
  expect(backend.calls("showJoinCode")).toEqual([]);

  // Not now puts the card away for this launch.
  const card = await screen.findByTestId("bring-chats-card");
  fireEvent.click(within(card).getByTestId("bring-chats-dismiss"));
  await waitFor(() => expect(screen.queryByTestId("bring-chats-card")).toBeNull());
  expect(screen.queryByTestId("join-offer")).toBeNull();
});

it("does not show the screen on a device that was already signed in, but the card on its chat list", async () => {
  const backend = createFakeBackend();
  const [ava] = fakePeople;
  const id = ava?.accountIdHex ?? "";
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava")]);
  backend.setDevices(id, { signIns: [fakeSignIn("77".repeat(32), { beforeThisDevice: true })] });
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("chats");
  act(() => backend.emit("devicesChanged", { accountIdHex: id, part: "signIns" }));
  await waitFor(() => expect(deviceLinksOf(backend).state().signIns).toHaveLength(1));
  expect(screen.queryByTestId("join-offer")).toBeNull();
  expect(await screen.findByTestId("bring-chats-card")).toBeTruthy();
});

it("shows no card on a device that has nothing to link to", async () => {
  const backend = createFakeBackend();
  const [ava] = fakePeople;
  const id = ava?.accountIdHex ?? "";
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava")]);
  backend.setDevices(id, { signIns: [] });
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("chats");
  act(() => backend.emit("devicesChanged", { accountIdHex: id, part: "signIns" }));
  await waitFor(() => expect(deviceLinksOf(backend).state().signIns).toEqual([]));
  expect(screen.queryByTestId("bring-chats-card")).toBeNull();
});

// whitenoise-mac/whitenoise-mac/Core/AccountExit.swift (leaveSignedOutAccount): the last profile leads to the welcome.
it("leaves the chats for the welcome when another device unlinks the only profile, and says so", async () => {
  const backend = createFakeBackend();
  const [only] = fakePeople;
  const id = only?.accountIdHex ?? "";
  backend.setAccounts([fakeAccount(id, only?.npub ?? "", "Emil Dahl")]);
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("shell");
  act(() => backend.hearUnlink(id));
  expect(await screen.findByTestId("welcome")).toBeTruthy();
  expect(screen.queryByTestId("shell")).toBeNull();
  expect((await screen.findByTestId("unlinked-notice")).textContent).toContain("Emil Dahl");
  expect(backend.calls("removeAccount")).toEqual([]);
});
