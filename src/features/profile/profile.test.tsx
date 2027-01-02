// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: ProfileEditViewTests, ProfileEditSaveTests, ProfileFollowTests, ProfileContactActionsTests,
// SharedGroupsLoadStateTests, ShareAndConnectPresentationTests; whitenoise-mac: ContactNicknameEditorTests.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useApp } from "../../app/context";
import type { Navigation } from "../../app/navigation";
import { appScreens } from "../../app/screens";
import type { Commands, MemberRef, UserProfile } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakeAccount, type FakeBackend, fakePeople, ok } from "../../backend/fake";
import { toasts } from "../../ui";
import { SignUpProvider } from "../onboarding/context";
import { browserPhotos } from "../onboarding/photo";
import { createSignUp } from "../onboarding/signUp";
import { CodeToShow } from "./ShareProfile";
import { profileLink } from "./rules";
import { shareProfilePicture } from "./share";

const [self, bo, cleo, dani, eli] = fakePeople as [MemberRef, MemberRef, MemberRef, MemberRef, MemberRef];
const link = profileLink(self.npub);

let backend: FakeBackend;
let navigation: Navigation;
let copied: string[];

function show(overrides: Partial<Commands> = {}, { own = [self], npub = self.npub as string | null } = {}) {
  backend = createFakeBackend(overrides);
  backend.setAccounts(own.map((member) => ({ ...fakeAccount(member.accountIdHex, member.npub, "Emil Dahl"), npub: member === self ? npub : member.npub })));
  const { List } = appScreens.sections.chats;
  const chats = {
    ...appScreens.sections.chats,
    List: function Chats(props: { collapsed: boolean }) {
      navigation = useApp().navigation;
      return <List {...props} />;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={createSignUp({ backend })}>
          <App screens={{ ...appScreens, sections: { ...appScreens.sections, chats } }} />
        </SignUpProvider>
      </BackendProvider>
    </StrictMode>,
  );
}

const shown = (id: string) => screen.findByTestId(id);
const press = async (id: string) => fireEvent.click(await shown(id));
const type = async (id: string, value: string) => fireEvent.change(await shown(id), { target: { value } });
const value = (id: string) => screen.getByTestId<HTMLInputElement>(id).value;
const isDisabled = (id: string) => screen.getByTestId<HTMLButtonElement>(id).disabled;
const absent = (id: string) => waitFor(() => expect(screen.queryByTestId(id)).toBeNull());

async function openPerson(reference: string, ...options: Parameters<typeof show>) {
  show(...options);
  await shown("chats");
  act(() => navigation.presentProfile(reference));
  await shown("profile-sheet");
}

async function openOwn(...options: Parameters<typeof show>) {
  show(...options);
  await press("rail-profile");
  await press("settings-profile");
}

/** The own profile, whose form is always open (5.1.t). */
async function edit(...options: Parameters<typeof show>) {
  await openOwn(...options);
  await shown("edit-name");
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
  copied = [];
  const clipboard = { writeText: async (text: string) => void copied.push(text) };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(navigator, "share");
  vi.restoreAllMocks();
});

describe("somebody's profile", () => {
  it("says who it is, whose address it is, and the whole key to copy", async () => {
    await openPerson(bo.npub);
    expect((await shown("profile-name")).textContent).toBe("Bo Marsh");
    expect((await shown("profile-address")).textContent).toBe("bo@example.com");
    // As chat details (5.1.v, #1059): a checked address, without a Verified mark.
    expect(screen.queryByText("Verified")).toBeNull();
    expect(document.querySelector(".profile-verified")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    await waitFor(() => expect(copied).toEqual([bo.npub]));
    expect(backend.calls("refreshProfile").length).toBeGreaterThan(0);
  });

  it.each(["mismatch", "lookupFailed"] as const)("shows no address after %s, as chat details", async (verification) => {
    const verify = vi.fn(async () => ok(verification));
    await openPerson(bo.npub, { verifyNip05: verify });
    await waitFor(() => expect(verify).toHaveBeenCalled());
    await shown("profile-name");
    expect(screen.queryByTestId("profile-address")).toBeNull();
  });

  it("shows what is fetched in place of what was known, and keeps that when fetching fails", async () => {
    const known = createFakeBackend();
    const answer = await known.commands.personProfile(bo.npub);
    if (answer.status !== "ok" || !answer.data.profile) throw new Error("no profile");
    const { data } = answer;
    // The core names them by what it fetched (`displayName`).
    const profile = { ...data.profile, displayName: "Bo the Second", about: "One\n\n\n\ntwo" } as UserProfile;
    // The core makes what they wrote safe to show (`about`, identity/profile_form_tests.rs).
    const renamed = { ...data, displayName: "Bo the Second", profile, about: "One\n\ntwo" };
    await openPerson(bo.npub, { refreshProfile: async () => ok(renamed) });
    await waitFor(() => expect(screen.getByTestId("profile-name").textContent).toBe("Bo the Second"));
    expect(screen.getByTestId("profile-about").textContent).toBe("One\n\ntwo");
    cleanup();
    await openPerson(bo.npub, { refreshProfile: async () => ({ status: "error", error: { code: "NoUsableRelay" } }) as never });
    expect((await shown("profile-name")).textContent).toBe("Bo Marsh");
    expect(screen.queryByTestId("profile-about")).toBeNull();
  });

  it("is called by the short key without a name", async () => {
    await openPerson(eli.npub);
    expect((await shown("profile-name")).textContent).toMatch(/^npub1.{3}….{6}$/);
  });

  it("cannot be read from a code that names nobody", async () => {
    await openPerson("npub1nobody");
    expect(await screen.findByText("Couldn't read this profile code.")).toBeTruthy();
    expect(screen.queryByTestId("profile-message")).toBeNull();
  });

  it("offers Retry when it cannot be loaded", async () => {
    let fails = true;
    const real = createFakeBackend();
    await openPerson(bo.npub, {
      personProfile: async (ref) =>
        fails ? { status: "error", error: { code: "StorageBusy", details: "x" } } : real.commands.personProfile(ref),
    });
    await shown("error-state");
    fails = false;
    await press("retry");
    expect((await shown("profile-name")).textContent).toBe("Bo Marsh");
  });

  it("of oneself has nothing to do", async () => {
    await openPerson(self.npub);
    await shown("profile-name");
    for (const id of ["profile-message", "nickname", "follow", "groups", "add-to-group"]) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("maximizes the avatar as a circle without zooming", async () => {
    await openPerson(bo.npub);
    await press("view-photo");
    await shown("photo-viewer-picture");
    expect(screen.queryByTestId("photo-viewer-zoom")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await absent("photo-viewer");
    expect(screen.getByTestId("profile-sheet")).toBeTruthy();
  });

  it("leads to the chat, whose title then opens the chat's details and not this sheet", async () => {
    // Bo is the fake's "Ana", a chat of two.
    await openPerson(bo.npub);
    await press("profile-message");
    // There are chats of two with the person: which one is the user's choice.
    const chooser = await shown("conversation-chooser");
    fireEvent.click(within(chooser).getAllByTestId(/^choice-/)[0] as HTMLElement);
    await absent("profile-sheet");
    await shown("chat-title");
    await press("open-details");
    await shown("chat-details");
    expect(screen.queryByTestId("profile-sheet")).toBeNull();
  });

  it("starts a chat where there is none, and says why when it cannot", async () => {
    await openPerson(dani.npub, { groupsWithPerson: async () => ok({ shared: [], addable: [], conversations: [], directChatGroupIdHex: null }) });
    act(() => backend.setMemberStatus(dani.accountIdHex, "missingKeyPackage"));
    await press("profile-message");
    await shown("start-prompt-invite");
    act(() => backend.setMemberStatus(dani.accountIdHex, "selected"));
    await press("retry-start");
    await absent("profile-sheet");
    await shown("chat-title");
  });

  it("offers the direct chat's notifications, and none without a direct chat", async () => {
    // Bo is the fake's "Ana", a chat of two.
    await openPerson(bo.npub);
    const row = await shown("chat-notifications");
    await waitFor(() => expect(row.textContent).toContain("On"));
    fireEvent.click(row);
    const sheet = await shown("chat-notifications-sheet");
    const nothing = within(sheet).getByRole("radio", { name: "Nothing" }) as HTMLButtonElement;
    await waitFor(() => expect(nothing.disabled).toBe(false));
    fireEvent.click(nothing);
    await waitFor(() => expect(row.textContent).toContain("Muted"));
    const [[, groupIdHex, chosen] = []] = backend.calls("setChatNotifyMode");
    expect(chosen).toBe("nothing");
    const groups = await backend.commands.groupsWithPerson(backend.calls("setChatNotifyMode")[0]?.[0] ?? "", bo.memberRef);
    expect(groups.status === "ok" && groups.data.directChatGroupIdHex).toBe(groupIdHex);
    cleanup();

    await openPerson(dani.npub, { groupsWithPerson: async () => ok({ shared: [], addable: [], conversations: [], directChatGroupIdHex: null }) });
    await shown("follow");
    expect(screen.queryByTestId("chat-notifications")).toBeNull();
  });
});

describe("following", () => {
  it("follows and unfollows", async () => {
    await openPerson(bo.npub);
    await waitFor(() => expect(isDisabled("follow")).toBe(false));
    expect(screen.getByTestId("follow").textContent).toBe("Add to contactsOthers can see your contacts.");
    await press("follow");
    await waitFor(() => expect(screen.getByTestId("follow").textContent).toBe("Remove from contactsOthers can see your contacts."));
    await press("follow");
    await waitFor(() => expect(screen.getByTestId("follow").textContent).toBe("Add to contactsOthers can see your contacts."));
    expect(backend.calls("followUser")).toHaveLength(1);
    expect(backend.calls("unfollowUser")).toHaveLength(1);
  });

  it("is published once for two presses, and says when it failed", async () => {
    let finish = () => {};
    await openPerson(bo.npub, {
      followUser: () =>
        new Promise((resolve) => {
          finish = () => resolve({ status: "error", error: { code: "FollowListUnavailable" } } as never);
        }),
    });
    await waitFor(() => expect(isDisabled("follow")).toBe(false));
    await press("follow");
    await press("follow");
    expect(backend.calls("followUser")).toHaveLength(1);
    await act(async () => finish());
    expect((await shown("toast")).textContent).toContain("Couldn't update follow status");
    expect(screen.getByTestId("follow").textContent).toBe("Add to contactsOthers can see your contacts.");
  });

  it("can be looked up again", async () => {
    let fails = true;
    await openPerson(bo.npub, {
      isFollowing: async () => (fails ? { status: "error", error: { code: "StorageBusy", details: "" } } : ok(true)),
    });
    await waitFor(() => expect(screen.getByTestId("follow").textContent).toBe("Couldn't load follow status. Retry."));
    fails = false;
    await press("follow");
    await waitFor(() => expect(screen.getByTestId("follow").textContent).toBe("Remove from contactsOthers can see your contacts."));
  });

  it("and a nickname are not for one of this device's own accounts", async () => {
    await openPerson(bo.npub, {}, { own: [self, bo] });
    await shown("profile-message");
    expect(isDisabled("follow")).toBe(true);
    expect(isDisabled("nickname")).toBe(true);
    expect(backend.calls("isFollowing")).toEqual([]);
  });
});

describe("a nickname", () => {
  it("is set, shown everywhere, and removed", async () => {
    await openPerson(bo.npub);
    await press("nickname");
    expect(screen.getByRole("dialog", { name: "Set nickname" })).toBeTruthy();
    expect(screen.queryByTestId("nickname-remove")).toBeNull();
    expect(isDisabled("nickname-save")).toBe(true);
    await type("nickname-field", "   ");
    expect(isDisabled("nickname-save")).toBe(true);
    await type("nickname-field", " Bestie ");
    await press("nickname-save");
    await absent("nickname-editor");
    expect(screen.getByTestId("profile-name").textContent).toBe("Bestie");
    expect(screen.getByText("Name from profile: Bo Marsh")).toBeTruthy();
    expect(screen.getByTestId("nickname").textContent).toContain("Bestie");
    expect(backend.calls("publishUserProfile")).toEqual([]);
    // The chat with them, which is in the list behind.
    expect(screen.getByTestId("chats").textContent).toContain("Bestie");

    await press("nickname");
    expect(screen.getByRole("dialog", { name: "Edit nickname" })).toBeTruthy();
    expect(value("nickname-field")).toBe("Bestie");
    expect(isDisabled("nickname-save")).toBe(true);
    await press("nickname-remove");
    // Shown when the core has it.
    await waitFor(() => expect(screen.getByTestId("profile-name").textContent).toBe("Bo Marsh"));
    expect(screen.getByTestId("chats").textContent).not.toContain("Bestie");
    expect(backend.calls("setNickname")).toEqual([
      [self.accountIdHex, bo.accountIdHex, " Bestie "],
      [self.accountIdHex, bo.accountIdHex, ""],
    ]);
  });

  it("finds the person in the picker", async () => {
    localStorage.setItem("contacts.nicknamesByContactKey", JSON.stringify({ [`${self.accountIdHex}:${cleo.accountIdHex}`]: "Captain" }));
    show();
    await press("new-chat");
    await type("people-search", "capt");
    expect((await shown(`person-${cleo.accountIdHex}`)).textContent).toContain("Captain");
  });

  it("goes when its account is deleted", async () => {
    const key = "contacts.nicknamesByContactKey";
    localStorage.setItem(key, JSON.stringify({ [`${self.accountIdHex}:${cleo.accountIdHex}`]: "Captain" }));
    show({}, { own: [self, bo] });
    await press("rail-profile");
    // On Advanced, the home's last row (#530).
    await press("settings-advanced");
    await press("delete-profile");
    await type("confirm-name", "Emil Dahl");
    await press("leave-confirm");
    await shown("profile-selection");
    expect(localStorage.getItem(key)).toBeNull();
  });
});

describe("groups", () => {
  it("in common are listed and open", async () => {
    await openPerson(bo.npub);
    await waitFor(() => expect(screen.getByTestId("groups").textContent).toMatch(/\d+ groups? in common/));
    await press("groups");
    const sheet = await shown("groups-sheet");
    fireEvent.click(within(sheet).getAllByTestId(/^group-/)[0] as HTMLElement);
    await absent("profile-sheet");
    await shown("chat-title");
  });

  it("are none, or can be read again", async () => {
    const none = { shared: [], addable: [], conversations: [], directChatGroupIdHex: null };
    let fails = true;
    await openPerson(bo.npub, {
      groupsWithPerson: async () => (fails ? { status: "error", error: { code: "StorageBusy", details: "" } } : ok(none)),
    });
    await waitFor(() => expect(screen.getByTestId("groups").textContent).toContain("Couldn't load groups"));
    fails = false;
    await press("groups");
    await waitFor(() => expect(screen.getByTestId("groups").textContent).toBe("Groups in commonNone"));
    await press("add-to-group");
    expect(await screen.findByText("No available groups")).toBeTruthy();
  });

  const addable = { groupIdHex: "0".repeat(31) + "1", title: "Weekend trip", avatarUrl: null, imageHashHex: null, memberCount: 4, isDirectMessage: false };
  const withGroup = async () => ok({ shared: [], addable: [addable], conversations: [], directChatGroupIdHex: null });

  it("take the person in, once", async () => {
    const invite = { summary: {}, memberOutcomes: [] };
    await openPerson(eli.npub, { groupsWithPerson: withGroup, inviteMembers: async () => ok({ invite }) as never });
    await press("add-to-group");
    await press(`group-${addable.groupIdHex}`);
    await absent("add-to-group-sheet");
    expect((await shown("toast")).textContent).toContain("Added to group");
    const calls = backend.calls("inviteMembers");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(1)).toEqual([addable.groupIdHex, [eli.accountIdHex], []]);
  });

  // As the group's outcome presentation of iOS says it (GroupsInCommonSection.swift, GroupMemberOutcomePresentation.swift).
  // Eli has published no name: the sentences without one.
  it.each([
    ["obsoleteKeyPackage", "This user needs to update their app before they can be invited."],
    ["incompatibleKeyPackage", "This user needs to update their app before they can be invited."],
    // 5.2.8 in place of the key package and relay errors.
    ["missingKeyPackage", "This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them."],
    ["invalidKeyPackage", "This person can't get messages in peoples.chat yet. Ask them to open the app, or invite them."],
    ["incomplete", "Couldn't finish looking this person up. Check your connection and try again."],
  ])("stay as they are when the person cannot be added (%s), and the sheet says why", async (status, message) => {
    const invite = { summary: null, memberOutcomes: [{ accountIdHex: eli.accountIdHex, status, selectedDeviceCount: 0 }] };
    await openPerson(eli.npub, { groupsWithPerson: withGroup, inviteMembers: async () => ok({ invite }) as never });
    await press("add-to-group");
    await press(`group-${addable.groupIdHex}`);
    expect((await shown("add-failed")).textContent).toBe(message);
    expect((await shown("toast")).textContent).toContain("Invite failed");
    expect(screen.getByTestId("add-to-group-sheet")).toBeTruthy();
  });

  it("name who has published a name", async () => {
    const invite = { summary: null, memberOutcomes: [{ accountIdHex: bo.accountIdHex, status: "missingKeyPackage", selectedDeviceCount: 0 }] };
    await openPerson(bo.npub, { groupsWithPerson: withGroup, inviteMembers: async () => ok({ invite }) as never });
    await press("add-to-group");
    await press(`group-${addable.groupIdHex}`);
    expect((await shown("add-failed")).textContent).toBe(
      "Bo Marsh can't get messages in peoples.chat yet. Ask them to open the app, or invite them.",
    );
  });

  describe("while the group may be behind (#954)", () => {
    const invite = { summary: {}, memberOutcomes: [] };
    const catchingUp = { code: "GroupCatchingUp", groupIdHex: addable.groupIdHex } as const;
    const overrides = {
      groupsWithPerson: withGroup,
      inviteMembers: async () => ok({ invite }) as never,
      acknowledgeGroupCatchingUp: async () => ok(true),
    };

    async function addWhileCatchingUp() {
      await openPerson(eli.npub, overrides);
      backend.fail("inviteMembers", catchingUp);
      await press("add-to-group");
      await press(`group-${addable.groupIdHex}`);
      const prompt = await shown("advisory-prompt");
      // The strongest wording: an invitation onto a branch that loses no longer works.
      expect(prompt.textContent).toContain("This chat may be out of date");
      expect(prompt.textContent).toContain("leave the people you invite with a request that no longer works");
      return prompt;
    }

    it("asks, acknowledges and invites again after Continue anyway", async () => {
      const prompt = await addWhileCatchingUp();
      fireEvent.click(within(prompt).getByText("Continue anyway"));
      await absent("add-to-group-sheet");
      expect((await shown("toast")).textContent).toContain("Added to group");
      expect(backend.calls("acknowledgeGroupCatchingUp").map((call) => call[1])).toEqual([addable.groupIdHex]);
      expect(backend.calls("inviteMembers")).toHaveLength(2);
    });

    it("adds nobody after Wait, and says so as a note, not an error", async () => {
      const prompt = await addWhileCatchingUp();
      fireEvent.click(within(prompt).getByText("Wait"));
      expect((await shown("add-failed")).textContent).toBe("Group not changed. Try again once this chat has synced.");
      expect(screen.queryByTestId("toast")).toBeNull();
      expect(backend.calls("acknowledgeGroupCatchingUp")).toEqual([]);
      expect(backend.calls("inviteMembers")).toHaveLength(1);
      expect(screen.getByTestId("add-to-group-sheet")).toBeTruthy();
    });

    it("asks no more once the sheet is gone, and changes nothing", async () => {
      await addWhileCatchingUp();
      cleanup();
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(backend.calls("acknowledgeGroupCatchingUp")).toEqual([]);
      expect(backend.calls("inviteMembers")).toHaveLength(1);
    });
  });
});

// ProfileContentView.swift: Message is not offered, Add to Group and Follow are disabled, the rest stays (isBlockedPeer).
describe("somebody blocked", () => {
  it("is offered no chat, no group and no follow, and gets them back when unblocked", async () => {
    await openPerson(bo.npub);
    await waitFor(() => expect(isDisabled("follow")).toBe(false));
    expect(screen.getByTestId("profile-message")).toBeTruthy();
    expect(isDisabled("add-to-group")).toBe(false);
    await waitFor(() => expect(isDisabled("block-toggle")).toBe(false));

    await press("block-toggle");
    await press("block-confirm");
    await absent("profile-message");
    await waitFor(() => expect(isDisabled("follow")).toBe(true));
    expect(isDisabled("add-to-group")).toBe(true);
    expect(isDisabled("nickname")).toBe(false);
    expect(screen.getByTestId("block-toggle").textContent).toBe("Unblock");

    // The groups both are in stay open; only adding to another one is not offered.
    await waitFor(() => expect(screen.getByTestId("groups").textContent).toMatch(/\d+ groups? in common/));
    await press("groups");
    const sheet = await shown("groups-sheet");
    expect(within(sheet).getByTestId<HTMLButtonElement>("add-to-another").disabled).toBe(true);
    expect(within(sheet).getAllByTestId(/^group-/)[0]?.hasAttribute("disabled")).toBe(false);
    fireEvent.click(within(sheet).getByTestId("add-to-another"));
    expect(screen.queryByTestId("add-to-group-sheet")).toBeNull();
    fireEvent.keyDown(sheet, { key: "Escape" });
    await absent("groups-sheet");

    await press("block-toggle");
    await press("unblock-confirm");
    await shown("profile-message");
    await waitFor(() => expect(isDisabled("follow")).toBe(false));
    expect(isDisabled("add-to-group")).toBe(false);
  });

  it("is known from the block list the profile opens with", async () => {
    show();
    await shown("chats");
    act(() => backend.setBlockedUsers([bo.accountIdHex]));
    act(() => navigation.presentProfile(bo.npub));
    await shown("profile-sheet");
    await waitFor(() => expect(screen.getByTestId("block-toggle").textContent).toBe("Unblock"));
    expect(screen.queryByTestId("profile-message")).toBeNull();
    expect(isDisabled("follow")).toBe(true);
    expect(isDisabled("add-to-group")).toBe(true);
  });
});

describe("the own profile", () => {
  it("is edited in place, and offers Save only once something changed (5.1.t)", async () => {
    await edit();
    expect(value("edit-name")).toBe("Ava Lind");
    expect(value("edit-address")).toBe("ava@example.com");
    expect(value("edit-about")).toBe("");
    // No Edit and Done any more: nothing to save yet, and the code card and Sign out are on the same page.
    expect(screen.queryByTestId("edit-profile")).toBeNull();
    expect(screen.queryByTestId("save-profile")).toBeNull();
    expect(screen.queryByTestId("cancel-edit")).toBeNull();
    expect(screen.getByTestId("code-and-link")).toBeTruthy();
    expect(screen.getByTestId("sign-out")).toBeTruthy();
    // The field does not take the focus: opening the page opens no keyboard.
    expect(document.activeElement).not.toBe(screen.getByTestId("edit-name"));
    await type("edit-about", "Aarhus.");
    expect((await shown("save-profile")).textContent).toBe("Save");
    expect(screen.getByTestId("cancel-edit")).toBeTruthy();
    // Typed back to what is published: nothing to save again.
    await type("edit-about", "");
    await absent("save-profile");
    expect(backend.calls("publishUserProfile")).toEqual([]);
  });

  it("is published with what the form does not show, and Save goes once it is", async () => {
    await edit({}, {});
    await type("edit-name", "  Emil   Dahl ");
    await type("edit-about", "Aarhus.");
    await press("save-profile");
    await absent("save-profile");
    expect(value("edit-name")).toBe("Emil Dahl");
    expect(screen.getByText("Profile saved").getAttribute("role")).toBe("status");
    expect(backend.calls("publishUserProfile")).toEqual([
      [
        self.accountIdHex,
        {
          name: "Emil Dahl", displayName: "Emil Dahl", about: "Aarhus.", picture: "https://pictures.example/ava.png",
          banner: null, nip05: "ava@example.com", lud16: null,
        },
      ],
    ]);
    // The Save button that had the focus went: the page keeps it.
    expect(document.activeElement).toBe(screen.getByTestId("own-profile"));
  });

  it("is as it was after Cancel", async () => {
    await edit();
    await type("edit-name", "Other");
    await press("cancel-edit");
    await absent("save-profile");
    expect(value("edit-name")).toBe("Ava Lind");
    expect(backend.calls("publishUserProfile")).toEqual([]);
  });

  it("needs a name", async () => {
    await edit();
    for (const name of ["", "  ", "​"]) {
      await type("edit-name", name);
      expect(isDisabled("save-profile")).toBe(true);
    }
  });

  it("says that an address is wrong when the field is left or the form is sent, until it is right", async () => {
    await edit();
    await type("edit-address", "ava");
    expect(screen.queryByText("Enter an address like name@example.com.")).toBeNull();
    fireEvent.blur(screen.getByTestId("edit-address"));
    // The core checks the form: what it says comes a moment later.
    expect(await screen.findByText("Enter an address like name@example.com.")).toBeTruthy();
    await type("edit-address", "ava@");
    expect(await screen.findByText("Enter an address like name@example.com.")).toBeTruthy();
    await type("edit-address", "ava@example.org");
    await waitFor(() => expect(screen.queryByText("Enter an address like name@example.com.")).toBeNull());
    await type("edit-address", "ava");
    await waitFor(() => expect(isDisabled("save-profile")).toBe(false));
    await press("save-profile");
    expect(await screen.findByText("Enter an address like name@example.com.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId("edit-address"));
    expect(backend.calls("publishUserProfile")).toEqual([]);
  });

  it("keeps what was typed when saving fails, and tries again", async () => {
    let fails = true;
    const real = createFakeBackend();
    await edit({
      publishUserProfile: async (ref, profile) =>
        fails ? { status: "error", error: { code: "StorageBusy", details: "" } } : real.commands.publishUserProfile(ref, profile),
    });
    await type("edit-name", "Emil");
    await press("save-profile");
    expect((await shown("save-failure")).textContent).toContain("Couldn’t save your profile details. Please try again.");
    expect(value("edit-name")).toBe("Emil");
    fails = false;
    await press("confirm");
    await absent("save-profile");
    expect(value("edit-name")).toBe("Emil");
    expect(backend.calls("publishUserProfile")).toHaveLength(2);
  });

  it("offers no second try when the relays refuse its size", async () => {
    await edit({
      publishUserProfile: async () => ({ status: "error", error: { code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" } }),
    });
    await type("edit-about", "Aarhus.");
    await press("save-profile");
    expect((await shown("save-failure")).textContent).toContain("too large");
    expect(screen.queryByTestId("confirm")).toBeNull();
  });

  it("is published once while it is being published", async () => {
    await edit({ publishUserProfile: () => new Promise(() => {}) });
    await type("edit-about", "Aarhus.");
    await press("save-profile");
    await press("save-profile");
    expect(backend.calls("publishUserProfile")).toHaveLength(1);
    expect(isDisabled("cancel-edit")).toBe(true);
  });

  it("is not edited while it could not be read: that would replace it with nothing", async () => {
    let fails = true;
    const real = createFakeBackend();
    await openOwn({
      personProfile: async (ref) =>
        fails ? { status: "error", error: { code: "StorageBusy", details: "" } } : real.commands.personProfile(ref),
    });
    expect((await shown("page-profile")).textContent).toContain("Couldn’t load your profile");
    expect(screen.queryByTestId("edit-name")).toBeNull();
    fails = false;
    await press("retry");
    await shown("edit-name");
  });

  it("can be the first one", async () => {
    const real = createFakeBackend();
    await edit({
      personProfile: async (ref) => {
        const answer = await real.commands.personProfile(ref);
        return answer.status === "ok" ? ok({ ...answer.data, profile: null, pictureUrl: null }) : answer;
      },
    });
    expect(value("edit-name")).toBe("");
    await type("edit-name", "Emil");
    await press("save-profile");
    await waitFor(() => expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ name: "Emil", picture: null }));
  });
});

describe("the own photo", () => {
  const photo = { data: "AAAA", mediaType: "image/jpeg", dim: "1024x1024" };
  const source = { url: "blob:x", width: 100, height: 100, image: document.createElement("canvas"), release: () => {} };

  async function choosePhoto() {
    vi.spyOn(browserPhotos, "open").mockResolvedValue(source);
    vi.spyOn(browserPhotos, "crop").mockResolvedValue(photo);
    fireEvent.change(await shown("photo-file"), { target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] } });
    await press("crop-done");
    await absent("crop");
  }

  it("goes into the form while it is changed, and is published with Save", async () => {
    await edit();
    await type("edit-about", "Aarhus.");
    await choosePhoto();
    await waitFor(() => expect(backend.calls("uploadProfileImage")).toEqual([[self.accountIdHex, "AAAA", "image/jpeg"]]));
    expect(backend.calls("publishUserProfile")).toEqual([]);
    await waitFor(() => expect(isDisabled("save-profile")).toBe(false));
    await press("save-profile");
    await waitFor(() =>
      expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ picture: "https://pictures.example/uploaded.jpg" }),
    );
  });

  it("can be clicked to re-open the uncropped original at the previous zoom and zoom back out", async () => {
    const open = vi.spyOn(browserPhotos, "open").mockResolvedValue(source);
    const crop = vi.spyOn(browserPhotos, "crop").mockResolvedValue(photo);
    const original = new File(["original-uncropped"], "a.jpg", { type: "image/jpeg" });
    await edit();
    fireEvent.change(await shown("photo-file"), { target: { files: [original] } });
    fireEvent.change(await shown("crop-zoom"), { target: { value: "3" } });
    await press("crop-done");
    await absent("crop");
    await waitFor(() => expect(backend.calls("uploadProfileImage")).toHaveLength(1));

    await press("photo-edit");
    await shown("crop");
    // Re-opens with the original uncropped file at the previous zoom, so the user can zoom back out.
    expect(open.mock.calls[1]?.[0]).toBe(original);
    expect(Number(value("crop-zoom"))).toBeCloseTo(3);
    fireEvent.change(await shown("crop-zoom"), { target: { value: "1" } });
    await press("crop-done");
    await absent("crop");
    expect(crop.mock.calls[1]?.[1]).toMatchObject({ zoom: 1 });
    await waitFor(() => expect(backend.calls("uploadProfileImage")).toHaveLength(2));
  });

  it("is asked about first: anybody can see it", async () => {
    await edit();
    const clicked = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(screen.getByTestId("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a photo" }));
    expect((await shown("public-photo")).textContent).toContain("The photo is uploaded to a public service");
    await press("cancel");
    expect(clicked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Choose a photo" }));
    await press("confirm");
    expect(clicked).toHaveBeenCalled();
  });

  it("is removed from a changed form, and comes back with Cancel", async () => {
    await edit();
    await type("edit-about", "Aarhus.");
    fireEvent.click(screen.getByTestId("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove photo" }));
    expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy();
    await press("cancel-edit");
    expect(await screen.findByRole("button", { name: "Change photo" })).toBeTruthy();
    expect(backend.calls("publishUserProfile")).toEqual([]);
  });

  // The core refuses an address from the server that a picture cannot be shown from (`upload_profile_image`).
  it("is uploaded again when the server fails", async () => {
    let first = true;
    await edit({
      uploadProfileImage: async () => {
        const failed = { status: "error", error: { code: "StorageBusy", details: "" } };
        const own = first ? failed : ok("https://pictures.example/b.jpg");
        first = false;
        return own as never;
      },
    });
    await type("edit-about", "Aarhus.");
    await choosePhoto();
    expect((await shown("upload-failure")).textContent).toContain("Couldn’t upload photo");
    await press("confirm");
    await waitFor(() => expect(isDisabled("save-profile")).toBe(false));
    await press("save-profile");
    await waitFor(() => expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ picture: "https://pictures.example/b.jpg" }));
  });

  it("that cannot be shown has to be changed before saving", async () => {
    const real = createFakeBackend();
    await edit({
      personProfile: async (ref) => {
        const answer = await real.commands.personProfile(ref);
        if (answer.status !== "ok" || !answer.data.profile) return answer;
        return ok({ ...answer.data, pictureUrl: null, profile: { ...answer.data.profile, picture: "http://pictures.example/a.png" } });
      },
    });
    await shown("invalid-picture");
    await type("edit-about", "Aarhus.");
    expect(isDisabled("save-profile")).toBe(true);
    fireEvent.click(screen.getByTestId("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove photo" }));
    await waitFor(() => expect(isDisabled("save-profile")).toBe(false));
  });
});

describe("the own photo, changed after the profile was made (#1012)", () => {
  const photo = { data: "AAAA", mediaType: "image/jpeg", dim: "1024x1024" };
  const source = { url: "blob:x", width: 100, height: 100, image: document.createElement("canvas"), release: () => {} };
  const uploaded = "https://pictures.example/uploaded.jpg";

  function onPhone(phone: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query.includes("pointer: coarse"), media: query }));
  }
  afterEach(() => vi.unstubAllGlobals());

  async function fromMenu(row: string) {
    fireEvent.click(await shown("photo"));
    fireEvent.click(await screen.findByRole("menuitem", { name: row }));
  }

  async function cropped(input = "photo-file") {
    vi.spyOn(browserPhotos, "open").mockResolvedValue(source);
    vi.spyOn(browserPhotos, "crop").mockResolvedValue(photo);
    fireEvent.change(await shown(input), { target: { files: [new File(["x"], "a.jpg", { type: "image/jpeg" })] } });
    await press("crop-done");
    await absent("crop");
  }

  it("has the photo button on the unchanged form, and a chosen photo is uploaded and published at once", async () => {
    onPhone(false);
    await edit();
    const clicked = vi.spyOn(HTMLInputElement.prototype, "click");
    await fromMenu("Choose a photo");
    expect((await shown("public-photo")).textContent).toContain("The photo is uploaded to a public service");
    await press("confirm");
    expect(clicked.mock.contexts).toEqual([screen.getByTestId("photo-file")]);
    await cropped();
    await waitFor(() => expect(backend.calls("uploadProfileImage")).toEqual([[self.accountIdHex, "AAAA", "image/jpeg"]]));
    await waitFor(() =>
      expect(backend.calls("publishUserProfile")).toEqual([
        [
          self.accountIdHex,
          {
            name: "Ava Lind", displayName: "Ava Lind", about: null, picture: uploaded,
            banner: null, nip05: "ava@example.com", lud16: null,
          },
        ],
      ]),
    );
    // Published as it is: nothing else to save.
    await absent("save-profile");
    expect(value("edit-name")).toBe("Ava Lind");
  });

  it("is removed from the unchanged form, and that is published", async () => {
    onPhone(false);
    await openOwn();
    await fromMenu("Remove photo");
    await waitFor(() => expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ name: "Ava Lind", picture: null }));
    expect(backend.calls("uploadProfileImage")).toEqual([]);
    expect(await screen.findByRole("button", { name: "Choose a photo" })).toBeTruthy();
  });

  it("offers Take photo on a phone: the front camera, after the same question", async () => {
    onPhone(true);
    await openOwn();
    fireEvent.click(await shown("photo"));
    const rows = (await screen.findAllByRole("menuitem")).map((row) => row.textContent);
    expect(rows).toEqual(["Take photo", "Choose a photo", "Remove photo"]);
    const clicked = vi.spyOn(HTMLInputElement.prototype, "click");
    fireEvent.click(screen.getByRole("menuitem", { name: "Take photo" }));
    await press("confirm");
    const camera = screen.getByTestId<HTMLInputElement>("photo-camera");
    expect(clicked.mock.contexts).toEqual([camera]);
    expect(camera.getAttribute("capture")).toBe("user");
    expect(camera.accept).toBe("image/*");
    await cropped("photo-camera");
    await waitFor(() => expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ picture: uploaded }));
  });

  it("offers Take photo while editing on a phone too, and no camera row on a computer", async () => {
    onPhone(true);
    await edit();
    fireEvent.click(screen.getByTestId("photo"));
    expect((await screen.findAllByRole("menuitem")).map((row) => row.textContent)).toEqual([
      "Take photo", "Choose a photo", "Remove photo",
    ]);
    cleanup();
    onPhone(false);
    await openOwn();
    fireEvent.click(await shown("photo"));
    expect((await screen.findAllByRole("menuitem")).map((row) => row.textContent)).toEqual(["Choose a photo", "Remove photo"]);
    expect(screen.queryByTestId("photo-camera")).toBeNull();
  });

  it("is published again with Retry when publishing failed, and the shown photo stays until then", async () => {
    onPhone(false);
    let fails = true;
    const real = createFakeBackend();
    await openOwn({
      publishUserProfile: async (ref, profile) =>
        fails ? { status: "error", error: { code: "StorageBusy", details: "" } } : real.commands.publishUserProfile(ref, profile),
    });
    await fromMenu("Remove photo");
    expect((await shown("save-failure")).textContent).toContain("Couldn’t save your profile details. Please try again.");
    expect(screen.getByRole("button", { name: "Change photo" })).toBeTruthy();
    fails = false;
    await press("confirm");
    await waitFor(() => expect(screen.getByRole("button", { name: "Choose a photo" })).toBeTruthy());
    expect(backend.calls("publishUserProfile").map(([, profile]) => profile.picture)).toEqual([null, null]);
  });

  it("is uploaded again with Retry when the upload failed", async () => {
    onPhone(false);
    let first = true;
    await openOwn({
      uploadProfileImage: async () => {
        const answer = first ? { status: "error" as const, error: { code: "StorageBusy" as const, details: "" } } : ok(uploaded);
        first = false;
        return answer;
      },
    });
    await cropped();
    expect((await shown("upload-failure")).textContent).toContain("Couldn’t upload photo");
    expect(backend.calls("publishUserProfile")).toEqual([]);
    await press("confirm");
    await waitFor(() => expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ picture: uploaded }));
  });

  it("opens the form with the photo in it when the profile has no name to publish", async () => {
    onPhone(false);
    const real = createFakeBackend();
    await openOwn({
      personProfile: async (ref) => {
        const answer = await real.commands.personProfile(ref);
        return answer.status === "ok" ? ok({ ...answer.data, profile: null, pictureUrl: null }) : answer;
      },
    });
    await cropped();
    await shown("save-profile");
    expect(backend.calls("publishUserProfile")).toEqual([]);
    expect(screen.getByRole("button", { name: "Change photo" })).toBeTruthy();
    await type("edit-name", "Emil");
    await press("save-profile");
    await waitFor(() => expect(backend.calls("publishUserProfile")[0]?.[1]).toMatchObject({ name: "Emil", picture: uploaded }));
  });
});

describe("the own code and link", () => {
  it("are on the profile, and the code opens large", async () => {
    await openOwn();
    await press("copy-link");
    await waitFor(() => expect(copied).toEqual([link]));
    await press("show-code");
    // "My code" is the page of "Add someone" with the profile link, which is kept and passed on.
    const sheet = await shown("add-here");
    expect(within(sheet).getByRole("heading", { name: "My code" })).toBeTruthy();
    expect(within(sheet).getByRole("img", { name: "Profile QR code" })).toBeTruthy();
    expect(within(sheet).getByTestId("letter").textContent).toBe("Ava Lind wants to be on your wavelength");
    expect(within(sheet).getByText("Scan to connect.")).toBeTruthy();
    expect(within(sheet).queryByTestId("invite-code")).toBeNull();
    expect(within(sheet).getByTestId("share-picture")).toBeTruthy();
  });

  it("open from the settings, and from New chat", async () => {
    show();
    await press("rail-profile");
    await press("open-share");
    await shown("add-here");
    expect(screen.queryByTestId("invite-code")).toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    await absent("add-here");
    await press("rail-chats");
    await press("new-chat");
    await press("new-chat-add-here");
    await shown("add-here");
    await shown("invite-code");
  });

  it("are shared with the system's sheet, and copied where there is none", async () => {
    const share = vi.fn(async () => {});
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    await openOwn();
    await press("share-link");
    expect(share).toHaveBeenCalledWith({ text: link });
    expect(copied).toEqual([]);
    // The user closed the sheet: that is no reason to copy.
    share.mockRejectedValueOnce(new DOMException("", "AbortError"));
    await press("share-link");
    await act(async () => {});
    expect(copied).toEqual([]);
    share.mockRejectedValueOnce(new Error("not allowed"));
    await press("share-link");
    await waitFor(() => expect(copied).toEqual([link]));
    expect((await shown("toast")).textContent).toContain("Link copied");
  });

  it("are not there without a key to show", async () => {
    await edit({}, { npub: null });
    expect(screen.queryByTestId("code-and-link")).toBeNull();
    await press("open-share");
    await shown("add-here");
    expect(screen.queryByTestId("qr-code")).toBeNull();
    expect(screen.queryByTestId("share-own-link")).toBeNull();
  });

  it("leave the link when the code cannot be made", () => {
    render(<CodeToShow npub={"x".repeat(200)} from={{ name: "Emil", publicKey: self.accountIdHex, src: null }} />);
    expect(screen.getByText("QR code unavailable")).toBeTruthy();
    expect(screen.getByTestId("copy-own-link")).toBeTruthy();
    expect(screen.queryByTestId("share-picture")).toBeNull();
  });

  it("are a picture that is shared, or copied where files cannot be", async () => {
    const write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
    vi.stubGlobal("ClipboardItem", class {});
    const picture = async () => new Blob(["x"], { type: "image/png" });
    await shareProfilePicture({ name: "Emil", npub: self.npub }, picture);
    expect(write).toHaveBeenCalledTimes(1);

    const share = vi.fn(async (_: { files: File[] }) => {});
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
    await shareProfilePicture({ name: "Emil", npub: self.npub }, picture);
    expect(share.mock.calls[0]?.[0].files[0]?.type).toBe("image/png");
    expect(write).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(navigator, "canShare");
    vi.unstubAllGlobals();
  });

  it("say when the picture could not be made", async () => {
    render(<CodeToShow npub={self.npub} from={{ name: "Emil", publicKey: self.accountIdHex, src: null }} />);
    // jsdom draws nothing.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    await press("share-picture");
    expect((await shown("picture-failed")).textContent).toContain("Please try sharing again.");
  });
});
