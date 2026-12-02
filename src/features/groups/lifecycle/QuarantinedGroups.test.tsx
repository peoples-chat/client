// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/QuarantinedGroupsViewModelTests.swift: the settings page, against the fake.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import type { Navigation } from "../../../app/navigation";
import { appScreens } from "../../../app/screens";
import type { MemberRef, QuarantinedGroup } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { toasts } from "../../../ui";

const [self] = fakePeople as [MemberRef];
let backend: FakeBackend;
let navigation: Navigation;

const one = "11".repeat(16);
const two = "22".repeat(16);
const three = "33".repeat(16);

async function show(
  groups: (QuarantinedGroup & { recovers?: boolean })[],
  prepare?: (fake: FakeBackend) => void,
  /** Once the app's group notices have read the list, as they do when the scope opens. */
  started?: (fake: FakeBackend) => void,
) {
  backend = createFakeBackend();
  backend.setQuarantinedGroups(self.accountIdHex, groups);
  prepare?.(backend);
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      ({ navigation } = useApp());
      return null;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={{ sections: { ...appScreens.sections, chats } }}
          accounts={{
            load: async () => [
              { accountRef: self.accountIdHex, accountIdHex: self.accountIdHex, displayName: "Emil Dahl", signedOut: false },
            ],
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("chats");
  if (started) {
    await waitFor(() => expect(backend.calls("quarantinedGroups").length).toBeGreaterThan(0));
    started(backend);
  }
  act(() => {
    navigation.showSection("settings");
    navigation.select("quarantined");
  });
  return screen.findByTestId("quarantined-groups");
}

beforeEach(() => toasts.dismiss());
afterEach(cleanup);

describe("quarantined groups", () => {
  it("says when there are none", async () => {
    await show([]);
    expect(await screen.findByText("No Quarantined Groups")).toBeTruthy();
    expect(screen.getByText("Every stored group for this profile hydrated successfully.")).toBeTruthy();
  });

  it("lists them in order of their ids, with the reason and its guidance", async () => {
    await show([
      { groupIdHex: two, reason: "memberValidationFailed" },
      { groupIdHex: one, reason: "openMlsLoadFailed" },
    ]);
    await screen.findByTestId(`quarantined-${one}`);
    const rows = screen.getAllByTestId(/^quarantined-[0-9a-f]+$/);
    expect(rows.map((row) => row.dataset.testid)).toEqual([`quarantined-${one}`, `quarantined-${two}`]);
    expect(rows[0]?.textContent).toContain("OpenMLS load failed");
    expect(rows[0]?.textContent).toContain("Retry may help if storage was temporarily unavailable.");
    expect(rows[1]?.textContent).toContain("Member validation failed");
  });

  it("offers no retry for a rewind that failed: the next start restores it", async () => {
    await show([{ groupIdHex: three, reason: "rewindRestoreFailed" }]);
    await screen.findByTestId(`quarantined-${three}`);
    expect(screen.queryByTestId(`quarantined-${three}-retry`)).toBeNull();
    expect(screen.getByTestId(`quarantined-${three}`).textContent).toContain("Restart the app to restore it");
  });

  it("removes a group that a retry opened, and says so", async () => {
    await show([{ groupIdHex: one, reason: "groupRecordLoadFailed", recovers: true }]);
    fireEvent.click(await screen.findByTestId(`quarantined-${one}-retry`));
    await waitFor(() => expect(screen.queryByTestId(`quarantined-${one}`)).toBeNull());
    expect(toasts.active()?.title).toBe("Group recovered");
    expect(await screen.findByText("No Quarantined Groups")).toBeTruthy();
  });

  it("keeps one that is still quarantined, and says so", async () => {
    await show([{ groupIdHex: one, reason: "pendingCommitRecoveryFailed" }]);
    fireEvent.click(await screen.findByTestId(`quarantined-${one}-retry`));
    expect((await screen.findByTestId(`quarantined-${one}-status`)).textContent).toBe(
      "Recovery did not succeed. The group remains quarantined.",
    );
    expect(toasts.active()?.title).toBe("Group is still quarantined");
  });

  it("says when a retry failed", async () => {
    await show([{ groupIdHex: one, reason: "openMlsGroupMissing" }], (fake) =>
      fake.fail("retryHydrateQuarantinedGroup", { code: "Runtime", details: "x" } as never),
    );
    fireEvent.click(await screen.findByTestId(`quarantined-${one}-retry`));
    expect((await screen.findByTestId(`quarantined-${one}-status`)).textContent).toContain("Recovery retry failed");
    expect(toasts.active()?.title).toBe("Recovery retry failed");
  });

  it("says when the list could not be read, and reads it again", async () => {
    await show([{ groupIdHex: one, reason: "openMlsLoadFailed" }], undefined, (fake) =>
      fake.fail("quarantinedGroups", { code: "Runtime", details: "x" } as never, 2),
    );
    expect(await screen.findByTestId("quarantined-load-failed")).toBeTruthy();
    fireEvent.click(screen.getByTestId("quarantined-reload"));
    expect(await screen.findByTestId(`quarantined-${one}`)).toBeTruthy();
    expect(screen.queryByTestId("quarantined-load-failed")).toBeNull();
  });
});
