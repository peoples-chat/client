// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/ConversationInviteActionTests.swift
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import type { Navigation } from "../../../app/navigation";
import { appScreens } from "../../../app/screens";
import type { Session } from "../../../app/session";
import type { Commands, GroupConversationSnapshot, MemberRef, OpenCommandResult } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, ok } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";

const [self, bo, , , eli] = fakePeople as [MemberRef, MemberRef, MemberRef, MemberRef, MemberRef];
const choir = seedChats(self.accountIdHex).find(({ row }) => row.title === "Choir")?.row.groupIdHex ?? "";

let backend: FakeBackend;
let navigation: Navigation;
let session: Session;

type Snapshot = (real: OpenCommandResult<GroupConversationSnapshot>) => OpenCommandResult<GroupConversationSnapshot>;

/** `snapshot` changes what the group's snapshot answers. */
async function show({
  before = () => {},
  snapshot,
  commands = {},
}: { before?: () => void; snapshot?: Snapshot; commands?: Partial<Commands> } = {}) {
  const overrides: Partial<Commands> = { ...commands };
  if (snapshot) {
    overrides.groupConversationSnapshot = async (scopeId, groupIdHex) =>
      snapshot((await plain(scopeId, groupIdHex)) as OpenCommandResult<GroupConversationSnapshot>);
  }
  backend = createFakeBackend(overrides);
  // The fake's own answer, of the same groups.
  const plain: Commands["groupConversationSnapshot"] = async (scopeId, groupIdHex) => {
    const roster = await backend.commands.groupRoster(scopeId, groupIdHex);
    if (roster.status !== "ok") return roster;
    return { status: "ok", data: snapshotFrom(groupIdHex, roster.data.members) };
  };
  before();
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      ({ navigation, session } = useApp());
      return null;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={{ sections: { ...appScreens.sections, chats } }}
          accounts={{
            load: async () =>
              [self, eli].map(({ accountIdHex }) => ({
                accountRef: accountIdHex,
                accountIdHex,
                displayName: "Emil Dahl",
                signedOut: false,
              })),
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("chats");
  act(() => navigation.select(choir));
  await screen.findByTestId("invitation");
}

/** Only what an invitation reads of it. */
function snapshotFrom(groupIdHex: string, members: GroupConversationSnapshot["details"]["members"]) {
  return {
    details: { group: { groupIdHex, pendingConfirmation: true, welcomerAccountIdHex: bo.accountIdHex }, members },
    managementState: { requiresSelfDemoteBeforeLeave: false, isSelfAdmin: false, isLastAdmin: false },
  } as unknown as GroupConversationSnapshot;
}

const said = () => screen.getByTestId("invitation-text").textContent;
const press = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const answered = () => waitFor(() => expect(screen.queryByTestId("invitation")).toBeNull());
const button = (id: string) => screen.getByTestId(id) as HTMLButtonElement;
const makeAdmin = (...others: MemberRef[]) =>
  backend.setGroupAdmins(self.accountIdHex, choir, [self, ...others].map(({ accountIdHex }) => accountIdHex));

beforeEach(() => toasts.dismiss());
afterEach(cleanup);

describe("an invitation", () => {
  it("says who invited, in place of messages and of a composer", async () => {
    await show();
    await waitFor(() => expect(said()).toBe("Bo Marsh has invited you to a secure chat"));
    expect((await screen.findByTestId("invitation-prompt")).textContent).toBe("Bo Marsh has invited you to a secure chat");
    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.getByTestId("chat-title").textContent).toBe("Choir");
  });

  it("is from someone, when nobody is recorded or it cannot be read", async () => {
    await show({
      snapshot: (real) => {
        if (real.status === "ok") real.data.details.group.welcomerAccountIdHex = null;
        return real;
      },
    });
    await waitFor(() => expect(said()).toBe("Someone has invited you to a secure chat"));
    cleanup();
    await show({ snapshot: () => ({ status: "error", error: { code: "runtimeUnavailable" } }) });
    await waitFor(() => expect(said()).toBe("Someone has invited you to a secure chat"));
  });

  it("is from a profile that is known, or from a short key", async () => {
    const from = (welcomer: MemberRef): Snapshot => (real) => {
      if (real.status === "ok") {
        real.data.details.group.welcomerAccountIdHex = welcomer.accountIdHex.toUpperCase();
        real.data.details.members = [];
      }
      return real;
    };
    await show({ snapshot: from(bo) });
    await waitFor(() => expect(said()).toBe("Bo Marsh has invited you to a secure chat"));
    cleanup();
    const { accountIdHex, npub } = eli;
    const nameless = {
      ...{ accountIdHex, npub, displayName: null, pseudonym: "Quiet Heron" },
      ...{ profile: null, pictureUrl: null, website: null },
    };
    await show({ snapshot: from(eli), commands: { personProfile: async () => ok(nameless) } });
    const key = `${npub.slice(0, 8)}…${npub.slice(-6)}`;
    await waitFor(() => expect(said()).toBe(`${key} has invited you to a secure chat`));
  });

  it("shows the messages there are, but not lines about the group alone", async () => {
    await show();
    await screen.findByTestId("invitation-prompt");
    act(() => {
      backend.receiveEvent(choir, { timeline: { kind: 1210 } });
    });
    await screen.findByTestId("invitation-prompt");
    act(() => {
      backend.receiveMessage(choir, "Will you sing with us?");
    });
    await screen.findByText("Will you sing with us?");
    expect(screen.queryByTestId("invitation-prompt")).toBeNull();
    expect(button("accept-invitation").disabled).toBe(false);
  });

  it("says how the messages could not be loaded, and can still be answered", async () => {
    await show({ before: () => backend.fail("openConversationWindow", { code: "StorageBusy", details: "" } as never, Number.POSITIVE_INFINITY) });
    await screen.findByText("Couldn't load conversation");
    expect(screen.queryByTestId("invitation-prompt")).toBeNull();
    await press("accept-invitation");
    await answered();
  });

  it("is none in a chat that was left or that is the account's own", async () => {
    await show();
    act(() => navigation.select("0".repeat(31) + "8"));
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Running group"));
    expect(screen.queryByTestId("invitation")).toBeNull();
  });
});

describe("accepting", () => {
  it("leaves the chat open, with the focus on its title", async () => {
    await show();
    button("accept-invitation").focus();
    await press("accept-invitation");
    await answered();
    expect(backend.calls("acceptGroupInvite")).toEqual([[expect.any(String), choir]]);
    expect(navigation.state().items.chats).toBe(choir);
    // The heading around the title, which is the button to the details (#982).
    expect(document.activeElement).toBe(screen.getByTestId("chat-title").closest("h2"));
    expect(toasts.active()).toBeNull();
  });

  it("is done once, and not while declining", async () => {
    let gate = { release: () => {} };
    await show({
      before: () => {
        gate = backend.hold("acceptGroupInvite");
      },
    });
    await press("accept-invitation");
    await press("accept-invitation");
    expect(button("accept-invitation").getAttribute("aria-busy")).toBe("true");
    expect(button("decline-invitation").disabled).toBe(true);
    await press("decline-invitation");
    gate.release();
    await answered();
    expect(backend.calls("acceptGroupInvite")).toHaveLength(1);
    expect(backend.calls("declineGroupInvite")).toEqual([]);
  });

  it("is tried again once when the account is busy", async () => {
    await show({ before: () => backend.fail("acceptGroupInvite", { code: "AccountWorkerBusy" } as never) });
    await press("accept-invitation");
    await answered();
    expect(backend.calls("acceptGroupInvite")).toHaveLength(2);
    expect(toasts.active()).toBeNull();
  });

  it("says when the account stays busy", async () => {
    await show({ before: () => backend.fail("acceptGroupInvite", { code: "AccountWorkerBusy" } as never, 2) });
    await press("accept-invitation");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't accept invitation"));
    expect(backend.calls("acceptGroupInvite")).toHaveLength(2);
    await waitFor(() => expect(button("accept-invitation").getAttribute("aria-busy")).toBeNull());
  });

  it.each([
    ["AccountWorkerResponseTimedOut", "Couldn't confirm invitation", "error"],
    ["GroupInviteNotPending", "This invitation is no longer available.", "warning"],
    ["AccountSessionBusy", "Couldn't accept invitation", "error"],
  ])("is not tried again after %s", async (code, title, style) => {
    await show({ before: () => backend.fail("acceptGroupInvite", { code } as never) });
    await press("accept-invitation");
    await waitFor(() => expect(toasts.active()).toMatchObject({ title, style }));
    expect(backend.calls("acceptGroupInvite")).toHaveLength(1);
    expect(screen.getByTestId("accept-invitation")).toBeTruthy();
  });

  it.each(["AccountWorkerBusy", "AccountWorkerResponseTimedOut", "GroupInviteNotPending"])(
    "counts as done when the group says so after %s",
    async (code) => {
      let pending = true;
      await show({
        before: () => backend.fail("acceptGroupInvite", { code } as never),
        snapshot: (real) => {
          if (real.status === "ok") real.data.details.group.pendingConfirmation = pending;
          return real;
        },
      });
      await waitFor(() => expect(said()).toContain("Bo Marsh"));
      pending = false;
      await press("accept-invitation");
      await waitFor(() => expect(screen.queryByTestId("accept-invitation")).toBeNull());
      expect(backend.calls("acceptGroupInvite")).toHaveLength(1);
      expect(toasts.active()).toBeNull();
    },
  );
});

describe("declining", () => {
  it("leaves the group, without a question, and closes the chat", async () => {
    await show();
    await press("decline-invitation");
    await answered();
    expect(backend.calls("declineGroupInvite")).toEqual([[expect.any(String), choir]]);
    expect(backend.calls("selfDemoteAdmin")).toEqual([]);
    expect(navigation.state().items.chats).toBeNull();
    expect(toasts.active()).toBeNull();
  });

  it("closes the chat also from another section, and no other chat", async () => {
    let gate = { release: () => {} };
    await show({
      before: () => {
        gate = backend.hold("declineGroupInvite");
      },
    });
    await press("decline-invitation");
    await waitFor(() => expect(backend.calls("declineGroupInvite")).toHaveLength(1));
    const ana = "0".repeat(31) + "2";
    act(() => navigation.select(ana));
    await act(async () => gate.release());
    expect(navigation.state().items.chats).toBe(ana);
    cleanup();

    await show({
      before: () => {
        gate = backend.hold("declineGroupInvite");
      },
    });
    await press("decline-invitation");
    await waitFor(() => expect(backend.calls("declineGroupInvite")).toHaveLength(1));
    act(() => navigation.showSection("settings"));
    await act(async () => gate.release());
    expect(navigation.state()).toMatchObject({ section: "settings", items: { chats: null } });
  });

  it("asks an admin first, steps down, and declines", async () => {
    await show({ before: () => makeAdmin(bo) });
    await press("decline-invitation");
    const question = await screen.findByTestId("step-down");
    expect(question.textContent).toContain("Decline invitation?");
    expect(question.textContent).toContain("Group members will see that you stepped down.");
    expect(backend.calls("selfDemoteAdmin")).toEqual([]);
    await press("cancel");
    expect(screen.queryByTestId("step-down")).toBeNull();
    expect(button("accept-invitation").disabled).toBe(false);
    await press("decline-invitation");
    await press("confirm");
    await answered();
    expect(backend.calls("selfDemoteAdmin")).toHaveLength(1);
    expect(backend.calls("declineGroupInvite")).toHaveLength(1);
  });

  it("is not done by the only admin", async () => {
    await show({ before: () => makeAdmin() });
    await press("decline-invitation");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't decline invitation"));
    expect(toasts.active()?.message).toMatch(/^You're this group's only admin/);
    expect(backend.calls("declineGroupInvite")).toEqual([]);
  });

  describe("when the group cannot be read, goes by the open conversation, and", () => {
    const unreadable = { code: "StorageBusy", details: "" } as never;
    async function showAsAdmin(...others: MemberRef[]) {
      await show({
        before: () => {
          makeAdmin(...others);
          backend.fail("groupConversationSnapshot", unreadable, Number.POSITIVE_INFINITY);
        },
      });
      await screen.findByTestId("invitation-prompt");
      // The header's live state was due before this.
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    }

    it("asks an admin first", async () => {
      await showAsAdmin(bo);
      await press("decline-invitation");
      await screen.findByTestId("step-down");
      expect(backend.calls("selfDemoteAdmin")).toEqual([]);
      expect(backend.calls("declineGroupInvite")).toEqual([]);
    });

    it("refuses the only admin", async () => {
      await showAsAdmin();
      await press("decline-invitation");
      await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't decline invitation"));
      expect(toasts.active()?.message).toMatch(/^You're this group's only admin/);
      expect(screen.queryByTestId("step-down")).toBeNull();
      expect(backend.calls("declineGroupInvite")).toEqual([]);
    });
  });

  // After ConversationViewModel.swift (declineInvite) and InviteDeclineCalls.swift: stepping down is a change of the group.
  describe("when the group may be behind (#954), stepping down", () => {
    const catchingUp = () => {
      makeAdmin(bo);
      backend.setGroupLifecycle(self.accountIdHex, choir, { catchingUp: true });
    };

    async function stepDown() {
      await show({ before: catchingUp });
      await press("decline-invitation");
      await press("confirm");
      const prompt = await screen.findByTestId("advisory-prompt");
      expect(prompt.textContent).toContain("This chat may be out of date");
      // A change of the group, not an invitation of somebody: the usual wording.
      expect(prompt.textContent).toContain("Changing the group now could split it for everyone");
      expect(backend.calls("declineGroupInvite")).toEqual([]);
      return prompt;
    }

    it("is asked about, acknowledged and done after Continue anyway", async () => {
      const prompt = await stepDown();
      fireEvent.click(within(prompt).getByText("Continue anyway"));
      await answered();
      expect(backend.calls("acknowledgeGroupCatchingUp")).toHaveLength(1);
      expect(backend.calls("selfDemoteAdmin")).toHaveLength(2);
      expect(backend.calls("declineGroupInvite")).toHaveLength(1);
    });

    it("leaves the invitation to be answered after Wait, with a warning and no error", async () => {
      const prompt = await stepDown();
      fireEvent.click(within(prompt).getByText("Wait"));
      await waitFor(() =>
        expect(toasts.active()).toMatchObject({
          style: "warning",
          title: "Group not changed. Try again once this chat has synced.",
        }),
      );
      expect(backend.calls("acknowledgeGroupCatchingUp")).toEqual([]);
      expect(backend.calls("declineGroupInvite")).toEqual([]);
      await waitFor(() => expect(button("decline-invitation").disabled).toBe(false));
      expect(button("accept-invitation").disabled).toBe(false);
      expect(navigation.state().items.chats).toBe(choir);
    });

    it("is not asked about once the invitation is left", async () => {
      await stepDown();
      act(() => navigation.showSection("settings"));
      await waitFor(() => expect(screen.queryByTestId("advisory-prompt")).toBeNull());
      expect(toasts.active()).toBeNull();
      expect(backend.calls("acknowledgeGroupCatchingUp")).toEqual([]);
      expect(backend.calls("declineGroupInvite")).toEqual([]);
    });
  });

  it("leaves the invitation when stepping down failed", async () => {
    await show({
      before: () => {
        makeAdmin(bo);
        backend.fail("selfDemoteAdmin", { code: "AdminCannotSelfRemove", groupIdHex: choir });
      },
    });
    await press("decline-invitation");
    await press("confirm");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't decline invitation"));
    expect(backend.calls("declineGroupInvite")).toEqual([]);
    expect(navigation.state().items.chats).toBe(choir);
  });

  it("needs no second step down after one that outlived a failed decline", async () => {
    await show({
      before: () => {
        makeAdmin(bo);
        backend.fail("declineGroupInvite", { code: "AccountSessionBusy" } as never);
      },
    });
    await press("decline-invitation");
    await press("confirm");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't decline invitation"));
    // Not even when the group cannot be read again.
    backend.fail("groupConversationSnapshot", { code: "StorageBusy", details: "" } as never);
    await waitFor(() => expect(button("decline-invitation").getAttribute("aria-busy")).toBeNull());
    await press("decline-invitation");
    await answered();
    expect(backend.calls("selfDemoteAdmin")).toHaveLength(1);
  });

  it("says nothing once the account was switched", async () => {
    let gate = { release: () => {} };
    await show({
      before: () => {
        gate = backend.hold("declineGroupInvite");
      },
    });
    await press("decline-invitation");
    await waitFor(() => expect(backend.calls("declineGroupInvite")).toHaveLength(1));
    act(() => session.setActiveAccount(eli.accountIdHex));
    await answered();
    await act(async () => gate.release());
    expect(toasts.active()).toBeNull();
  });
});
