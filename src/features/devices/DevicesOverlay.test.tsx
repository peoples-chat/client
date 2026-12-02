// SPDX-License-Identifier: AGPL-3.0-only
// The unlinked notice's Delete Everything in the connected app: it works, or says why not and comes back, as
// whitenoise-mac/whitenoise-mac/ContentView.swift (onRemove) and Core/AccountExit.swift (removeUnlinkedAccount) do.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectedApp } from "../../app/ConnectedApp";
import type { WipeOutcome } from "../../backend/backend";
import { createFakeBackend, fakeAccount, fakePeople, ok } from "../../backend/fake";
import { toasts } from "../../ui";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
});

/** Ava is open; Bo is a profile another device unlinked this one from. */
function start(overrides: Parameters<typeof createFakeBackend>[0] = {}) {
  const backend = createFakeBackend(overrides);
  backend.setAccounts([
    fakeAccount(ava?.accountIdHex ?? "", ava?.npub ?? "", "Ava"),
    { ...fakeAccount(bo?.accountIdHex ?? "", bo?.npub ?? "", "Work profile"), signedOut: true, unlinked: true },
  ]);
  render(<ConnectedApp backend={backend} />);
  return backend;
}

async function deleteEverything() {
  const notice = await screen.findByTestId("unlinked-notice");
  expect(notice.textContent).toContain("Work profile");
  fireEvent.click(within(notice).getByTestId("confirm"));
}

const errorToast = () => {
  const toast = toasts.active();
  return toast?.style === "error" ? toast : undefined;
};

describe("Delete Everything on the unlinked notice", () => {
  it("deletes the profile", async () => {
    const backend = start();
    await deleteEverything();
    await vi.waitFor(() => expect(backend.calls("removeAccount")).toEqual([[bo.accountIdHex]]));
    await vi.waitFor(() => expect(screen.queryByTestId("unlinked-notice")).toBeNull());
    expect(errorToast()).toBeUndefined();
  });

  it("says why when the back end refuses, and the notice comes back", async () => {
    const backend = start();
    backend.fail("removeAccount", { code: "RuntimeBusy" });
    await deleteEverything();
    await vi.waitFor(() => expect(errorToast()?.title).toBe("Couldn’t delete this profile"));
    expect(errorToast()?.message).toBeTruthy();
    expect((await screen.findByTestId("unlinked-notice")).textContent).toContain("Work profile");
    // Tried again, it goes.
    await deleteEverything();
    await vi.waitFor(() => expect(backend.calls("removeAccount")).toHaveLength(2));
    await vi.waitFor(() => expect(screen.queryByTestId("unlinked-notice")).toBeNull());
  });

  it("says the data is still here when the profile was not removed, and the notice comes back", async () => {
    start({ removeAccount: async () => ok({ removed: false, outcome: null, next: { type: "stay" } }) });
    await deleteEverything();
    await vi.waitFor(() =>
      expect(errorToast()).toMatchObject({
        title: "Couldn’t delete this profile",
        message: "This profile’s data is still on this device. Keep peoples.chat open and try again.",
      }),
    );
    expect(await screen.findByTestId("unlinked-notice")).toBeTruthy();
  });

  it("shows what the wipe left undone", async () => {
    const outcome: WipeOutcome = {
      groupsLeft: 1,
      groupLeaveFailures: [{ groupIdHex: "ab".repeat(32), reason: "offline" }],
      keyPackagesDeleted: 1,
      keyPackageFailures: [],
      localCleanup: { completed: true, reason: null },
      groupsLeftToSiblings: 0,
      siblingsNotReached: false,
    };
    start({ removeAccount: async () => ok({ removed: true, outcome, next: { type: "stay" } }) });
    await deleteEverything();
    const report = await screen.findByTestId("wipe-report");
    expect(report.textContent).toContain("Some cleanup couldn’t finish");
    expect(screen.queryByTestId("unlinked-notice")).toBeNull();
    expect(errorToast()).toBeUndefined();
  });
});
