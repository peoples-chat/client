// SPDX-License-Identifier: AGPL-3.0-only
// A group's reports: pages, what is left out, and who sees them. The rest is in tests/browser/safety.spec.ts.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { GroupReports } from "./GroupReports";

afterEach(cleanup);

const [self, ana, ben] = fakePeople.map(({ accountIdHex }) => accountIdHex) as [string, string, string];
const group = seedChats(self).find(({ row }) => row.title === "Neighbours")?.row.groupIdHex ?? "";

async function show(reports: number, { isAdmin = true, dismissed = 0 } = {}) {
  const backend = createFakeBackend();
  const answer = await backend.commands.activateAccountScope(self);
  if (answer.status !== "ok") throw new Error("no scope");
  for (let index = 0; index < reports; index++) {
    const messageIdHex = backend.receiveMessage(group, `Message ${index}`);
    backend.receiveReport(group, {
      reportIdHex: index.toString(16).padStart(64, "0"),
      messageIdHex,
      messageAuthor: ana,
      reporter: ben,
      reason: "spam",
      explanation: "",
      reportedAt: 1_700_000_000 + index,
      dismissed: index < dismissed,
    });
  }
  render(
    <BackendProvider backend={backend}>
      <GroupReports scopeId={answer.data.scopeId} groupIdHex={group} isAdmin={isAdmin} nameOf={() => "Ben"} />
    </BackendProvider>,
  );
  return backend;
}

it("asks for pages of 100, and Load more asks for the next", async () => {
  const backend = await show(101);
  await waitFor(() => expect(screen.getAllByTestId("report")).toHaveLength(100));
  expect(backend.calls("contentReports")[0]?.slice(2)).toEqual([null, null, 100]);
  fireEvent.click(screen.getByTestId("reports-more"));
  await waitFor(() => expect(screen.getAllByTestId("report")).toHaveLength(101));
  expect(backend.calls("contentReports")[1]?.slice(3)).toEqual(["100", 100]);
  expect(screen.queryByTestId("reports-more")).toBeNull();
});

it("leaves out what an admin dismissed", async () => {
  await show(3, { dismissed: 2 });
  await waitFor(() => expect(screen.getAllByTestId("report")).toHaveLength(1));
});

it("is for admins only", async () => {
  const backend = await show(2, { isAdmin: false });
  expect(screen.getByTestId("reports-admins-only").textContent).toBe("Only active group admins can review reports.");
  expect(backend.calls("contentReports")).toEqual([]);
});

it("a report whose message is not stored here can be dismissed, not deleted", async () => {
  const backend = createFakeBackend({ reportedMessage: async () => ({ status: "ok", data: null }) });
  const answer = await backend.commands.activateAccountScope(self);
  if (answer.status !== "ok") throw new Error("no scope");
  backend.receiveReport(group, {
    reportIdHex: "1".repeat(64),
    messageIdHex: "2".repeat(64),
    messageAuthor: ana,
    reporter: ben,
    reason: "illegal",
    explanation: "",
    reportedAt: 1_700_000_000,
    dismissed: false,
  });
  render(
    <BackendProvider backend={backend}>
      <GroupReports scopeId={answer.data.scopeId} groupIdHex={group} isAdmin nameOf={() => null} />
    </BackendProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("reported-message").textContent).toBe("Message unavailable"));
  expect(screen.getByTestId("report").textContent).toContain("Illegal content");
  expect((screen.getByTestId("report-delete") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByTestId("report-dismiss") as HTMLButtonElement).disabled).toBe(false);
  // Nobody known is a short key.
  expect(screen.getByTestId("report").textContent).toMatch(/Reported by npub1\w+…\w+/);
});
