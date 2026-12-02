// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { createFakeBackend, fakeAccount, fakePeople } from "../backend/fake";
import { ConnectedApp } from "./ConnectedApp";

afterEach(cleanup);

it("tells the back end whether there is a connection, until it is gone", () => {
  const backend = createFakeBackend();
  const { unmount } = render(<ConnectedApp backend={backend} />);
  expect(backend.calls("setMediaConnectivity")).toEqual([[true]]);
  unmount();
  window.dispatchEvent(new Event("online"));
  expect(backend.calls("setMediaConnectivity")).toHaveLength(1);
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
