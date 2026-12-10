// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-ios/Core/AppState.swift (handleRuntimeEvent, announceRetainedUndeliveredChange):
// the app tells a change of a group that was not made, and acknowledges it, against the fake back end.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { GroupChangeNotDelivered, MemberRef } from "../backend/backend";
import { BackendProvider } from "../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../backend/fake";
import { seedChats } from "../backend/fake/chats";
import { toasts } from "../ui";
import { App } from "./App";

const [self, other] = fakePeople as [MemberRef, MemberRef];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const trip = groupId("Weekend trip");

const given = (commitIdHex: string, at: number): GroupChangeNotDelivered => ({
  groupIdHex: trip,
  commitIdHex,
  queuedIntentIdHex: null,
  intentKind: "remove_members",
  reason: "not_delivered",
  at,
});

async function show(prepare?: (fake: FakeBackend) => void) {
  const backend = createFakeBackend();
  prepare?.(backend);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          accounts={{
            load: async () => [
              { accountRef: self.accountIdHex, accountIdHex: self.accountIdHex, displayName: "Emil Dahl", signedOut: false },
            ],
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("shell");
  return backend;
}

beforeEach(() => toasts.dismiss());
afterEach(cleanup);

it("shows a change the group did not get, and acknowledges it once shown", async () => {
  const backend = await show((fake) => fake.setGroupLifecycle(self.accountIdHex, trip, { notDelivered: [given("c1", 1)] }));
  await waitFor(() => expect(backend.calls("groupChangesNotDelivered").length).toBeGreaterThan(0));
  toasts.dismiss();
  act(() =>
    backend.emit("groupNoticeRaised", {
      accountIdHex: self.accountIdHex,
      groupIdHex: trip,
      notice: { type: "changeNotDelivered", commitIdHex: "c2", intentKind: "leave", reason: "refused" },
    }),
  );
  const toast = await screen.findByTestId("toast");
  expect(toast.textContent).toContain("Couldn't leave group");
  expect(toast.textContent).toContain("The group's servers refused it. Check the chat, then try again.");
  expect(toast.className).toContain("ui-toast-warning");
  await waitFor(() => expect(backend.calls("acknowledgeChangeNotDelivered").map(([, , commit]) => commit)).toContain("c2"));
});

it("on start, shows the newest change given up before, and acknowledges only that one", async () => {
  const backend = await show((fake) =>
    fake.setGroupLifecycle(self.accountIdHex, trip, { notDelivered: [given("old", 1), given("new", 2)] }),
  );
  const toast = await screen.findByTestId("toast");
  expect(toast.textContent).toContain("Member not removed");
  expect(toast.textContent).toContain("It didn't reach any of the group's servers.");
  await waitFor(() => expect(backend.calls("acknowledgeChangeNotDelivered")).toHaveLength(1));
  expect(backend.calls("acknowledgeChangeNotDelivered")[0]?.slice(1)).toEqual([trip, "new"]);
});

it("tells nothing of an account that is not on this device", async () => {
  const backend = await show();
  await waitFor(() => expect(backend.calls("quarantinedGroups").length).toBeGreaterThan(0));
  act(() =>
    backend.emit("groupNoticeRaised", {
      accountIdHex: other.accountIdHex,
      groupIdHex: trip,
      notice: { type: "changeNotDelivered", commitIdHex: "c3", intentKind: "invite", reason: "refused" },
    }),
  );
  expect(screen.queryByTestId("toast")).toBeNull();
  expect(backend.calls("acknowledgeChangeNotDelivered")).toEqual([]);
});
