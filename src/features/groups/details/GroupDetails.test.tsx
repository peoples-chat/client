// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/GroupDetailsViewModelTests.swift and GroupRetentionEditorSheetTests.swift
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import type { Navigation } from "../../../app/navigation";
import { appScreens } from "../../../app/screens";
import { avatarStore } from "../../../backend/avatars";
import type {
  AvatarAsset,
  Commands,
  GroupConversationSnapshot,
  MemberRef,
  OpenCommandResult,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { avatarSrc } from "../../../backend/people";
import { stampOf } from "../../../ui/stamp";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { npub } from "../../../backend/fake/fixtures";
import { toasts } from "../../../ui";
import { setCallsEnabled } from "../../calls/enabled";
import { browserPhotos } from "../../onboarding/photo";

const [self, bo, cy, dani] = fakePeople as [MemberRef, MemberRef, MemberRef, MemberRef];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const neighbours = groupId("Neighbours");
const trip = groupId("Weekend trip");
const bookClub = groupId("Book club");
const ana = groupId("Ana");

let backend: FakeBackend;
let navigation: Navigation;

type Snapshot = Commands["groupConversationSnapshot"];

/** `snapshot` is given the fake's own answer, and answers in its place. */
async function show(
  group: string,
  {
    snapshot,
    prepare,
    open = true,
  }: { snapshot?: (real: Snapshot) => Snapshot; prepare?: (backend: FakeBackend) => void; open?: boolean } = {},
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
  if (!open) return;
  fireEvent.click(await screen.findByTestId("open-group-details"));
}

const details = () => screen.findByTestId("group-details");
const row = (person: MemberRef) => screen.getByTestId(`member-${person.accountIdHex}`);
/** A tap on a member's row opens their sheet (5.3.20). */
async function memberSheet(person: MemberRef) {
  fireEvent.click(row(person));
  return within(await screen.findByTestId("member-sheet"));
}
/** What a member's sheet offers, by the ends of its rows' test ids. */
async function offered(person: MemberRef) {
  const sheet = await memberSheet(person);
  return sheet.getAllByTestId(/^member-sheet-/).map((element) => element.dataset.testid?.replace("member-sheet-", ""));
}
async function choose(person: MemberRef, item: "Make admin" | "Remove as admin" | "Remove from group") {
  fireEvent.click((await memberSheet(person)).getByText(item));
}
const count = () => screen.getByTestId("group-details-count").textContent;
const toast = () => toasts.active();
const button = (id: string) => screen.getByTestId(id) as HTMLButtonElement;

beforeEach(() => {
  toasts.dismiss();
  setCallsEnabled(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("opening", () => {
  it("opens from a group's header; a direct chat's button opens its own details", async () => {
    await show(ana, { open: false });
    await screen.findByTestId("chat-title");
    expect(screen.queryByTestId("open-group-details")).toBeNull();
    expect(screen.getByTestId("open-chat-details")).toBeTruthy();
    act(() => navigation.select(neighbours));
    fireEvent.click(await screen.findByTestId("open-group-details"));
    // The conversation's header counts the members too.
    const shown = within(await details());
    expect(screen.getByTestId("group-details-name").textContent).toBe("Neighbours");
    // The count line is the design's "5 members" (1.6.7); the list's heading only says Members.
    expect(shown.getByTestId("group-details-count").textContent).toBe("4 members");
    expect(within(shown.getByTestId("group-members")).getByRole("heading").textContent).toBe("Members");
    // The stamp is the chat list's own: made from the group's id, not from its name.
    const { pattern, ink } = stampOf(neighbours);
    const stamp = screen.getByTestId("group-details").querySelector<HTMLElement>(".group-details-identity .ui-avatar");
    expect(stamp?.dataset.print).toBe(`${pattern} ${ink}`);
  });

  it("lists you first, then admins, then the others", async () => {
    await show(neighbours);
    await details();
    const rows = within(screen.getByTestId("group-members")).getAllByTestId(/^member-[0-9a-f]{64}$/);
    expect(rows.map((element) => element.dataset.testid)).toEqual(
      [self, bo, ...[cy, dani].sort((a, b) => (row(a).textContent ?? "").localeCompare(row(b).textContent ?? ""))].map(
        ({ accountIdHex }) => `member-${accountIdHex}`,
      ),
    );
    expect(row(self).textContent).toContain("You");
    expect(row(self).textContent).toContain("Admin");
    expect(row(bo).textContent).toContain("Admin");
    expect(row(cy).textContent).not.toContain("Admin");
    // Your own row opens nothing.
    expect(row(self).tagName).toBe("DIV");
  });

  it("shows loading, then a failure that can be tried again", async () => {
    let fail = true;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await show(neighbours, {
      snapshot: (real) => async (scopeId, id) => {
        await held;
        if (fail) return { status: "error", error: { code: "StorageBusy" } } as OpenCommandResult<GroupConversationSnapshot>;
        return real(scopeId, id);
      },
    });
    expect(within(await screen.findByTestId("details")).getByTestId("loading-state")).toBeTruthy();
    release();
    await within(screen.getByTestId("details")).findByTestId("error-state");
    fail = false;
    fireEvent.click(within(screen.getByTestId("details")).getByRole("button", { name: "Retry" }));
    await details();
  });
});

describe("members", () => {
  it("count one fewer once the leave of who declined the invitation is committed, with the details open", async () => {
    await show(neighbours);
    await details();
    expect(count()).toBe("4 members");
    expect(row(dani)).toBeTruthy();
    // Dani declined: MDK commits the leave that the decline published, and the account's group no longer has them.
    act(() => backend.commitLeave(self.accountIdHex, neighbours, dani.accountIdHex));
    await waitFor(() => expect(count()).toBe("3 members"));
    expect(screen.queryByTestId(`member-${dani.accountIdHex}`)).toBeNull();
    // The conversation's header, from the window, counts as MDK does.
    await waitFor(() => expect(screen.getByTestId("chat-secondary").textContent).toContain("3 members"));
  });

  it("are named as the conversation names them when the details have no name: this device's profile, then the relays', then the key", async () => {
    const nameless = new Set([bo.accountIdHex, cy.accountIdHex, dani.accountIdHex]);
    const asked: string[] = [];
    await show(neighbours, {
      snapshot: (real) => async (scopeId, id) => {
        const answer = await real(scopeId, id);
        if (answer.status !== "ok") return answer;
        const { details: read } = answer.data;
        const members = read.members.map((member) =>
          nameless.has(member.memberIdHex) ? { ...member, displayName: null } : member,
        );
        return { status: "ok", data: { ...answer.data, details: { ...read, members } } };
      },
      prepare: (fake) => {
        const local = fake.commands.personProfile;
        const relays = fake.commands.refreshProfile;
        const bare = async (ref: string) => {
          const answer = await local(ref);
          return answer.status === "ok" ? { ...answer, data: { ...answer.data, displayName: null, profile: null } } : answer;
        };
        // Bo is known on this device; Cy only on the relays; Dani nowhere.
        fake.commands.personProfile = async (ref) => (ref === bo.accountIdHex ? local(ref) : bare(ref));
        fake.commands.refreshProfile = async (ref) => {
          asked.push(ref);
          if (ref !== cy.accountIdHex) return bare(ref);
          const answer = await relays(ref);
          return answer.status === "ok" ? { ...answer, data: { ...answer.data, displayName: "Cy From Relays" } } : answer;
        };
      },
    });
    await details();
    const boName = await backend.commands.personProfile(bo.accountIdHex);
    if (boName.status !== "ok" || !boName.data.displayName) throw new Error("Bo has no name in the fake");
    await waitFor(() => expect(row(bo).textContent).toContain(boName.data.displayName));
    await waitFor(() => expect(row(cy).textContent).toContain("Cy From Relays"));
    expect(row(dani).textContent).toMatch(/npub1\w+…\w+/);
    // Only who this device knew nothing of was asked of the relays, and only once.
    await waitFor(() => expect(asked.sort()).toEqual([cy.accountIdHex, dani.accountIdHex].sort()));
  });

  it("are by name only, with a second line only for two of one name: the address, never a key (1.6.7, 5.2.6)", async () => {
    await show(neighbours);
    await details();
    for (const person of [bo, cy, dani]) {
      expect(row(person).textContent).not.toMatch(/npub1/);
      expect(within(row(person)).queryByTestId("person-second-line")).toBeNull();
    }
    cleanup();
    // Bo and Cy go by the same name.
    await show(neighbours, {
      snapshot: (real) => async (scopeId, id) => {
        const answer = await real(scopeId, id);
        if (answer.status !== "ok") return answer;
        const { details: read } = answer.data;
        const members = read.members.map((member) =>
          member.memberIdHex === bo.accountIdHex || member.memberIdHex === cy.accountIdHex
            ? { ...member, displayName: "Sam Lund" }
            : member,
        );
        return { status: "ok", data: { ...answer.data, details: { ...read, members } } };
      },
    });
    await details();
    await waitFor(() => expect(within(row(bo)).getByTestId("person-second-line").textContent).toBe("bo@example.com"));
    expect(within(row(cy)).getByTestId("person-second-line").textContent).toBe("cleo@example.com");
    expect(within(row(dani)).queryByTestId("person-second-line")).toBeNull();
  });

  it("have the picture the conversation or their direct chat shows, and a print without one", async () => {
    await show(neighbours);
    await details();
    for (const person of [self, bo, cy]) expect(within(row(person)).queryByTestId("avatar-picture")).toBeNull();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
    const store = avatarStore(backend, scopeId);
    const asset = (target: string, change: Partial<AvatarAsset> = {}): AvatarAsset => ({
      target,
      reference: target,
      availability: "ready",
      acquisition: null,
      contentRevision: "1",
      byteCount: 1,
      ...change,
    });
    const asked = vi.spyOn(backend.commands, "requestAvatarAssets");
    act(() => {
      // Bo wrote in a conversation, and MDK has their picture; Cy's is not fetched yet.
      store.notePerson(bo.accountIdHex, "conversation", { asset: asset("bo-here"), pictureUrl: null });
      store.notePerson(cy.accountIdHex, "directChat", {
        asset: asset("cy-chat", { reference: null, availability: "missing", acquisition: "idle" }),
        pictureUrl: null,
      });
    });
    const src = (person: MemberRef) => within(row(person)).queryByTestId("avatar-picture")?.getAttribute("src");
    // A busy machine answers later.
    const patient = { timeout: 5000 };
    await waitFor(() => expect(src(bo)).toBe(avatarSrc(backend, scopeId, asset("bo-here"))), patient);
    // Its row is on screen, so it is asked for, and shown once it is there.
    await waitFor(() => expect(src(cy)).toBe(avatarSrc(backend, scopeId, asset("cy-chat"))), patient);
    expect(asked.mock.calls.map(([, targets]) => targets)).toEqual([["cy-chat"]]);
    expect(src(dani)).toBeUndefined();
    expect(row(dani).querySelector(".ui-avatar-print")).not.toBeNull();
  });

  it("makes somebody an admin and takes it back", async () => {
    await show(neighbours);
    await details();
    await choose(cy, "Make admin");
    await waitFor(() => expect(row(cy).textContent).toContain("Admin"));
    expect(toast()?.title).toBe("Made admin");
    expect(toast()?.message).toBe("Published 1 update.");
    await choose(cy, "Remove as admin");
    await waitFor(() => expect(row(cy).textContent).not.toContain("Admin"));
    expect(toast()?.title).toBe("Admin removed");
  });

  // GroupDetailsViewModel.setAdmin: applyOptimisticAdminStatus before the change goes out, a new read after a failure.
  it("shows a new admin at once, before MDK answers, and takes it back when the change fails", async () => {
    await show(neighbours);
    await details();
    let gate = backend.hold("promoteAdmin");
    await choose(cy, "Make admin");
    await gate.reached;
    expect(row(cy).textContent).toContain("Admin");
    expect(toast()?.title).toBe("Making admin…");
    gate.release();
    await waitFor(() => expect(toast()?.title).toBe("Made admin"));
    expect(row(cy).textContent).toContain("Admin");

    gate = backend.hold("promoteAdmin");
    backend.fail("promoteAdmin", { code: "NotGroupAdmin", groupIdHex: neighbours });
    await choose(dani, "Make admin");
    await gate.reached;
    expect(row(dani).textContent).toContain("Admin");
    gate.release();
    await waitFor(() => expect(row(dani).textContent).not.toContain("Admin"));
    expect(toast()).toMatchObject({ title: "Couldn't change admin", style: "error" });
    expect(row(cy).textContent).toContain("Admin");
  });

  it("removes an admin at once, before MDK answers", async () => {
    await show(neighbours);
    await details();
    const gate = backend.hold("demoteAdmin");
    await choose(bo, "Remove as admin");
    await gate.reached;
    expect(row(bo).textContent).not.toContain("Admin");
    gate.release();
    await waitFor(() => expect(toast()?.title).toBe("Admin removed"));
    expect(row(bo).textContent).not.toContain("Admin");
  });

  it("removes a member after asking", async () => {
    await show(neighbours);
    await details();
    await choose(dani, "Remove from group");
    const dialog = await screen.findByTestId("remove-confirm");
    expect(dialog.textContent).toContain("They'll stop receiving new messages in this group.");
    fireEvent.click(within(dialog).getByText("Cancel"));
    expect(screen.getByTestId(`member-${dani.accountIdHex}`)).toBeTruthy();
    await choose(dani, "Remove from group");
    fireEvent.click(within(await screen.findByTestId("remove-confirm")).getByText("Remove from group"));
    await waitFor(() => expect(screen.queryByTestId(`member-${dani.accountIdHex}`)).toBeNull());
    expect(toast()?.title).toBe("Member removed");
    expect(count()).toBe("3 members");
  });

  it("says why a change was refused, in the details and a toast", async () => {
    await show(neighbours);
    await details();
    backend.fail("removeMembers", { code: "WouldRemoveLastAdmin", groupIdHex: neighbours });
    await choose(bo, "Remove from group");
    fireEvent.click(within(await screen.findByTestId("remove-confirm")).getByText("Remove from group"));
    const error = await screen.findByTestId("group-details-error");
    expect(error.textContent).toBe("Make another member an admin before removing the last admin.");
    expect(toast()).toMatchObject({ title: "Couldn't remove member", style: "error" });
    expect(row(bo)).toBeTruthy();
  });

  it("asks when the group may be behind, and acknowledges before trying again", async () => {
    await show(neighbours);
    await details();
    let acknowledged = 0;
    const acknowledge = backend.commands.acknowledgeGroupCatchingUp;
    backend.commands.acknowledgeGroupCatchingUp = async (...args) => {
      acknowledged += 1;
      return acknowledge(...args);
    };
    backend.fail("promoteAdmin", { code: "GroupCatchingUp", groupIdHex: neighbours } as never);
    await choose(cy, "Make admin");
    const prompt = await screen.findByTestId("advisory-prompt");
    expect(prompt.textContent).toContain("This chat may be out of date");
    fireEvent.click(within(prompt).getByText("Continue anyway"));
    await waitFor(() => expect(row(cy).textContent).toContain("Admin"));
    expect(acknowledged).toBe(1);
  });

  it("changes nothing when the user waits", async () => {
    await show(neighbours);
    await details();
    backend.fail("promoteAdmin", { code: "GroupCommitUndelivered", groupIdHex: neighbours } as never);
    await choose(cy, "Make admin");
    fireEvent.click(within(await screen.findByTestId("advisory-prompt")).getByText("Wait"));
    const note = await screen.findByTestId("group-details-error");
    expect(note.textContent).toBe("Group not changed. Try again once the last change has reached every server.");
    expect(row(cy).textContent).not.toContain("Admin");
    expect(toast()?.style).not.toBe("error");
  });

  it("finds members by name when there are many, and shows six until See all", async () => {
    const many = Array.from({ length: 8 }, (_, index) => {
      const id = (index + 1).toString(16).padStart(64, "a");
      return {
        memberIdHex: id,
        account: null,
        local: false,
        isAdmin: false,
        isSelf: false,
        npub: npub(id),
        displayName: `Member ${index + 1}`,
        deviceCount: 1,
      };
    });
    await show(neighbours, {
      snapshot: (real) => async (scopeId, id) => {
        const answer = await real(scopeId, id);
        if (answer.status !== "ok") return answer;
        const { details: read } = answer.data;
        return { status: "ok", data: { ...answer.data, details: { ...read, members: [...read.members, ...many] } } };
      },
    });
    await details();
    const list = () => within(screen.getByTestId("group-members")).getAllByTestId(/^member-[0-9a-f]{64}$/);
    expect(list()).toHaveLength(6);
    fireEvent.click(screen.getByTestId("members-see-all"));
    expect(list()).toHaveLength(12);
    expect(screen.queryByTestId("members-see-all")).toBeNull();
    const search = within(screen.getByTestId("group-members")).getByRole("searchbox", { name: "Search members" });
    fireEvent.change(search, { target: { value: "member 7" } });
    expect(list().map((element) => element.textContent)).toEqual([expect.stringContaining("Member 7")]);
    fireEvent.change(search, { target: { value: "nobody" } });
    expect(screen.getByTestId("members-no-match").textContent).toBe("No members match your search.");
  });
});

describe("stepping down", () => {
  it("is not possible for the only admin", async () => {
    await show(trip);
    await details();
    expect(button("group-details-step-down").disabled).toBe(true);
  });

  it("asks, then leaves the account a member", async () => {
    await show(neighbours);
    await details();
    fireEvent.click(button("group-details-step-down"));
    const dialog = await screen.findByTestId("step-down-confirm");
    expect(dialog.textContent).toContain("another admin will need to restore your admin status");
    fireEvent.click(within(dialog).getByText("Step down"));
    await waitFor(() => expect(screen.queryByTestId("group-details-edit")).toBeNull());
    expect(toast()?.title).toBe("You stepped down as admin");
    expect(row(self).textContent).not.toContain("Admin");
    expect(screen.queryByTestId("group-details-step-down")).toBeNull();
    expect(screen.getByText("Only admins can add or manage members.")).toBeTruthy();
  });

  it("shows the account no longer an admin at once, and an admin again when it fails", async () => {
    await show(neighbours);
    await details();
    const gate = backend.hold("selfDemoteAdmin");
    backend.fail("selfDemoteAdmin", { code: "NotGroupAdmin", groupIdHex: neighbours });
    fireEvent.click(button("group-details-step-down"));
    fireEvent.click(within(await screen.findByTestId("step-down-confirm")).getByText("Step down"));
    await gate.reached;
    expect(row(self).textContent).not.toContain("Admin");
    expect(screen.queryByTestId("group-details-step-down")).toBeNull();
    expect(screen.queryByTestId("group-details-edit")).toBeNull();
    gate.release();
    await waitFor(() => expect(row(self).textContent).toContain("Admin"));
    expect(screen.getByTestId("group-details-step-down")).toBeTruthy();
    expect(screen.getByTestId("group-details-edit")).toBeTruthy();
  });
});

// MDK's can_edit_group (conversation_presentation/capabilities.rs): only an admin who is an active member of a group that
// can be recovered and is not ending. ConversationViewModel.canEditGroup reads it, and GroupDetailsView follows it.
describe("an admin MDK lets change nothing", () => {
  it("whose leave is pending, is offered no Edit, timer, Step Down, adding or member actions", async () => {
    await show(neighbours, {
      prepare: (fake) => fake.setGroupLifecycle(self.accountIdHex, neighbours, { leaveRequestedAtMs: Date.now() }),
    });
    await details();
    expect(row(self).textContent).toContain("Admin");
    expect(screen.queryByTestId("group-details-edit")).toBeNull();
    expect(screen.queryByTestId("group-details-set-image")).toBeNull();
    expect(screen.getByTestId("group-details-timer").tagName).toBe("DIV");
    expect(screen.queryByTestId("group-details-step-down")).toBeNull();
    expect(screen.queryByTestId("group-details-add-members")).toBeNull();
    expect(await offered(bo)).toEqual(["message", "profile"]);
  });

  it("whose group cannot be recovered, though the account is still an admin", async () => {
    await show(neighbours, {
      snapshot: (real) => async (scopeId, groupIdHex) => {
        const answer = await real(scopeId, groupIdHex);
        if (answer.status !== "ok") return answer;
        const { details, managementState } = answer.data;
        // As the back end reads it through MDK's selector: still an admin, nothing to manage.
        return {
          status: "ok",
          data: {
            details: { ...details, group: { ...details.group, unrecoverable: true } },
            managementState: {
              ...managementState,
              isSelfAdmin: true,
              canInvite: false,
              canLeave: false,
              memberActions: managementState.memberActions.map((action) => ({
                ...action,
                canRemove: false,
                canPromote: false,
                canDemote: false,
              })),
            },
          },
        };
      },
    });
    await details();
    expect(screen.queryByTestId("group-details-edit")).toBeNull();
    expect(screen.getByTestId("group-details-timer").tagName).toBe("DIV");
    expect(screen.queryByTestId("group-details-step-down")).toBeNull();
  });
});

describe("a member who is not an admin", () => {
  it("sees the group, and nothing to change", async () => {
    await show(bookClub);
    await details();
    expect(screen.getByTestId("group-details-description").textContent).toBe("One book a month");
    expect(screen.queryByTestId("group-details-edit")).toBeNull();
    expect(screen.getByTestId("group-details-timer").tagName).toBe("DIV");
    expect(screen.getByText("Only admins can add or manage members.")).toBeTruthy();
    expect(await offered(bo)).toEqual(["message", "profile"]);
  });
});

// #985: tapping a member opens a sheet with Message, View profile, Make admin / Remove as admin and Remove from group, in
// place of the "…" menu per row (1.6.7; 5.3.20). What an admin may do is MDK's memberActions, as White Noise offers it.
describe("the member sheet", () => {
  it("replaces the menu per row, and offers what MDK allows in the design's order", async () => {
    await show(neighbours);
    await details();
    expect(screen.queryAllByTestId(/^member-[0-9a-f]{64}-actions$/)).toEqual([]);
    expect(within(screen.getByTestId("group-members")).queryByRole("button", { name: /^Actions for/ })).toBeNull();
    // Cy is a member: an admin may make them one, or remove them.
    expect(await offered(cy)).toEqual(["message", "profile", "promote", "remove"]);
    const sheet = within(screen.getByTestId("member-sheet"));
    // Titled with their name, in the design's words.
    expect(sheet.getByRole("heading").textContent).toBe(row(cy).querySelector(".ui-row-label")?.textContent);
    for (const words of ["Message", "View profile", "Make admin", "Remove from group"]) {
      expect(sheet.getByText(words)).toBeTruthy();
    }
    fireEvent.click(sheet.getAllByRole("button", { name: "Close" })[0] as HTMLElement);
    await waitFor(() => expect(screen.queryByTestId("member-sheet")).toBeNull());
    // Bo is an admin already.
    expect(await offered(bo)).toEqual(["message", "profile", "demote", "remove"]);
    expect(within(screen.getByTestId("member-sheet")).getByText("Remove as admin")).toBeTruthy();
  });

  it("opens the profile from View profile, and closes", async () => {
    await show(neighbours);
    await details();
    fireEvent.click((await memberSheet(cy)).getByTestId("member-sheet-profile"));
    // The shell shows the profile it is asked for (the browser test sees the sheet itself).
    expect(navigation.state().pendingProfile).toBe(cy.npub);
    expect(screen.queryByTestId("member-sheet")).toBeNull();
  });

  it("goes to a chat with the member from Message", async () => {
    await show(neighbours);
    await details();
    fireEvent.click((await memberSheet(dani)).getByTestId("member-sheet-message"));
    await waitFor(() => expect(backend.calls("groupsWithPerson")).toEqual([[expect.any(String), dani.npub]]));
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).not.toBe("Neighbours"));
    expect(screen.queryByTestId("member-sheet")).toBeNull();
    expect(screen.queryByTestId("group-details")).toBeNull();
  });

  it("offers no Message for somebody the account blocked", async () => {
    await show(neighbours);
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
    await unwrap(backend.commands.blockUser(scopeId, cy.accountIdHex));
    await details();
    const sheet = await memberSheet(cy);
    await waitFor(() => expect(sheet.queryByTestId("member-sheet-message")).toBeNull());
    expect(sheet.getByTestId("member-sheet-profile")).toBeTruthy();
  });

  it("allows no second change while one is under way", async () => {
    await show(neighbours);
    await details();
    const gate = backend.hold("promoteAdmin");
    await choose(cy, "Make admin");
    await gate.reached;
    expect(screen.queryByTestId("member-sheet")).toBeNull();
    const sheet = await memberSheet(dani);
    expect((sheet.getByTestId("member-sheet-promote") as HTMLButtonElement).disabled).toBe(true);
    expect((sheet.getByTestId("member-sheet-remove") as HTMLButtonElement).disabled).toBe(true);
    expect((sheet.getByTestId("member-sheet-profile") as HTMLButtonElement).disabled).toBe(false);
    gate.release();
    await waitFor(() => expect((sheet.getByTestId("member-sheet-promote") as HTMLButtonElement).disabled).toBe(false));
  });
});

describe("adding members", () => {
  const eli = fakePeople[4] as MemberRef;
  const sheet = () => within(screen.getByTestId("add-members-sheet"));
  const search = (text: string) => fireEvent.change(sheet().getByTestId("add-members-search"), { target: { value: text } });
  async function openSheet() {
    fireEvent.click(await screen.findByTestId("group-details-add-members"));
    return within(await screen.findByTestId("add-members-sheet"));
  }
  /** Dani is no longer in the group, so that two people can be added. */
  async function withoutDani() {
    await choose(dani, "Remove from group");
    fireEvent.click(within(await screen.findByTestId("remove-confirm")).getByText("Remove from group"));
    await waitFor(() => expect(screen.queryByTestId(`member-${dani.accountIdHex}`)).toBeNull());
  }

  it("is offered to admins only", async () => {
    await show(neighbours);
    await details();
    expect(screen.getByTestId("group-details-add-members").textContent).toBe("Add members");
    cleanup();
    await show(bookClub);
    await details();
    expect(screen.queryByTestId("group-details-add-members")).toBeNull();
  });

  it("is gone once the admin stepped down", async () => {
    await show(neighbours);
    await details();
    expect(screen.getByTestId("group-details-add-members")).toBeTruthy();
    fireEvent.click(button("group-details-step-down"));
    fireEvent.click(within(await screen.findByTestId("step-down-confirm")).getByText("Step down"));
    await waitFor(() => expect(screen.queryByTestId("group-details-add-members")).toBeNull());
  });

  it("offers neither the members nor oneself, and says why when they are named", async () => {
    await show(neighbours);
    await details();
    await withoutDani();
    const picker = await openSheet();
    expect(picker.getByText("Add members")).toBeTruthy();
    expect(picker.getByText("0 selected")).toBeTruthy();
    // Dani was in the group, and is in the list of people now; who is in it still is not.
    await picker.findByTestId(`person-${dani.accountIdHex}`);
    for (const member of [self, bo, cy]) expect(picker.queryByTestId(`person-${member.accountIdHex}`)).toBeNull();
    search(bo.npub);
    expect((await picker.findByTestId("people-excluded")).textContent).toBe("That profile is already in this group.");
    search(self.npub);
    await waitFor(() =>
      expect(picker.getByTestId("people-excluded").textContent).toBe("You can't add yourself to a chat."),
    );
    expect(button("add-members-invite").disabled).toBe(true);
  });

  it("adds the people chosen, and says so", async () => {
    await show(neighbours, { prepare: (fake) => fake.setMemberStatus(eli.accountIdHex, "selected") });
    await details();
    await withoutDani();
    const picker = await openSheet();
    fireEvent.click(await picker.findByTestId(`person-${dani.accountIdHex}`));
    // Named by a key: chosen at once.
    search(eli.npub);
    await picker.findByTestId(`chosen-${eli.accountIdHex}`);
    expect(picker.getByText("2 selected")).toBeTruthy();
    const gate = backend.hold("inviteMembers");
    fireEvent.click(button("add-members-invite"));
    await gate.reached;
    // While it is sent, the sheet stays and says so.
    expect(button("add-members-invite").textContent).toBe("Inviting…");
    expect(button("add-members-invite").getAttribute("aria-busy")).toBe("true");
    expect(toast()).toMatchObject({ title: "Inviting members…", message: "Publishing group update." });
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("add-members-sheet")).toBeTruthy();
    gate.release();
    await waitFor(() => expect(screen.queryByTestId("add-members-sheet")).toBeNull());
    expect(toast()).toMatchObject({ title: "Invited 2 members", style: "success" });
    expect(row(dani)).toBeTruthy();
    expect(row(eli)).toBeTruthy();
    expect(count()).toBe("5 members");
    const [call] = backend.calls("inviteMembers");
    // Who was named by a key goes as the resolution answered.
    expect(call?.slice(1)).toEqual([neighbours, [dani.npub, eli.memberRef], []]);
  });

  it("goes ahead without who has no key package, and names them", async () => {
    await show(neighbours, {
      prepare: (fake) => {
        fake.setMemberStatus(eli.accountIdHex, "selected");
        fake.setMemberStatus(dani.accountIdHex, "missingKeyPackage");
      },
    });
    await details();
    await withoutDani();
    const picker = await openSheet();
    fireEvent.click(await picker.findByTestId(`person-${dani.accountIdHex}`));
    search(eli.npub);
    await picker.findByTestId(`chosen-${eli.accountIdHex}`);
    fireEvent.click(button("add-members-invite"));
    await waitFor(() => expect(screen.queryByTestId("add-members-sheet")).toBeNull());
    expect(toast()).toMatchObject({
      title: "Couldn't add this person",
      message: "Dani Roe can't get messages in peoples.chat yet. Ask them to open the app, or invite them.",
      style: "warning",
    });
    expect(row(eli)).toBeTruthy();
    expect(screen.queryByTestId(`member-${dani.accountIdHex}`)).toBeNull();
  });

  it("stays open and names them when nobody could be added", async () => {
    await show(neighbours, { prepare: (fake) => fake.setMemberStatus(dani.accountIdHex, "obsoleteKeyPackage") });
    await details();
    await withoutDani();
    const picker = await openSheet();
    fireEvent.click(await picker.findByTestId(`person-${dani.accountIdHex}`));
    fireEvent.click(button("add-members-invite"));
    const error = await picker.findByTestId("add-members-error");
    expect(error.textContent).toBe("Dani Roe needs to update their app before they can be invited.");
    expect(toast()).toMatchObject({ title: "Invite failed", style: "error" });
    expect(count()).toBe("3 members");
    // Nothing is published again by itself; the choice stays for another try.
    expect(picker.getByTestId(`chosen-${dani.accountIdHex}`)).toBeTruthy();
    expect(button("add-members-invite").disabled).toBe(false);
  });

  it("says of who was chosen by a pasted key alone that they can't get messages yet (5.2.8)", async () => {
    // Eli has published no key package, and the app knows no name for them.
    await show(neighbours);
    await details();
    const picker = await openSheet();
    search(eli.npub);
    await picker.findByTestId(`chosen-${eli.accountIdHex}`);
    fireEvent.click(button("add-members-invite"));
    expect((await picker.findByTestId("add-members-error")).textContent).toBe(
      "This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them.",
    );
  });

  it("says why an invite was refused, in the sheet", async () => {
    await show(neighbours);
    await details();
    const picker = await openSheet();
    search(eli.npub);
    await picker.findByTestId(`chosen-${eli.accountIdHex}`);
    backend.fail("inviteMembers", { code: "NotGroupAdmin", groupIdHex: neighbours });
    fireEvent.click(button("add-members-invite"));
    expect((await picker.findByTestId("add-members-error")).textContent).toBe("Only admins can manage group members.");
    expect(toast()).toMatchObject({ title: "Invite failed", message: "Only admins can manage group members." });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("add-members-sheet")).toBeNull());
  });

  it("asks first when the group may be behind, with the words for an invite", async () => {
    await show(neighbours, { prepare: (fake) => fake.setMemberStatus(eli.accountIdHex, "selected") });
    await details();
    const picker = await openSheet();
    search(eli.npub);
    await picker.findByTestId(`chosen-${eli.accountIdHex}`);
    backend.fail("inviteMembers", { code: "GroupCatchingUp", groupIdHex: neighbours } as never);
    fireEvent.click(button("add-members-invite"));
    const prompt = await screen.findByTestId("advisory-prompt");
    expect(prompt.textContent).toContain("Inviting now could split the group");
    fireEvent.click(within(prompt).getByText("Continue anyway"));
    await waitFor(() => expect(screen.queryByTestId("add-members-sheet")).toBeNull());
    expect(row(eli)).toBeTruthy();
  });
});

describe("editing", () => {
  it("renames and describes the group", async () => {
    await show(neighbours);
    await details();
    // The pencil in the header (5.3.19).
    expect(button("group-details-edit").getAttribute("aria-label")).toBe("Edit group info");
    fireEvent.click(button("group-details-edit"));
    const sheet = await screen.findByTestId("edit-group-sheet");
    const name = within(sheet).getByLabelText("Group name");
    expect(button("edit-group-save").disabled).toBe(true);
    fireEvent.change(name, { target: { value: "   " } });
    expect(button("edit-group-save").disabled).toBe(true);
    fireEvent.change(name, { target: { value: "Neighbours at 12" } });
    fireEvent.change(within(sheet).getByLabelText("Description"), { target: { value: "The lift, the bins, the party" } });
    fireEvent.click(button("edit-group-save"));
    await waitFor(() => expect(screen.queryByTestId("edit-group-sheet")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("group-details-name").textContent).toBe("Neighbours at 12"));
    expect(screen.getByTestId("group-details-description").textContent).toBe("The lift, the bins, the party");
    expect(toast()?.title).toBe("Group info updated");
  });

  it("keeps the sheet open with the reason when saving fails", async () => {
    await show(neighbours);
    await details();
    backend.fail("updateGroupProfile", { code: "NotGroupAdmin", groupIdHex: neighbours });
    fireEvent.click(button("group-details-edit"));
    const sheet = await screen.findByTestId("edit-group-sheet");
    fireEvent.change(within(sheet).getByLabelText("Group name"), { target: { value: "Street" } });
    fireEvent.click(button("edit-group-save"));
    const error = await screen.findByTestId("edit-group-error");
    expect(error.textContent).toBe("Only admins can manage group members.");
    expect(screen.getByTestId("edit-group-sheet")).toBeTruthy();
  });
});

describe("the picture", () => {
  const photo = { data: "BAUG", mediaType: "image/jpeg", dim: "512x512" };

  /** The fake's group has `picture` too, until it is cleared. */
  const withPicture = (picture: { imageHashHex?: string | null; avatarUrl?: string | null }) => (fake: FakeBackend) => {
    let kept = { ...picture };
    const { groupConversationSnapshot, clearGroupImage, updateGroupAvatarUrl } = fake.commands;
    fake.commands.groupConversationSnapshot = async (scopeId, id) => {
      const answer = await groupConversationSnapshot(scopeId, id);
      if (answer.status !== "ok") return answer;
      const { details: read } = answer.data;
      return { status: "ok", data: { ...answer.data, details: { ...read, group: { ...read.group, ...kept } } } };
    };
    fake.commands.clearGroupImage = async (...args) => {
      const answer = await clearGroupImage(...args);
      if (answer.status === "ok") kept = { ...kept, imageHashHex: null };
      return answer;
    };
    fake.commands.updateGroupAvatarUrl = async (...args) => {
      const answer = await updateGroupAvatarUrl(...args);
      if (answer.status === "ok") kept = { ...kept, avatarUrl: null };
      return answer;
    };
  };

  async function edit() {
    fireEvent.click(button("group-details-edit"));
    return screen.findByTestId("edit-group-sheet");
  }

  /** Chooses a photo through the sheet's camera control, as the crop editor gives it back. */
  async function choosePhoto(sheet: HTMLElement) {
    const source = { url: "", width: 10, height: 10, image: document.createElement("canvas"), release: () => {} };
    vi.spyOn(browserPhotos, "open").mockResolvedValue(source);
    vi.spyOn(browserPhotos, "crop").mockResolvedValue(photo);
    expect(within(sheet).getByTestId("photo").getAttribute("aria-label")).toMatch(/photo/i);
    fireEvent.change(within(sheet).getByTestId("photo-file"), {
      target: { files: [new File(["x"], "x.png", { type: "image/png" })] },
    });
    fireEvent.click(await screen.findByTestId("crop-done"));
    await waitFor(() => expect(screen.queryByTestId("crop")).toBeNull());
  }

  const saved = () => waitFor(() => expect(screen.queryByTestId("edit-group-sheet")).toBeNull());

  it("replaces the picture with the one chosen in the sheet", async () => {
    await show(neighbours);
    await details();
    expect(screen.getByTestId("group-details-set-image")).toBeTruthy();
    const sheet = await edit();
    await choosePhoto(sheet);
    fireEvent.click(button("edit-group-save"));
    await saved();
    // The picture is shown in place of the button that asks for one.
    await waitFor(() => expect(screen.queryByTestId("group-details-set-image")).toBeNull());
    expect(backend.calls("updateGroupImage")).toEqual([[expect.any(String), neighbours, photo.data, photo.mediaType]]);
    expect(backend.calls("updateGroupProfile")).toEqual([]);
    expect(backend.calls("updateGroupAvatarUrl")).toEqual([]);
    await waitFor(() => expect(toast()?.title).toBe("Group image updated"));
    expect(toast()?.message).toBe("Published 1 update.");
  });

  it("removes the picture of a group that has one", async () => {
    await show(neighbours, { prepare: withPicture({ imageHashHex: "2".repeat(64) }) });
    await details();
    const sheet = await edit();
    fireEvent.click(within(sheet).getByTestId("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove photo" }));
    fireEvent.click(button("edit-group-save"));
    await saved();
    expect(backend.calls("clearGroupImage")).toEqual([[expect.any(String), neighbours]]);
    expect(backend.calls("updateGroupImage")).toEqual([]);
    await waitFor(() => expect(toast()?.title).toBe("Group image removed"));
  });

  it("offers no removal when the group has no picture", async () => {
    await show(neighbours);
    await details();
    const sheet = await edit();
    const control = within(sheet).getByTestId("photo");
    // A button that opens the picker, not the menu with Remove photo in it.
    expect(control.getAttribute("aria-haspopup")).toBe("dialog");
    expect(control.getAttribute("aria-label")).toBe("Choose a photo");
    expect(screen.queryByRole("menuitem", { name: "Remove photo" })).toBeNull();
    expect(button("edit-group-save").disabled).toBe(true);
    expect(backend.calls("clearGroupImage")).toEqual([]);
  });

  it("takes down a legacy picture at an address once the new one is up", async () => {
    const order: string[] = [];
    await show(neighbours, {
      prepare: (fake) => {
        withPicture({ avatarUrl: "https://example.org/old.jpg" })(fake);
        const { updateGroupImage, updateGroupAvatarUrl } = fake.commands;
        fake.commands.updateGroupImage = (...args) => (order.push("image"), updateGroupImage(...args));
        fake.commands.updateGroupAvatarUrl = (...args) => (order.push("address"), updateGroupAvatarUrl(...args));
      },
    });
    await details();
    const sheet = await edit();
    await choosePhoto(sheet);
    fireEvent.click(button("edit-group-save"));
    await saved();
    expect(backend.calls("updateGroupAvatarUrl")).toEqual([[expect.any(String), neighbours, null, null, null]]);
    expect(order).toEqual(["image", "address"]);
    await waitFor(() => expect(toast()?.title).toBe("Group image updated"));
  });

  it("does not upload again when only taking down the legacy address failed", async () => {
    await show(neighbours, { prepare: withPicture({ avatarUrl: "https://example.org/old.jpg" }) });
    await details();
    backend.fail("updateGroupAvatarUrl", { code: "NotGroupAdmin", groupIdHex: neighbours });
    const sheet = await edit();
    await choosePhoto(sheet);
    fireEvent.click(button("edit-group-save"));
    expect((await screen.findByTestId("edit-group-error")).textContent).toBe("Only admins can manage group members.");
    expect(backend.calls("updateGroupImage")).toHaveLength(1);
    fireEvent.click(button("edit-group-save"));
    await saved();
    expect(backend.calls("updateGroupImage")).toHaveLength(1);
    expect(backend.calls("updateGroupAvatarUrl")).toHaveLength(2);
  });

  it("keeps the sheet open when the name was saved and the picture was not", async () => {
    await show(neighbours);
    await details();
    backend.fail("updateGroupImage", { code: "NotGroupAdmin", groupIdHex: neighbours });
    const sheet = await edit();
    fireEvent.change(within(sheet).getByLabelText("Group name"), { target: { value: "Street" } });
    await choosePhoto(sheet);
    fireEvent.click(button("edit-group-save"));
    const error = await screen.findByTestId("edit-group-error");
    expect(error.textContent).toBe("Name and description saved. Only admins can manage group members.");
    expect(screen.getByTestId("edit-group-sheet")).toBeTruthy();
    expect(toast()).toMatchObject({ title: "Couldn't update group image", style: "error" });
    await waitFor(() => expect(screen.getByTestId("group-details-name").textContent).toBe("Street"));
  });
});

describe("the timer", () => {
  it("asks before turning it on, then sets it", async () => {
    await show(neighbours);
    await details();
    expect(screen.getByTestId("group-details-timer").textContent).toContain("Off");
    fireEvent.click(button("group-details-timer"));
    const sheet = await screen.findByTestId("timer-sheet");
    expect(screen.getByTestId("timer-hint").textContent).toBe("Messages are kept until you delete them.");
    expect(button("timer-save").disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole("radio", { name: "1 hour" }));
    expect(screen.getByTestId("timer-hint").textContent).toBe("Messages are deleted for everyone after the selected time.");
    fireEvent.click(button("timer-save"));
    const confirm = await screen.findByTestId("prune-confirm");
    expect(confirm.textContent).toContain("Everything older than 1 hour will be deleted immediately.");
    fireEvent.click(within(confirm).getByText("Set timer"));
    await waitFor(() => expect(screen.queryByTestId("timer-sheet")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("group-details-timer").textContent).toContain("1 hour"));
    expect(toast()?.title).toBe("Disappearing messages updated");
  });

  it("opens the chat's window again once it is set, as MDK pruned at once without telling it, and not when it failed", async () => {
    await show(neighbours, {
      prepare: (fake) => fake.fail("updateMessageRetention", { code: "Runtime", details: "down" } as never),
    });
    await details();
    const windows = () => backend.calls("openConversationWindow").filter(([, group]) => group === neighbours).length;
    await waitFor(() => expect(windows()).toBeGreaterThan(0));
    const setHour = async () => {
      fireEvent.click(button("group-details-timer"));
      fireEvent.click(within(await screen.findByTestId("timer-sheet")).getByRole("radio", { name: "1 hour" }));
      fireEvent.click(button("timer-save"));
      fireEvent.click(within(await screen.findByTestId("prune-confirm")).getByText("Set timer"));
    };
    const before = windows();
    await setHour();
    await waitFor(() => expect(backend.calls("updateMessageRetention")).toHaveLength(1));
    await waitFor(() => expect(toast()?.title).toBe("Couldn't update disappearing messages"));
    expect(windows()).toBe(before);
    if (screen.queryByTestId("timer-sheet")) fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("timer-sheet")).toBeNull());
    await setHour();
    await waitFor(() => expect(screen.getByTestId("group-details-timer").textContent).toContain("1 hour"));
    expect(windows()).toBe(before + 1);
    expect(backend.calls("openConversationWindow").at(-1)?.[2]).toEqual({ type: "latest" });
  });

  it("takes a custom time within its bounds, and a longer one without asking", async () => {
    await show(neighbours);
    await details();
    fireEvent.click(button("group-details-timer"));
    const sheet = await screen.findByTestId("timer-sheet");
    fireEvent.click(within(sheet).getByRole("radio", { name: "Custom" }));
    const value = within(sheet).getByLabelText("Duration");
    fireEvent.change(value, { target: { value: "10" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Seconds" }));
    expect(sheet.textContent).toContain("Enter a duration between 30 seconds and 365 days.");
    expect(button("timer-save").disabled).toBe(true);
    fireEvent.click(within(sheet).getByRole("button", { name: "Weeks" }));
    fireEvent.change(value, { target: { value: "2" } });
    fireEvent.click(button("timer-save"));
    fireEvent.click(within(await screen.findByTestId("prune-confirm")).getByText("Set timer"));
    await waitFor(() => expect(screen.getByTestId("group-details-timer").textContent).toContain("14 days"));
    // Longer: nothing more is deleted, so nothing is asked.
    fireEvent.click(button("group-details-timer"));
    const again = await screen.findByTestId("timer-sheet");
    expect(within(again).getByRole("radio", { name: "Custom" }).getAttribute("aria-checked")).toBe("true");
    expect((within(again).getByLabelText("Duration") as HTMLInputElement).value).toBe("2");
    fireEvent.click(within(again).getByRole("radio", { name: "30 days" }));
    fireEvent.click(button("timer-save"));
    await waitFor(() => expect(screen.getByTestId("group-details-timer").textContent).toContain("30 days"));
    expect(screen.queryByTestId("prune-confirm")).toBeNull();
  });
});

describe("notifications", () => {
  // After whitenoise-ios/whitenoise-iosTests/GroupDetailsViewModelTests.swift (notify mode) and ChatNotificationsView.
  const mode = (name: string) =>
    within(screen.getByTestId("chat-notify-mode")).getByRole("radio", { name }) as HTMLButtonElement;
  const summary = () => screen.getByTestId("chat-notifications").textContent;

  it("offers all messages, only mentions or nothing, and the row says which", async () => {
    await show(trip);
    await details();
    await waitFor(() => expect(summary()).toContain("On"));
    fireEvent.click(button("chat-notifications"));
    const sheet = await screen.findByTestId("chat-notifications-sheet");
    expect(within(sheet).getAllByRole("radio").map((radio) => radio.textContent)).toEqual([
      "All messages",
      "Only mentions",
      "Nothing",
    ]);
    await waitFor(() => expect(mode("All messages").getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(mode("Only mentions"));
    await waitFor(() => expect(mode("Only mentions").getAttribute("aria-checked")).toBe("true"));
    expect(summary()).toContain("Mentions");
    fireEvent.click(mode("Nothing"));
    await waitFor(() => expect(summary()).toContain("Muted"));
    const calls = backend.calls("setChatNotifyMode");
    expect(calls.map((call) => call[2])).toEqual(["mentionsOnly", "nothing"]);
    // "Nothing" is the list's mute: the bell shows there too.
    const settings = await backend.commands.chatNotificationSettings(calls[0]?.[0] ?? "", trip);
    expect(settings.status === "ok" && settings.data.muted).toBe(true);
  });

  it("shows a chat muted from the list as Nothing", async () => {
    await show(neighbours);
    await details();
    await waitFor(() => expect(summary()).toContain("Muted"));
    fireEvent.click(button("chat-notifications"));
    await screen.findByTestId("chat-notifications-sheet");
    await waitFor(() => expect(mode("Nothing").getAttribute("aria-checked")).toBe("true"));
  });

  it("names Mentions in muted chats in the footer only while mentions get through a mute", async () => {
    await show(trip);
    await details();
    fireEvent.click(button("chat-notifications"));
    const footer = await screen.findByTestId("chat-notifications-footer");
    await waitFor(() => expect(footer.textContent).toContain("Mentions in muted chats"));
    cleanup();
    await show(trip, { prepare: (fake) => void fake.commands.setMentionsBreakThroughMute(false) });
    await details();
    fireEvent.click(button("chat-notifications"));
    const without = await screen.findByTestId("chat-notifications-footer");
    await waitFor(() => expect(without.textContent).not.toContain("Mentions in muted chats"));
    expect(without.textContent).toContain("Only mentions");
  });

  it("says when the mode could not be read, offers Retry, and allows no choice until then", async () => {
    let broken = true;
    await show(trip, {
      prepare: (fake) => {
        const real = fake.commands.chatNotifyMode;
        fake.commands.chatNotifyMode = async (...args) =>
          broken ? { status: "error", error: { code: "runtimeUnavailable" } } : real(...args);
      },
    });
    await details();
    await waitFor(() => expect(summary()).toContain("Unavailable"));
    fireEvent.click(button("chat-notifications"));
    await screen.findByTestId("chat-notifications-sheet");
    await waitFor(() =>
      expect(screen.getByTestId("chat-notifications-error").textContent).toContain("Couldn't load notification settings"),
    );
    expect(mode("Nothing").disabled).toBe(true);
    broken = false;
    fireEvent.click(button("chat-notifications-retry"));
    await waitFor(() => expect(screen.queryByTestId("chat-notifications-error")).toBeNull());
    expect(mode("Nothing").disabled).toBe(false);
  });

  it("says when the mode could not be changed, and keeps the one in force", async () => {
    await show(trip, { prepare: (fake) => fake.fail("setChatNotifyMode", { code: "preferencesUnwritable" } as never) });
    await details();
    fireEvent.click(button("chat-notifications"));
    await screen.findByTestId("chat-notifications-sheet");
    await waitFor(() => expect(mode("Only mentions").disabled).toBe(false));
    fireEvent.click(mode("Only mentions"));
    await waitFor(() => expect(toast()?.title).toBe("Couldn't update notifications"));
    expect(mode("All messages").getAttribute("aria-checked")).toBe("true");
  });
});

// #984: the design's shape (1.6.7, 2.1.3; 5.2.25, 5.3.19).
describe("in the design's shape", () => {
  /** The elements of these test ids, in the order the page has them. */
  const order = (ids: string[]) =>
    ids
      .map((id) => screen.getByTestId(id))
      .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
      .map((element) => element.dataset.testid);

  it("has Unmute and Search only, without Voice and Video, while calls are off on this device (#508)", async () => {
    await show(neighbours);
    const page = await details();
    await screen.findByTestId("group-details-mute");
    expect([...page.querySelectorAll(".profile-round")].map((round) => round.textContent)).toEqual(["Unmute", "Search"]);
  });

  it("has, in order, the count, Voice, Video, Mute and Search, the three rows, Add members before the members, Group admin, Advanced, and Leave group last", async () => {
    // Calls are off on a device until turned on in Developer tools (#508).
    setCallsEnabled(true);
    await show(neighbours);
    const page = await details();
    const wanted = [
      "group-details-count",
      "group-details-mute",
      "group-details-search",
      "group-details-timer",
      "group-details-media",
      "chat-notifications",
      "group-details-add-members",
      `member-${self.accountIdHex}`,
      "group-admin",
      "open-reports",
      "group-details-step-down",
      "group-end",
      "group-details-advanced",
      "group-leave",
    ];
    expect(order(wanted)).toEqual(wanted);
    // m-group-details: Voice and Video, a group call (#1013), before Mute and Search.
    expect([...page.querySelectorAll(".profile-round")].map((round) => round.textContent)).toEqual([
      "Voice",
      "Video",
      "Unmute",
      "Search",
    ]);
    expect(screen.getByTestId("group-details-media").textContent).toBe("Media, links and files");
    expect(within(screen.getByTestId("group-admin")).getByRole("heading").textContent).toBe("Group admin");
    expect(screen.getByTestId("open-reports").textContent).toBe("Reports");
    expect(screen.getByTestId("group-details-step-down").textContent).toBe("Stop being an admin");
    expect(screen.getByTestId("group-end").textContent).toBe("End group");
    // One Leave group row, the last row of the page.
    expect(within(page).getAllByText("Leave group")).toHaveLength(1);
    const rows = page.querySelectorAll(".ui-row");
    expect(rows[rows.length - 1]?.getAttribute("data-testid")).toBe("group-leave");
    // Nothing to edit in the page itself, no strip of media, and no Permissions, Group link or Radio rows.
    expect(page.querySelector("[data-testid='group-details-edit']")).toBeNull();
    expect(screen.queryByTestId("group-shared-media")).toBeNull();
    for (const text of [/Permissions/, /Group link/, /Radio/]) expect(within(page).queryByText(text)).toBeNull();
  });

  it("edits from a pencil in the header, for admins only", async () => {
    await show(neighbours);
    await details();
    const pencil = button("group-details-edit");
    expect(pencil.closest("header")).toBeTruthy();
    fireEvent.click(pencil);
    expect(await screen.findByTestId("edit-group-sheet")).toBeTruthy();
    cleanup();
    await show(bookClub);
    await details();
    expect(screen.queryByTestId("group-details-edit")).toBeNull();
  });

  it("mutes for a time from the round button, then unmutes", async () => {
    await show(trip);
    await details();
    fireEvent.click(button("group-details-mute"));
    fireEvent.click(await screen.findByTestId("mute-oneHour"));
    await waitFor(() => expect(backend.calls("setChatMuted")[0]?.[1]).toBe(trip));
    await waitFor(() => expect(button("group-details-mute").textContent).toBe("Unmute"));
    fireEvent.click(button("group-details-mute"));
    await waitFor(() => expect(backend.calls("clearChatMuted")).toEqual([[expect.any(String), trip]]));
    await waitFor(() => expect(button("group-details-mute").textContent).toBe("Mute"));
  });

  it("goes back to the conversation and opens its search from the round button on a phone", async () => {
    await show(neighbours);
    await details();
    fireEvent.click(button("group-details-search"));
    await waitFor(() => expect(screen.queryByTestId("group-details")).toBeNull());
    expect(await screen.findByTestId("conversation-search")).toBeTruthy();
  });

  it("opens Media, links and files, and comes back", async () => {
    await show(neighbours);
    await details();
    fireEvent.click(button("group-details-media"));
    await waitFor(() => expect(screen.queryByTestId("group-details")).toBeNull());
    expect(screen.getByRole("heading", { level: 2, name: "Media, links and files" })).toBeTruthy();
    fireEvent.click(button("details-page-back"));
    expect(await details()).toBeTruthy();
  });

  it("keeps the Group ID behind Advanced", async () => {
    await show(neighbours);
    await details();
    const advanced = button("group-details-advanced");
    expect(advanced.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Group ID")).toBeNull();
    fireEvent.click(advanced);
    expect(advanced.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Group ID")).toBeTruthy();
    fireEvent.click(advanced);
    expect(screen.queryByText("Group ID")).toBeNull();
  });

  it("shows a member who is no admin no Group admin section", async () => {
    await show(bookClub);
    await details();
    expect(screen.queryByTestId("group-admin")).toBeNull();
    expect(screen.queryByTestId("open-reports")).toBeNull();
    expect(screen.getByTestId("group-leave").textContent).toBe("Leave group");
  });

  it("counts the reports that wait in the Reports row", async () => {
    await show(neighbours, { open: false });
    for (let index = 0; index < 3; index++) {
      const messageIdHex = backend.receiveMessage(neighbours, `Message ${index}`);
      backend.receiveReport(neighbours, {
        reportIdHex: index.toString(16).padStart(64, "0"),
        messageIdHex,
        messageAuthor: bo.accountIdHex,
        reporter: cy.accountIdHex,
        reason: "spam",
        explanation: "",
        reportedAt: 1_700_000_000 + index,
        dismissed: index === 0,
      });
    }
    fireEvent.click(await screen.findByTestId("open-group-details"));
    await details();
    await waitFor(() => expect(screen.getByTestId("open-reports").textContent).toBe("Reports2"));
  });

  it("lists every member in the desktop column, without See all", async () => {
    const width = window.innerWidth;
    window.innerWidth = 1280;
    try {
      const many = Array.from({ length: 8 }, (_, index) => {
        const id = (index + 1).toString(16).padStart(64, "b");
        return {
          memberIdHex: id,
          account: null,
          local: false,
          isAdmin: false,
          isSelf: false,
          npub: npub(id),
          displayName: `Member ${index + 1}`,
          deviceCount: 1,
        };
      });
      await show(neighbours, {
        snapshot: (real) => async (scopeId, id) => {
          const answer = await real(scopeId, id);
          if (answer.status !== "ok") return answer;
          const { details: read } = answer.data;
          return { status: "ok", data: { ...answer.data, details: { ...read, members: [...read.members, ...many] } } };
        },
      });
      await details();
      const panel = screen.getByTestId("details");
      expect(panel.dataset.beside).toBe("true");
      expect(within(panel).getByRole("heading", { level: 2, name: "Group details" })).toBeTruthy();
      expect(within(screen.getByTestId("group-members")).getAllByTestId(/^member-[0-9a-f]{64}$/)).toHaveLength(12);
      expect(screen.queryByTestId("members-see-all")).toBeNull();
    } finally {
      window.innerWidth = width;
    }
  });
});
