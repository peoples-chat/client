// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createFakeBackend, fakeAccount, fakeOnboarding, fakePeople, fakeSignIn } from "../backend/fake";
import { deviceLinksOf } from "../features/devices/useDeviceLinks";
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

// whitenoise-ios: AppState.swift:2395 (acknowledgesSingleDevice), finishAccountSetup (noteSetupFinished), and
// ChatsListView.swift ("Signed in on another device?"). White Noise's offer links by MDK's emoji comparison; devices link by
// QR code only (Brian, 2026-12-10, #473), so it opens Link this device, which shows this device's code (spike #474).
it("on a second device skips the single-device notice and offers Link this device, by code, once the chats are open", async () => {
  const backend = createFakeBackend();
  const [ava] = fakePeople;
  const id = ava?.accountIdHex ?? "";
  backend.setAccounts([fakeAccount(id, ava?.npub ?? "", "Ava")]);
  backend.setOnboarding(id, fakeOnboarding(id));
  // MDK's first sign-in check found the user's other device.
  backend.setDevices(id, { signIns: [fakeSignIn("77".repeat(32), { beforeThisDevice: true })] });
  const checks = backend.hold("advanceOnboarding");
  render(<ConnectedApp backend={backend} />);
  await screen.findByTestId("account-setup");
  expect(screen.queryByTestId("check-singleDevice")).toBeNull();
  expect(screen.queryByTestId("join-offer")).toBeNull();

  // Every check passes, so the chats open without a press (#433).
  checks.release();
  await screen.findByTestId("chats");
  const offer = await screen.findByTestId("join-offer");
  expect(offer.textContent).toContain("Signed in on another device?");
  expect(offer.textContent).toContain("Link this device to your other device to bring your chats here.");
  fireEvent.click(within(offer).getByTestId("confirm"));
  // Link this device shows its code for the other device to scan: a join, no key and no emoji comparison.
  const sheet = await screen.findByTestId("join-link-sheet");
  expect(await within(sheet).findByTestId("link-code")).toBeTruthy();
  const scopeId = deviceLinksOf(backend).state().scope?.scopeId;
  expect(backend.calls("showJoinCode").map(([scope]) => scope)).toEqual([scopeId]);
  expect(backend.calls("startDeviceLink")).toEqual([]);
  expect(backend.calls("showLinkCode")).toEqual([]);
  expect(screen.queryByTestId("join-offer")).toBeNull();
});

it("does not offer linking to a device that was already signed in", async () => {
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
