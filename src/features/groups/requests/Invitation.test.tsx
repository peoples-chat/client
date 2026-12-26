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
  chat = choir,
  beforeOpen = () => {},
  seeds,
}: {
  /** The chats the fake starts with, when not its usual ones. */
  seeds?: typeof seedChats;
  before?: () => void;
  snapshot?: Snapshot;
  commands?: Partial<Commands>;
  chat?: string;
  /** Once the account is active, before the chat is opened. */
  beforeOpen?: () => void;
} = {}) {
  const overrides: Partial<Commands> = { ...commands };
  if (snapshot) {
    overrides.groupConversationSnapshot = async (scopeId, groupIdHex) =>
      snapshot((await plain(scopeId, groupIdHex)) as OpenCommandResult<GroupConversationSnapshot>);
  }
  backend = createFakeBackend(overrides, seeds && { seedChats: seeds });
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
  act(beforeOpen);
  // Opened from its row, as it is listed.
  await waitFor(() => expect(screen.getByTestId(`chat-${chat}`).textContent).toContain("Request"));
  act(() => navigation.select(chat));
  await screen.findByTestId("invitation");
}

/** "Ana", a chat of two with Bo, as a request from Bo. MDK makes both of them admins. */
const ana = "0".repeat(31) + "2";
const showRequest = (options: Parameters<typeof show>[0] = {}) =>
  show({
    ...options,
    chat: ana,
    before: () => {
      backend.setInvited(self.accountIdHex, ana, bo.accountIdHex);
      options.before?.();
    },
  });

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
const buttons = () => within(screen.getByTestId("invitation")).getAllByRole("button").map((one) => one.textContent);
const makeAdmin = (...others: MemberRef[]) =>
  backend.setGroupAdmins(self.accountIdHex, choir, [self, ...others].map(({ accountIdHex }) => accountIdHex));

beforeEach(() => {
  toasts.dismiss();
  // The account that was active last is remembered: each test starts in the first one.
  localStorage.clear();
});
afterEach(cleanup);

describe("an invitation", () => {
  it("says who invited to which group of how many, in place of messages and of a composer (5.3.17)", async () => {
    await show();
    await waitFor(() => expect(said()).toBe("Bo Marsh invited you to Choir · 4 people"));
    expect((await screen.findByTestId("invitation-prompt")).textContent).toBe("Bo Marsh invited you to Choir");
    expect(screen.queryByTestId("composer")).toBeNull();
    expect(screen.getByTestId("chat-title").textContent).toBe("Choir");
    // Block, Decline, Accept; and no "Not in your contacts" for a group.
    expect(buttons()).toEqual(["Block", "Decline", "Accept"]);
    expect(screen.getByTestId("chat-secondary").textContent).toBe("4 people");
  });

  it("is from someone, when nobody is recorded or it cannot be read", async () => {
    await show({
      snapshot: (real) => {
        if (real.status === "ok") real.data.details.group.welcomerAccountIdHex = null;
        return real;
      },
    });
    await waitFor(() => expect(said()).toBe("Someone invited you to Choir · 4 people"));
    // Nobody to block.
    expect(buttons()).toEqual(["Decline", "Accept"]);
    cleanup();
    await show({ snapshot: () => ({ status: "error", error: { code: "runtimeUnavailable" } }) });
    await waitFor(() => expect(said()).toBe("Someone invited you to Choir · 4 people"));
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
    await waitFor(() => expect(said()).toBe("Bo Marsh invited you to Choir · 4 people"));
    cleanup();
    const { accountIdHex, npub } = eli;
    const nameless = {
      ...{ accountIdHex, npub, displayName: null, pseudonym: "Quiet Heron" },
      ...{ profile: null, pictureUrl: null, website: null },
    };
    await show({ snapshot: from(eli), commands: { personProfile: async () => ok(nameless) } });
    const key = `${npub.slice(0, 8)}…${npub.slice(-6)}`;
    await waitFor(() => expect(said()).toBe(`${key} invited you to Choir · 4 people`));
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
    await screen.findByText("Couldn't load chat");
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
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't accept request"));
    expect(backend.calls("acceptGroupInvite")).toHaveLength(2);
    await waitFor(() => expect(button("accept-invitation").getAttribute("aria-busy")).toBeNull());
  });

  it.each([
    ["AccountWorkerResponseTimedOut", "Couldn't confirm request", "error"],
    ["GroupInviteNotPending", "This request is no longer available.", "warning"],
    ["AccountSessionBusy", "Couldn't accept request", "error"],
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

  it("asks an admin first in the design's words, steps down, and declines (5.2.12)", async () => {
    await show({ before: () => makeAdmin(bo) });
    await press("decline-invitation");
    const question = await screen.findByTestId("step-down");
    expect(question.textContent).toContain("Decline this request?");
    expect(question.textContent).toContain("The group will see that you left.");
    expect(question.textContent).not.toMatch(/step/i);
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

  const onlyAdmin =
    "You're the only admin of this group, so it needs you first. Accept, then pick another admin before you leave.";

  it("is not offered to the only admin, who is told why and can accept (5.2.13)", async () => {
    await show({ before: () => makeAdmin() });
    await waitFor(() => expect(said()).toBe(onlyAdmin));
    expect(buttons()).toEqual(["Accept"]);
    expect(backend.calls("declineGroupInvite")).toEqual([]);
    await press("accept-invitation");
    await answered();
  });

  it("is refused when the account turns out to be the only admin, and says so in place of the buttons", async () => {
    let last = false;
    await show({
      before: () => makeAdmin(bo),
      snapshot: (real) => {
        if (real.status === "ok") real.data.managementState = { requiresSelfDemoteBeforeLeave: true, isSelfAdmin: true, isLastAdmin: last } as never;
        return real;
      },
    });
    await waitFor(() => expect(said()).toContain("Bo Marsh"));
    last = true;
    await press("decline-invitation");
    await waitFor(() => expect(said()).toBe(onlyAdmin));
    expect(buttons()).toEqual(["Accept"]);
    expect(toasts.active()).toBeNull();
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
      await waitFor(() => expect(said()).toBe(onlyAdmin));
      expect(screen.queryByTestId("decline-invitation")).toBeNull();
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
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't decline request"));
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
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't decline request"));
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

const settle = (milliseconds = 30) => act(() => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

describe("a request from a person (m-request, 5.2.10)", () => {
  it("says the design's sentence, offers Block, Delete and Accept, and has no composer", async () => {
    await showRequest();
    expect(said()).toBe("Accept to reply. Ana won't know you've seen this.");
    expect(buttons()).toEqual(["Block", "Delete", "Accept"]);
    // Their message is read in place of who asks.
    await within(screen.getByTestId("conversation")).findByText("See you at eight");
    expect(screen.queryByTestId("invitation-prompt")).toBeNull();
    expect(screen.queryByTestId("composer")).toBeNull();
  });

  it("says who asks while there is nothing to read", async () => {
    // Ana has written nothing yet.
    const quiet = (accountIdHex: string) =>
      seedChats(accountIdHex).map((one) => (one.row.groupIdHex === ana ? { ...one, row: { ...one.row, lastMessage: null } } : one));
    await showRequest({ seeds: quiet });
    expect((await screen.findByTestId("invitation-prompt")).textContent).toBe("Ana wants to chat with you");
  });

  it("says 'Not in your contacts' under the name, only of somebody the account does not follow", async () => {
    await showRequest();
    await waitFor(() => expect(screen.getByTestId("chat-secondary").textContent).toBe("Not in your contacts"));
    expect(new Set(backend.calls("isFollowing").map(([, who]) => who))).toEqual(new Set([bo.accountIdHex]));
    cleanup();
    await showRequest({ commands: { isFollowing: async () => ok(true) } });
    await waitFor(() => expect(backend.calls("isFollowing").length).toBeGreaterThan(0));
    await settle();
    expect(screen.getByTestId("chat-secondary").textContent).toBe("End-to-end encrypted");
    cleanup();
    // Nor while it is not known.
    const unknown = { status: "error", error: { code: "StorageBusy", details: "" } } as never;
    await showRequest({ commands: { isFollowing: async () => unknown } });
    await settle();
    expect(screen.getByTestId("chat-secondary").textContent).toBe("End-to-end encrypted");
  });

  it("is no longer one once accepted: the line under the name says it is encrypted, and there is a composer", async () => {
    await showRequest();
    await screen.findByTestId("chat-secondary");
    await press("accept-invitation");
    await answered();
    expect(backend.calls("acceptGroupInvite")).toEqual([[expect.any(String), ana]]);
    await screen.findByTestId("composer");
    expect(screen.getByTestId("chat-secondary").textContent).toBe("End-to-end encrypted");
  });

  it("is opened without anything being sent or marked read", async () => {
    await showRequest();
    act(() => {
      backend.receiveMessage(ana, "Hi Emil, Astrid gave me your link.");
    });
    await screen.findByText("Hi Emil, Astrid gave me your link.");
    await settle(50);
    const telling = Object.keys(backend.commands).filter((name) =>
      /^(send|publish|mark|react|accept|decline|block|report|delete|edit|retract|vote|selfDemote|leave)/.test(name),
    );
    expect(telling.length).toBeGreaterThan(5);
    for (const name of telling) expect([name, backend.calls(name as never)]).toEqual([name, []]);
  });

  it("is deleted as declining is, after the one question MDK's admins need (5.2.12)", async () => {
    await showRequest();
    await press("decline-invitation");
    const question = await screen.findByTestId("step-down");
    expect(question.textContent).toContain("Delete this request?");
    expect(question.textContent).toContain("Ana will see that you left.");
    expect(within(question).getByTestId("confirm").textContent).toBe("Delete");
    await press("confirm");
    await answered();
    expect(backend.calls("selfDemoteAdmin")).toHaveLength(1);
    expect(backend.calls("declineGroupInvite")).toEqual([[expect.any(String), ana]]);
    expect(navigation.state().items.chats).toBeNull();
  });

  it("is deleted without a question when the account is no admin", async () => {
    await showRequest({ before: () => backend.setGroupAdmins(self.accountIdHex, ana, [bo.accountIdHex]) });
    await press("decline-invitation");
    await answered();
    expect(screen.queryByTestId("step-down")).toBeNull();
    expect(backend.calls("declineGroupInvite")).toHaveLength(1);
  });
});

describe("blocking from a request", () => {
  it("asks first, blocks the person of a chat of two, and closes the request", async () => {
    await showRequest();
    await waitFor(() => expect(button("block-request").disabled).toBe(false));
    await press("block-request");
    await screen.findByTestId("block-dialog");
    await press("cancel");
    expect(backend.calls("blockUser")).toEqual([]);
    expect(navigation.state().items.chats).toBe(ana);
    await press("block-request");
    await press("block-confirm");
    await waitFor(() => expect(backend.calls("blockUser")).toEqual([[expect.any(String), bo.accountIdHex]]));
    await waitFor(() => expect(navigation.state().items.chats).toBeNull());
    await waitFor(() => expect(screen.queryByTestId(`chat-${ana}`)).toBeNull());
    // Neither declined nor accepted: MDK keeps the request, hidden.
    expect(backend.calls("declineGroupInvite")).toEqual([]);
    expect(backend.calls("acceptGroupInvite")).toEqual([]);
  });

  it("blocks who invited to a group", async () => {
    await show();
    await waitFor(() => expect(button("block-request").disabled).toBe(false));
    await press("block-request");
    await press("block-confirm");
    await waitFor(() => expect(backend.calls("blockUser")).toEqual([[expect.any(String), bo.accountIdHex]]));
    await waitFor(() => expect(navigation.state().items.chats).toBeNull());
  });

  it("keeps the request open when the block failed, and says so", async () => {
    await showRequest({ before: () => backend.fail("blockUser", { code: "StorageBusy", details: "" } as never) });
    await waitFor(() => expect(button("block-request").disabled).toBe(false));
    await press("block-request");
    await press("block-confirm");
    await waitFor(() => expect(toasts.active()?.title).toBe("Couldn't block user"));
    expect(navigation.state().items.chats).toBe(ana);
    expect(screen.getByTestId("invitation")).toBeTruthy();
  });

  it("is not offered while answering", async () => {
    let gate = { release: () => {} };
    await showRequest({
      before: () => {
        gate = backend.hold("acceptGroupInvite");
      },
    });
    await waitFor(() => expect(button("block-request").disabled).toBe(false));
    await press("accept-invitation");
    expect(button("block-request").disabled).toBe(true);
    gate.release();
    await answered();
  });
});
