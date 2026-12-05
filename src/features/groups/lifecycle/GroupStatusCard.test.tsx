// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/GroupRecoveryModelTests.swift and GroupCommitRefusalPresentationTests.swift: the
// card above an open conversation, against the fake back end.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import type { Navigation } from "../../../app/navigation";
import { appScreens } from "../../../app/screens";
import type { GroupCommitRefusedRelay, GroupRejoinInvitation, MemberRef } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import type { FakeGroupLifecycle } from "../../../backend/fake/groups";
import { toasts } from "../../../ui";

const [self, bo] = fakePeople as [MemberRef, MemberRef];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const trip = groupId("Weekend trip");

let backend: FakeBackend;
let navigation: Navigation;

async function open(group: string, lifecycle: Partial<FakeGroupLifecycle> = {}, prepare?: (fake: FakeBackend) => void) {
  backend = createFakeBackend();
  backend.setGroupLifecycle(self.accountIdHex, group, lifecycle);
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
  act(() => navigation.select(group));
  await screen.findByTestId("group-status");
}

const offer: GroupRejoinInvitation = {
  welcomeIdHex: "ab".repeat(32),
  welcomerAccountIdHex: bo.accountIdHex,
  epoch: "7",
  localStateToken: "cd".repeat(32),
};
const recovery = (change: Partial<FakeGroupLifecycle["recovery"]>): Partial<FakeGroupLifecycle> => ({
  recovery: {
    automaticRecoveryFailed: false,
    pendingReinvites: 0,
    failedReinvites: 0,
    rejoinInvitations: [],
    historyMayBeIncomplete: false,
    historyNoticeIds: [],
    ...change,
  },
});
const delivery = (refusedRelays: GroupCommitRefusedRelay[]): Partial<FakeGroupLifecycle> => ({
  delivery: { groupIdHex: neighbours, owedRelayUrls: [], relayCount: 2, since: 0, refusedRelays },
});

beforeEach(() => toasts.dismiss());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("a group in step", () => {
  it("shows nothing", async () => {
    await open(neighbours);
    await waitFor(() => expect(backend.calls("groupRecoveryStatus").length).toBeGreaterThan(0));
    expect(screen.getByTestId("group-status").textContent).toBe("");
  });
});

describe("syncing that stopped", () => {
  it("says so, and Retry asks MDK once more", async () => {
    await open(neighbours, { convergenceParked: true });
    const banner = await screen.findByTestId("sync-parked");
    expect(banner.textContent).toContain("This chat stopped syncing");
    expect(banner.textContent).toContain("Messages you send will wait until it catches up.");
    fireEvent.click(screen.getByTestId("sync-parked-action"));
    await waitFor(() => expect(screen.queryByTestId("sync-parked")).toBeNull());
    expect(backend.calls("retryGroupConvergence")).toHaveLength(1);
  });

  it("shows why a retry failed in its place", async () => {
    await open(neighbours, { convergenceParked: true }, (fake) =>
      fake.fail("retryGroupConvergence", { code: "Runtime", details: "boom" } as never),
    );
    fireEvent.click(await screen.findByTestId("sync-parked-action"));
    await waitFor(() =>
      expect(screen.getByTestId("sync-parked").textContent).not.toContain("Messages you send will wait"),
    );
  });
});

describe("a change that relays refused", () => {
  it("names the one relay, and a dismissal acknowledges it", async () => {
    await open(neighbours, delivery([{ relayUrl: "wss://relay.one.example", cause: "rejected", sizeClass: null }]));
    const banner = await screen.findByTestId("commit-refused");
    expect(banner.textContent).toContain(
      "relay.one.example refused a group change you made. Members who use only that relay may not get it.",
    );
    fireEvent.click(screen.getByTestId("commit-refused-action"));
    await waitFor(() => expect(screen.queryByTestId("commit-refused")).toBeNull());
    expect(backend.calls("acknowledgeGroupCommitUndelivered")).toHaveLength(1);
  });

  it("counts several, and says when it was too large", async () => {
    await open(
      neighbours,
      delivery([
        { relayUrl: "wss://a.example", cause: "tooLarge", sizeClass: null },
        { relayUrl: "wss://b.example", cause: "tooLarge", sizeClass: null },
      ]),
    );
    expect((await screen.findByTestId("commit-refused")).textContent).toContain(
      "2 relays refused a group change you made because it was too large.",
    );
  });
});

describe("recovery", () => {
  it("says what failed and what is retried", async () => {
    await open(neighbours, recovery({ automaticRecoveryFailed: true, pendingReinvites: 1, failedReinvites: 2 }));
    const card = await screen.findByTestId("group-recovery");
    expect(card.textContent).toContain("Unable to restore group synchronization.");
    expect(card.textContent).toContain("Some invitations are being retried automatically.");
    expect(card.textContent).toContain("Some invitations could not be restored. Invite those people again from Group Details.");
  });

  it("shows who offers a rejoin, and rejoins with the offer as shown", async () => {
    await open(neighbours, recovery({ rejoinInvitations: [offer] }));
    fireEvent.click(await screen.findByTestId(`review-rejoin-${offer.welcomeIdHex}`));
    const sheet = await screen.findByTestId("rejoin-sheet");
    expect(sheet.textContent).toContain("Rejoin Group?");
    expect(sheet.textContent).toContain("Invited by");
    await waitFor(() => expect(screen.getByTestId("rejoin-inviter-key").textContent).toBe(bo.npub));
    expect(sheet.textContent).toContain("A newer group version alone does not make it trustworthy.");
    fireEvent.click(within(sheet).getByTestId("rejoin-confirm"));
    await waitFor(() => expect(screen.queryByTestId("rejoin-sheet")).toBeNull());
    expect(backend.calls("confirmGroupRejoin")).toEqual([[expect.any(String), offer.welcomeIdHex, offer.localStateToken]]);
    await waitFor(() => expect(screen.queryByTestId("group-recovery")).toBeNull());
  });

  it("opens the chat's window again after a rejoin, but not after a decline or a refused rejoin", async () => {
    const windows = () => backend.calls("openConversationWindow").filter(([, group]) => group === neighbours).length;
    const decide = async (choice: string) => {
      await waitFor(() => expect(windows()).toBeGreaterThan(0));
      const before = windows();
      fireEvent.click(await screen.findByTestId(`review-rejoin-${offer.welcomeIdHex}`));
      fireEvent.click(await screen.findByTestId(choice));
      await waitFor(() => expect(screen.queryByTestId("rejoin-sheet")).toBeNull());
      return before;
    };

    await open(neighbours, recovery({ rejoinInvitations: [offer] }));
    let before = await decide("rejoin-confirm");
    await waitFor(() => expect(windows()).toBe(before + 1));
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "latest" });
    cleanup();

    await open(neighbours, recovery({ rejoinInvitations: [offer] }));
    before = await decide("rejoin-decline");
    await waitFor(() => expect(backend.calls("declineGroupRejoin")).toHaveLength(1));
    expect(windows()).toBe(before);
    cleanup();

    await open(neighbours, recovery({ rejoinInvitations: [offer] }), (fake) =>
      fake.fail("confirmGroupRejoin", { code: "Runtime", details: "stale" } as never),
    );
    before = await decide("rejoin-confirm");
    await screen.findByTestId("group-recovery-error");
    expect(windows()).toBe(before);
  });

  it("declines an offer", async () => {
    await open(neighbours, recovery({ rejoinInvitations: [offer] }));
    fireEvent.click(await screen.findByTestId(`review-rejoin-${offer.welcomeIdHex}`));
    fireEvent.click(await screen.findByTestId("rejoin-decline"));
    await waitFor(() => expect(screen.queryByTestId("group-recovery")).toBeNull());
    expect(backend.calls("declineGroupRejoin")).toEqual([[expect.any(String), offer.welcomeIdHex]]);
    expect(backend.calls("confirmGroupRejoin")).toHaveLength(0);
  });

  it("reads again after a decision MDK refused, and says so", async () => {
    await open(neighbours, recovery({ rejoinInvitations: [offer] }), (fake) =>
      fake.fail("confirmGroupRejoin", { code: "Runtime", details: "stale" } as never),
    );
    fireEvent.click(await screen.findByTestId(`review-rejoin-${offer.welcomeIdHex}`));
    const before = backend.calls("groupRecoveryStatus").length;
    fireEvent.click(await screen.findByTestId("rejoin-confirm"));
    expect((await screen.findByTestId("group-recovery-error")).textContent).toContain(
      "Couldn’t apply this invitation. Review the latest offer and try again.",
    );
    expect(backend.calls("groupRecoveryStatus").length).toBeGreaterThan(before);
  });

  it("says when the status could not be read, and Retry reads it", async () => {
    await open(neighbours, {}, (fake) => fake.fail("groupRecoveryStatus", { code: "Runtime", details: "x" } as never, 2));
    const error = await screen.findByTestId("group-recovery-error");
    expect(error.textContent).toContain("Couldn’t check group recovery. Try again.");
    fireEvent.click(screen.getByTestId("group-recovery-retry"));
    await waitFor(() => expect(screen.queryByTestId("group-recovery-error")).toBeNull());
  });

  it("follows the group's state", async () => {
    await open(neighbours);
    await waitFor(() => expect(backend.calls("groupRecoveryStatus").length).toBeGreaterThan(0));
    act(() => backend.setGroupLifecycle(self.accountIdHex, neighbours, { convergenceParked: true }));
    expect(await screen.findByTestId("sync-parked")).toBeTruthy();
  });
});

describe("the group's own state", () => {
  it("says that a group is ending, and that it ended", async () => {
    await open(neighbours, { disbanding: true });
    expect((await screen.findByTestId("group-ending-notice")).textContent).toBe(
      "This group is ending. New messages are disabled.",
    );
    act(() => backend.setGroupLifecycle(self.accountIdHex, neighbours, { disbanded: true }));
    await waitFor(() =>
      expect(screen.getByTestId("group-ending-notice").textContent).toBe("This group has ended. New messages are disabled."),
    );
    // In the composer's place, not above the messages with the composer under them.
    expect(screen.getByTestId("composer").contains(screen.getByTestId("group-ending-notice"))).toBe(true);
    expect(screen.getByTestId("group-status").contains(screen.getByTestId("group-ending-notice"))).toBe(false);
    expect(screen.queryByTestId("composer-text")).toBeNull();
  });

  it("shows a leave that cannot finish in the composer's place, with its cancel", async () => {
    await open(trip, { leaveRequestedAtMs: Date.now(), leaveBlocked: true });
    expect((await screen.findByTestId("chat-blocked-leave")).textContent).toContain("Can't leave: you're the only admin");
    expect(screen.getByTestId("composer").contains(screen.getByTestId("chat-blocked-leave"))).toBe(true);
    expect(screen.queryByTestId("composer-text")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-blocked-leave-cancel"));
    await waitFor(() => expect(screen.queryByTestId("chat-blocked-leave")).toBeNull());
    expect(backend.calls("cancelLeave")).toHaveLength(1);
    // The composer is back.
    expect(await screen.findByTestId("composer-text")).toBeTruthy();
  });

  it("says that the group's history may be incomplete, and Dismiss dismisses each of its notices", async () => {
    const [first, second] = ["a".repeat(48), "b".repeat(48)];
    await open(neighbours, recovery({ historyMayBeIncomplete: true, historyNoticeIds: [first, second] }));
    const notice = await screen.findByTestId("group-history-notice");
    act(() =>
      backend.setRecoveryStatus({
        notices: [{ noticeId: second, cause: "beforeRejoin", groupIdHex: neighbours, parkedAtMs: null }],
      }),
    );
    await waitFor(() =>
      expect(notice.textContent).toContain("You rejoined this chat. Messages from before you rejoined may be missing."),
    );
    expect(screen.getByTestId("group-status").contains(notice)).toBe(true);
    fireEvent.click(within(notice).getByTestId("history-dismiss"));
    await waitFor(() => expect(backend.calls("dismissHistoryNotice").map(([, id]) => id)).toEqual([first, second]));
  });

  it("says of a notice the account's list does not have that messages may be missing", async () => {
    await open(neighbours, recovery({ historyMayBeIncomplete: true, historyNoticeIds: ["c".repeat(48)] }));
    expect((await screen.findByTestId("group-history-notice")).textContent).toContain(
      "Some messages in this chat may be missing.",
    );
  });

  it("has no history notice while the group has none", async () => {
    await open(neighbours, recovery({ historyMayBeIncomplete: true, historyNoticeIds: [] }));
    await waitFor(() => expect(backend.calls("groupRecoveryStatus").length).toBeGreaterThan(0));
    expect(screen.queryByTestId("group-history-notice")).toBeNull();
  });
});
