// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-mac/whitenoise-macTests/ChatDestructiveActionsTests.swift, ChatAdminHandoffTests.swift and
// GroupDisbandViewModelTests.swift: the foot of a group's details, against the fake back end.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import type { Navigation } from "../../../app/navigation";
import { appScreens } from "../../../app/screens";
import type { Commands, MemberRef } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";

const [self, bo] = fakePeople as [MemberRef, MemberRef];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const trip = groupId("Weekend trip");
const bookClub = groupId("Book club");
const running = groupId("Running group");

let backend: FakeBackend;
let navigation: Navigation;
type Snapshot = Commands["groupConversationSnapshot"];

async function show(
  group: string,
  { snapshot, prepare }: { snapshot?: (real: Snapshot) => Snapshot; prepare?: (backend: FakeBackend) => void } = {},
) {
  backend = createFakeBackend();
  if (snapshot) backend.commands.groupConversationSnapshot = snapshot(backend.commands.groupConversationSnapshot);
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
  fireEvent.click(await screen.findByTestId("open-group-details"));
  await screen.findByTestId("group-lifecycle");
}

/** Everybody but the account is gone from the roster. */
const alone: (real: Snapshot) => Snapshot = (real) => async (scopeId, groupIdHex) => {
  const answer = await real(scopeId, groupIdHex);
  if (answer.status !== "ok") return answer;
  const { details, managementState } = answer.data;
  return {
    status: "ok",
    data: {
      details: { ...details, members: details.members.filter((member) => member.isSelf) },
      managementState: {
        ...managementState,
        canLeave: false,
        memberActions: managementState.memberActions.filter((member) => member.isSelf),
      },
    },
  };
};

const dialog = (id: string) => screen.findByTestId(id);
const press = async (id: string, label: string) => fireEvent.click(within(await dialog(id)).getByText(label));

beforeEach(() => toasts.dismiss());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("leaving", () => {
  it("asks with the group's name and leaves, then closes the details", async () => {
    await show(bookClub);
    fireEvent.click(screen.getByTestId("group-leave"));
    const confirm = await dialog("leave-confirm");
    expect(confirm.textContent).toContain("Leave “Book club”?");
    expect(confirm.textContent).toContain("You will no longer receive messages from this group on this account.");
    fireEvent.click(within(confirm).getByText("Leave Chat"));
    await waitFor(() => expect(screen.queryByTestId("group-details")).toBeNull());
    expect(backend.calls("leaveGroup")).toHaveLength(1);
    expect(backend.calls("selfDemoteAdmin")).toHaveLength(0);
  });

  it("does nothing when the question is cancelled", async () => {
    await show(bookClub);
    fireEvent.click(screen.getByTestId("group-leave"));
    await press("leave-confirm", "Cancel");
    expect(backend.calls("leaveGroup")).toHaveLength(0);
    expect(screen.getByTestId("group-details")).toBeTruthy();
  });

  it("labels the row for a group and is keyboard-reachable", async () => {
    await show(bookClub);
    const row = screen.getByTestId("group-leave");
    expect(row.tagName).toBe("BUTTON");
    expect(row.textContent).toBe("Leave group");
  });

  it("says why a leave failed, and reads the group again", async () => {
    await show(bookClub, { prepare: (fake) => fake.fail("leaveGroup", { code: "NotGroupAdmin", groupIdHex: bookClub }) });
    fireEvent.click(screen.getByTestId("group-leave"));
    await press("leave-confirm", "Leave Chat");
    const alert = await dialog("leave-alert");
    expect(alert.textContent).toContain("Couldn't leave chat");
    expect(alert.textContent).toContain("Try again.");
  });

  it("explains a leave that waits for the group, and offers none", async () => {
    await show(bookClub, {
      prepare: (fake) => fake.setGroupLifecycle(self.accountIdHex, bookClub, { leaveRequestedAtMs: Date.now() }),
    });
    expect(screen.queryByTestId("group-leave")).toBeNull();
    expect(screen.getByTestId("group-lifecycle-note").textContent).toBe(
      "Your leave request is pending. This conversation will update when the group commits it.",
    );
  });
});

// GroupDetailsViewModel.leave: an admin who has to step down first is shown no longer one while the step down is published.
describe("an admin who steps down to leave", () => {
  const stepsDownFirst: (real: Snapshot) => Snapshot = (real) => async (scopeId, groupIdHex) => {
    const answer = await real(scopeId, groupIdHex);
    if (answer.status !== "ok") return answer;
    const { managementState } = answer.data;
    const admin = managementState.isSelfAdmin;
    return {
      status: "ok",
      data: {
        ...answer.data,
        managementState: { ...managementState, requiresSelfDemoteBeforeLeave: admin, canLeave: true },
      },
    };
  };
  const ownRow = () => screen.getByTestId(`member-${self.accountIdHex}`);

  it("is shown no longer an admin at once, and an admin again when the step down fails", async () => {
    await show(neighbours, {
      snapshot: stepsDownFirst,
      prepare: (fake) => fake.fail("selfDemoteAdmin", { code: "NotGroupAdmin", groupIdHex: neighbours }),
    });
    expect(ownRow().textContent).toContain("Admin");
    const gate = backend.hold("selfDemoteAdmin");
    fireEvent.click(screen.getByTestId("group-leave"));
    await press("leave-confirm", "Leave Chat");
    await gate.reached;
    await waitFor(() => expect(ownRow().textContent).not.toContain("Admin"));
    expect(screen.queryByTestId("group-details-edit")).toBeNull();
    gate.release();
    await dialog("leave-alert");
    await waitFor(() => expect(ownRow().textContent).toContain("Admin"));
    expect(backend.calls("leaveGroup")).toHaveLength(0);
  });
});

describe("the only admin", () => {
  it("says a successor is picked first, and hands over with nobody chosen in advance", async () => {
    await show(trip);
    expect(screen.getByTestId("group-lifecycle-note").textContent).toBe(
      "You're the only admin. You'll pick who takes over before you leave.",
    );
    fireEvent.click(screen.getByTestId("group-leave"));
    const sheet = await dialog("admin-handoff");
    expect(sheet.textContent).toContain("You're the only admin of “Weekend trip”.");
    const confirm = screen.getByTestId("admin-handoff-confirm") as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    // 5.3.23 (#1059): the button says what happens to you, and people are named without their keys.
    expect(confirm.textContent).toBe("Leave group");
    const radios = within(screen.getByTestId("admin-handoff-candidates")).getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(sheet.textContent).not.toContain("npub1");
    expect(radios.every((radio) => radio.getAttribute("aria-checked") === "false")).toBe(true);
    fireEvent.click(radios[0] as HTMLElement);
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByTestId("group-details")).toBeNull());
    expect(backend.calls("promoteAdmin")).toEqual([[expect.any(String), trip, bo.accountIdHex]]);
    expect(backend.calls("leaveGroup")).toHaveLength(1);
  });

  // whitenoise-mac MessengerModels.swift areInRosterOrder: the successors by name, whatever order MDK lists them in.
  it("lists who can take over by name, not in MDK's order", async () => {
    const names: string[][] = [];
    await show(trip, {
      snapshot: (real) => async (scopeId, groupIdHex) => {
        const answer = await real(scopeId, groupIdHex);
        if (answer.status !== "ok") return answer;
        const members = [...answer.data.details.members].reverse();
        names.push(members.filter((member) => !member.isSelf).map((member) => member.displayName ?? ""));
        return { status: "ok", data: { ...answer.data, details: { ...answer.data.details, members } } };
      },
    });
    fireEvent.click(screen.getByTestId("group-leave"));
    await dialog("admin-handoff");
    const shown = within(screen.getByTestId("admin-handoff-candidates"))
      .getAllByRole("radio")
      .map((radio) => radio.textContent ?? "");
    const given = names.at(-1) ?? [];
    const sorted = [...given].sort((a, b) => a.localeCompare(b));
    expect(given).not.toEqual(sorted);
    expect(shown).toHaveLength(sorted.length);
    sorted.forEach((name, index) => expect(shown[index]).toContain(name));
  });

  it("tells two people with one name apart by their short key, and only them (#1059)", async () => {
    await show(trip, {
      snapshot: (real) => async (scopeId, groupIdHex) => {
        const answer = await real(scopeId, groupIdHex);
        if (answer.status !== "ok") return answer;
        const others = answer.data.details.members.filter((member) => !member.isSelf);
        const twins = new Set(others.slice(0, 2).map((member) => member.memberIdHex));
        const members = answer.data.details.members.map((member) =>
          twins.has(member.memberIdHex) ? { ...member, displayName: "Sam" } : member,
        );
        return { status: "ok", data: { ...answer.data, details: { ...answer.data.details, members } } };
      },
    });
    fireEvent.click(screen.getByTestId("group-leave"));
    await dialog("admin-handoff");
    const radios = within(screen.getByTestId("admin-handoff-candidates")).getAllByRole("radio");
    const withKey = radios.filter((radio) => (radio.textContent ?? "").includes("npub1"));
    expect(withKey).toHaveLength(2);
    withKey.forEach((radio) => expect(radio.textContent).toContain("Sam"));
    expect(radios.filter((radio) => !(radio.textContent ?? "").includes("npub1"))).toHaveLength(radios.length - 2);
  });

  it("preselects the one member who can take over", async () => {
    await show(trip, {
      snapshot: (real) => async (scopeId, groupIdHex) => {
        const answer = await real(scopeId, groupIdHex);
        if (answer.status !== "ok") return answer;
        const keep = (id: string) => id === self.accountIdHex || id === bo.accountIdHex;
        const { details, managementState } = answer.data;
        return {
          status: "ok",
          data: {
            details: { ...details, members: details.members.filter((member) => keep(member.memberIdHex)) },
            managementState: {
              ...managementState,
              memberActions: managementState.memberActions.filter((member) => keep(member.memberIdHex)),
            },
          },
        };
      },
    });
    fireEvent.click(screen.getByTestId("group-leave"));
    await dialog("admin-handoff");
    const [radio] = within(screen.getByTestId("admin-handoff-candidates")).getAllByRole("radio");
    expect(radio?.getAttribute("aria-checked")).toBe("true");
    expect((screen.getByTestId("admin-handoff-confirm") as HTMLButtonElement).disabled).toBe(false);
  });

  it("does not leave when the hand-over fails", async () => {
    await show(trip, { prepare: (fake) => fake.fail("promoteAdmin", { code: "NotGroupAdmin", groupIdHex: trip }) });
    fireEvent.click(screen.getByTestId("group-leave"));
    await dialog("admin-handoff");
    fireEvent.click(within(screen.getByTestId("admin-handoff-candidates")).getAllByRole("radio")[0] as HTMLElement);
    fireEvent.click(screen.getByTestId("admin-handoff-confirm"));
    const alert = await dialog("leave-alert");
    expect(alert.textContent).toContain("Couldn't hand over admin");
    expect(backend.calls("leaveGroup")).toHaveLength(0);
  });

  it("asks before handing over to a group that may be ahead, and notes a choice to wait", async () => {
    await show(trip, {
      prepare: (fake) => fake.fail("promoteAdmin", { code: "GroupCatchingUp", groupIdHex: trip } as never),
    });
    fireEvent.click(screen.getByTestId("group-leave"));
    await dialog("admin-handoff");
    fireEvent.click(within(screen.getByTestId("admin-handoff-candidates")).getAllByRole("radio")[0] as HTMLElement);
    fireEvent.click(screen.getByTestId("admin-handoff-confirm"));
    await press("advisory-prompt", "Wait");
    const alert = await dialog("leave-alert");
    expect(alert.textContent).toContain("This chat may be out of date");
    expect(alert.textContent).toContain("Group not changed. Try again once this chat has synced.");
    expect(backend.calls("leaveGroup")).toHaveLength(0);
    expect(backend.calls("acknowledgeGroupCatchingUp")).toHaveLength(0);
  });

  it("continues after the question, acknowledging once, and leaves", async () => {
    await show(trip, {
      prepare: (fake) => fake.fail("promoteAdmin", { code: "GroupCatchingUp", groupIdHex: trip } as never),
    });
    fireEvent.click(screen.getByTestId("group-leave"));
    await dialog("admin-handoff");
    fireEvent.click(within(screen.getByTestId("admin-handoff-candidates")).getAllByRole("radio")[1] as HTMLElement);
    fireEvent.click(screen.getByTestId("admin-handoff-confirm"));
    await press("advisory-prompt", "Continue anyway");
    await waitFor(() => expect(backend.calls("leaveGroup")).toHaveLength(1));
    expect(backend.calls("acknowledgeGroupCatchingUp")).toHaveLength(1);
    expect(backend.calls("promoteAdmin")).toHaveLength(2);
  });

  it("offers the deletion here to one who is alone in the group", async () => {
    await show(trip, { snapshot: alone });
    expect(screen.queryByTestId("group-leave")).toBeNull();
    expect(screen.getByTestId("group-lifecycle-note").textContent).toContain("You're the only one left in this chat");
    fireEvent.click(screen.getByTestId("group-remove-local"));
    const confirm = await dialog("delete-confirm");
    expect(confirm.textContent).toContain("Delete “Weekend trip” from this device?");
    expect(confirm.textContent).toContain(
      "This deletes the local copy only. Other members are not notified, and you can be re-added later.",
    );
    fireEvent.click(within(confirm).getByText("Remove From This Device"));
    await waitFor(() => expect(screen.queryByTestId("chat-title")).toBeNull());
    expect(backend.calls("deleteGroupLocal")).toEqual([[expect.any(String), trip]]);
    expect(backend.calls("forgetGroupLocal")).toHaveLength(0);
  });

  it("is told there is no way out when nobody else can be made admin", async () => {
    await show(trip, {
      snapshot: (real) => async (scopeId, groupIdHex) => {
        const answer = await real(scopeId, groupIdHex);
        if (answer.status !== "ok") return answer;
        const { managementState } = answer.data;
        const memberActions = managementState.memberActions.map((member) => ({ ...member, canPromote: false }));
        return { status: "ok", data: { ...answer.data, managementState: { ...managementState, memberActions } } };
      },
    });
    expect(screen.getByTestId("group-lifecycle-note").textContent).toBe(
      "You're the only admin, and there's no one here who can take over. Invite someone before you leave.",
    );
    fireEvent.click(screen.getByTestId("group-leave"));
    const alert = await dialog("leave-alert");
    expect(alert.textContent).toContain("Couldn't leave chat");
    expect(alert.textContent).toContain("Invite someone before you leave.");
  });
});

describe("a leave that cannot finish", () => {
  it("is explained, and cancelled on this device", async () => {
    await show(trip, {
      prepare: (fake) =>
        fake.setGroupLifecycle(self.accountIdHex, trip, { leaveRequestedAtMs: Date.now(), leaveBlocked: true }),
    });
    const notice = screen.getByTestId("blocked-leave");
    expect(notice.textContent).toContain("Can't leave: you're the only admin");
    fireEvent.click(screen.getByTestId("blocked-leave-cancel"));
    await waitFor(() => expect(screen.queryByTestId("blocked-leave")).toBeNull());
    expect(backend.calls("cancelLeave")).toHaveLength(1);
    expect(toasts.active()?.title).toBe("You're still in this group");
  });

  it("says so when it is no longer blocked", async () => {
    await show(trip, {
      prepare: (fake) => {
        fake.setGroupLifecycle(self.accountIdHex, trip, { leaveRequestedAtMs: Date.now(), leaveBlocked: true });
        fake.fail("cancelLeave", { code: "LeaveNotBlocked", groupIdHex: trip } as never);
      },
    });
    fireEvent.click(screen.getByTestId("blocked-leave-cancel"));
    expect((await screen.findByTestId("blocked-leave-failure")).textContent).toBe("This leave is no longer blocked.");
  });
});

describe("a chat that was left", () => {
  it("offers only the deletion here", async () => {
    await show(running);
    expect(screen.queryByTestId("group-leave")).toBeNull();
    expect(screen.queryByTestId("group-end")).toBeNull();
    fireEvent.click(screen.getByTestId("group-remove-local"));
    expect((await dialog("delete-confirm")).textContent).toContain("Delete “Running group” from this device?");
  });

  it("says when the deletion failed", async () => {
    await show(running, { prepare: (fake) => fake.fail("deleteGroupLocal", { code: "UnknownGroup", groupIdHex: running }) });
    fireEvent.click(screen.getByTestId("group-remove-local"));
    await press("delete-confirm", "Remove From This Device");
    expect((await dialog("leave-alert")).textContent).toContain("Couldn't delete chat");
  });
});

describe("ending the group", () => {
  it("is offered to an admin, asked, and shows the group ending", async () => {
    await show(neighbours);
    fireEvent.click(screen.getByTestId("group-end"));
    const confirm = await dialog("end-confirm");
    expect(confirm.textContent).toContain("End this group?");
    fireEvent.click(within(confirm).getByText("End Group"));
    expect((await screen.findByTestId("disband-pending")).textContent).toContain("Ending group…");
    expect(backend.calls("enableGroupDisbanding")).toHaveLength(1);
    expect(backend.calls("disbandGroup")).toHaveLength(1);
    // An ending group offers a member nothing.
    expect(screen.queryByTestId("group-leave")).toBeNull();
    expect(screen.queryByTestId("group-end")).toBeNull();
  });

  it("is not offered to a member who is no admin", async () => {
    await show(bookClub);
    expect(screen.queryByTestId("group-end")).toBeNull();
  });

  it("stays, disabled, while members' apps hold it back, and says how many", async () => {
    await show(neighbours, {
      prepare: (fake) =>
        fake.setGroupLifecycle(self.accountIdHex, neighbours, { disbandingBlockers: [bo.accountIdHex] }),
    });
    expect((screen.getByTestId("group-end") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByTestId("group-lifecycle-note")[0]?.textContent).toBe(
      "1 member must update peoples.chat before you can end this group.",
    );
  });

  it("tells why it failed", async () => {
    await show(neighbours, {
      prepare: (fake) => fake.fail("disbandGroup", { code: "DisbandingNotEnabled", groupIdHex: neighbours } as never),
    });
    fireEvent.click(screen.getByTestId("group-end"));
    await press("end-confirm", "End Group");
    const alert = await dialog("end-alert");
    expect(alert.textContent).toContain("Couldn't end group");
    expect(alert.textContent).toContain("Group ending isn't ready yet. Try again.");
  });

  it("shows a failed request until it is dismissed", async () => {
    await show(neighbours, {
      prepare: (fake) =>
        fake.setGroupLifecycle(self.accountIdHex, neighbours, {
          disbandRequest: { type: "failed", requestedAtMs: 1, reason: "noLongerAdmin" },
        }),
    });
    expect(screen.getByTestId("disband-failed").textContent).toContain(
      "The group wasn't ended because you're no longer an admin.",
    );
    fireEvent.click(screen.getByTestId("disband-dismiss"));
    await waitFor(() => expect(screen.queryByTestId("disband-failed")).toBeNull());
    expect(backend.calls("acknowledgeDisbandFailure")).toHaveLength(1);
  });

  it("shows a group that has ended, with only the deletion", async () => {
    await show(neighbours, {
      prepare: (fake) => fake.setGroupLifecycle(self.accountIdHex, neighbours, { disbanded: true }),
    });
    expect(screen.getByTestId("disband-disbanded").textContent).toContain("Group ended");
    expect(screen.queryByTestId("group-leave")).toBeNull();
    expect(screen.queryByTestId("group-end")).toBeNull();
    expect(screen.getByTestId("group-lifecycle-note").textContent).toBe(
      "Deletes this chat's local history from this device.",
    );
    fireEvent.click(screen.getByTestId("group-remove-local"));
    expect((await dialog("delete-confirm")).textContent).toContain(
      "Deletes this chat's local history from this device.",
    );
  });
});
