// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/NewChatFlowViewModelTests.swift and MemberKeyPackagePrewarmerTests.swift
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import { appScreens } from "../../../app/screens";
import type { Session } from "../../../app/session";
import type { Commands, KnownPerson, MemberRef } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakeFileDialog, fakePeople, ok } from "../../../backend/fake";
import { toasts } from "../../../ui";
import { setDefaultTimerSeconds } from "../../chats/preferences";
import { browserPhotos } from "../../onboarding/photo";
import { NewChatActionsButton } from "./NewGroupSheet";

const [self, bo, cleo, dani, eli] = fakePeople as [MemberRef, MemberRef, MemberRef, MemberRef, MemberRef];

let backend: FakeBackend;
let session: Session;

function show(overrides: Partial<Commands> = {}, before = () => {}, options: Parameters<typeof createFakeBackend>[1] = {}) {
  backend = createFakeBackend(overrides, options);
  before();
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      session = useApp().session;
      return <NewChatActionsButton />;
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
}

const press = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const sheet = () => within(screen.getByTestId("new-group-sheet"));
const row = (person: MemberRef) => within(screen.getByTestId("new-group-sheet")).findByTestId(`person-${person.accountIdHex}`);
const choose = async (person: MemberRef) => fireEvent.click(await row(person));
const chips = () => screen.queryAllByTestId(/^chosen-/).map((chip) => chip.getAttribute("aria-label"));
const type = (id: string, text: string) => fireEvent.change(sheet().getByTestId(id), { target: { value: text } });
const asked = () => backend.calls("createGroup");
const gone = () => waitFor(() => expect(screen.queryAllByRole("dialog")).toEqual([]));

async function open() {
  await press("new-chat");
  await press("new-chat-new-group");
  await screen.findByTestId("new-group-people");
}

async function setUp(...people: MemberRef[]) {
  await open();
  for (const person of people) await choose(person);
  await press("new-group-next");
  await screen.findByTestId("new-group-setup");
}

beforeEach(() => toasts.dismiss());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("choosing people", () => {
  it("is done and undone on the rows and the chips, in order", async () => {
    show();
    await open();
    expect(sheet().getByRole("heading", { name: "New group" })).toBeTruthy();
    await choose(dani);
    await choose(bo);
    expect(chips()).toEqual(["Remove Dani Roe", "Remove Bo Marsh"]);
    expect((await row(bo)).getAttribute("aria-checked")).toBe("true");
    expect((await row(cleo)).getAttribute("aria-checked")).toBe("false");
    expect(sheet().getByText("2 chosen")).toBeTruthy();
    await choose(bo);
    expect(chips()).toEqual(["Remove Dani Roe"]);
    await press(`chosen-${dani.accountIdHex}`);
    expect(chips()).toEqual([]);
    expect(sheet().queryByText(/chosen$/)).toBeNull();
  });

  it("leaves oneself out", async () => {
    show();
    await open();
    await row(bo);
    expect(sheet().queryByTestId(`person-${self.accountIdHex}`)).toBeNull();
    type("people-search", self.npub);
    await screen.findByText("You can't add yourself to a chat.");
    expect(chips()).toEqual([]);
  });

  it("empties the search, and so does nothing that undoes it", async () => {
    show();
    await open();
    type("people-search", "dani");
    await choose(dani);
    expect((sheet().getByTestId("people-search") as HTMLInputElement).value).toBe("");
    expect(chips()).toEqual(["Remove Dani Roe"]);
    type("people-search", "dani");
    await choose(dani);
    expect((sheet().getByTestId("people-search") as HTMLInputElement).value).toBe("dani");
    expect(chips()).toEqual([]);
  });

  it("is done at once for a key, whose name follows", async () => {
    show();
    await open();
    type("people-search", `nostr:${bo.npub}`);
    await waitFor(() => expect(chips()).toEqual(["Remove Bo Marsh"]));
    expect((sheet().getByTestId("people-search") as HTMLInputElement).value).toBe("");
  });

  it("is not done twice for a key, nor undone by it", async () => {
    show();
    await open();
    await choose(bo);
    type("people-search", bo.npub);
    await waitFor(async () => expect((await row(bo)).getAttribute("aria-checked")).toBe("true"));
    await choose(bo);
    expect(chips()).toEqual(["Remove Bo Marsh"]);
    expect((sheet().getByTestId("people-search") as HTMLInputElement).value).toBe("");
  });

  it("keeps the focus when a chip goes", async () => {
    show();
    await open();
    await choose(dani);
    await choose(bo);
    await press(`chosen-${dani.accountIdHex}`);
    expect(document.activeElement).toBe(screen.getByTestId(`chosen-${bo.accountIdHex}`));
    await press(`chosen-${bo.accountIdHex}`);
    expect(document.activeElement).toBe(screen.getByTestId("new-group-people"));
  });

  it("is kept on the way back and forth, and forgotten once it is closed", async () => {
    show();
    await setUp(dani);
    type("group-name", "Choir");
    await press("sheet-back");
    expect(chips()).toEqual(["Remove Dani Roe"]);
    await press("new-group-next");
    expect(((await screen.findByTestId("group-name")) as HTMLInputElement).value).toBe("Choir");
    // Escape is Back on the second step, which has no Close, and Close on the first.
    fireEvent.keyDown(document, { key: "Escape" });
    await screen.findByTestId("new-group-people");
    expect(chips()).toEqual(["Remove Dani Roe"]);
    fireEvent.keyDown(document, { key: "Escape" });
    await gone();
    await open();
    expect(chips()).toEqual([]);
  });

  it("has the design's headers: Close alone on the first step, Back alone on the second (1.6.5, 1.6.6)", async () => {
    show();
    await open();
    const first = within(screen.getByTestId("new-group-sheet"));
    expect(first.getByRole("heading", { name: "New group" })).toBeTruthy();
    expect(first.queryByText(/chosen$/)).toBeNull();
    expect(first.queryByTestId("sheet-back")).toBeNull();
    expect(first.getByTestId("sheet-close")).toBeTruthy();
    await choose(dani);
    expect(first.getByText("1 chosen")).toBeTruthy();
    await press("new-group-next");
    await screen.findByTestId("new-group-setup");
    const second = within(screen.getByTestId("new-group-sheet"));
    expect(second.getByRole("heading", { name: "Name the group" })).toBeTruthy();
    expect(second.queryByText(/chosen/)).toBeNull();
    expect(second.getByTestId("sheet-back")).toBeTruthy();
    expect(second.queryByTestId("sheet-close")).toBeNull();
    // The photo is 84 px, as m-group-new-name draws it.
    const photo = screen.getByTestId("new-group-setup").querySelector<HTMLElement>(".profile-photo");
    expect([photo?.style.width, photo?.style.height]).toEqual(["84px", "84px"]);
    // White Noise's optional name and Description are kept (ui-decisions 70).
    expect(screen.getByLabelText("Group name (optional)")).toBeTruthy();
    expect(screen.getByTestId("group-description")).toBeTruthy();
    await press("sheet-back");
    await screen.findByTestId("new-group-people");
    // Close on the first step leaves New chat as well.
    fireEvent.click(sheet().getByTestId("sheet-close"));
    await gone();
  });

  it("names the chosen by their first names in the chips, and wholly to a screen reader", async () => {
    show();
    await open();
    await choose(dani);
    const chip = await screen.findByTestId(`chosen-${dani.accountIdHex}`);
    expect(chip.textContent).toBe("Dani");
    expect(chip.getAttribute("aria-label")).toBe("Remove Dani Roe");
  });

  it("looks them up ahead of time, once, and without anybody not at all", async () => {
    show();
    await setUp(dani, bo);
    await waitFor(() => expect(backend.calls("prewarmGroupMemberKeyPackages")).toHaveLength(1));
    expect(backend.calls("prewarmGroupMemberKeyPackages")[0]?.[1]).toEqual([dani.npub, bo.npub]);
    await press("sheet-back");
    await press("new-group-next");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(backend.calls("prewarmGroupMemberKeyPackages")).toHaveLength(1);
    cleanup();
    show();
    await setUp();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(backend.calls("prewarmGroupMemberKeyPackages")).toEqual([]);
  });

  it("says how the list could not be loaded, and tries again", async () => {
    let broken = true;
    const known = {
      ...{ accountIdHex: bo.accountIdHex, npub: bo.npub, displayName: "Bo Marsh", profile: null, pictureUrl: null },
      ...{ lastActivityAt: 0, directChatGroupIdHex: null, sharedChatCount: 1 },
    };
    show({
      contacts: async () =>
        broken ? { status: "error", error: { code: "StorageBusy", details: "" } } : ok([{ person: known, followed: false }]),
    });
    await open();
    await waitFor(() => expect(sheet().getByTestId("people-load-failed")).toBeTruthy());
    expect(sheet().queryByTestId(`person-${bo.accountIdHex}`)).toBeNull();
    broken = false;
    // New chat, below, has its own.
    fireEvent.click(sheet().getByTestId("people-retry"));
    await row(bo);
    expect(sheet().queryByTestId("people-load-failed")).toBeNull();
  });

  it("lists people by name, with a second line only for two of one name, on both steps (1.6.5, 1.6.6, 5.2.6)", async () => {
    const twins = (people: KnownPerson[]) =>
      people.map((person) => {
        if (person.accountIdHex === bo.accountIdHex) {
          return { ...person, displayName: "Sam Lund", profile: { ...person.profile, nip05: "sam@lund.dk" } } as KnownPerson;
        }
        if (person.accountIdHex === cleo.accountIdHex) {
          return { ...person, displayName: "Sam Lund", profile: { ...person.profile, nip05: null }, sharedChatCount: 2 } as KnownPerson;
        }
        return person;
      });
    show({}, () => {
      // The list's people, and what tells the chosen apart on the next step.
      const { contacts, knownPeople } = backend.commands;
      backend.commands.contacts = async (scopeId) => {
        const answer = await contacts(scopeId);
        if (answer.status !== "ok") return answer;
        const people = twins(answer.data.map(({ person }) => person));
        return ok(people.map((person, index) => ({ person, followed: answer.data[index]?.followed ?? false })));
      };
      backend.commands.knownPeople = async (scopeId) => {
        const answer = await knownPeople(scopeId);
        return answer.status === "ok" ? ok(twins(answer.data)) : answer;
      };
    });
    await open();
    const second = async (person: MemberRef) =>
      within(await row(person)).queryByTestId("person-second-line")?.textContent ?? null;
    await waitFor(async () => expect(await second(bo)).toBe("sam@lund.dk"));
    expect(await second(cleo)).toBe("In 2 chats with you");
    expect(await second(dani)).toBeNull();
    expect(sheet().getByTestId("new-group-people").textContent).not.toMatch(/npub1/);
    await choose(bo);
    await choose(cleo);
    await choose(dani);
    await press("new-group-next");
    await screen.findByTestId("new-group-setup");
    const member = (person: MemberRef) => sheet().getByTestId(`member-${person.accountIdHex}`);
    expect(within(member(bo)).getByTestId("person-second-line").textContent).toBe("sam@lund.dk");
    expect(within(member(cleo)).getByTestId("person-second-line").textContent).toBe("In 2 chats with you");
    expect(within(member(dani)).queryByTestId("person-second-line")).toBeNull();
    expect(sheet().getByTestId("new-group-setup").textContent).not.toMatch(/npub1/);
  });

  it("says how to add the first person", async () => {
    show({ contacts: async () => ok([]) });
    await open();
    await waitFor(() => expect(sheet().getByText(/to add someone you haven't chatted with yet\.$/)).toBeTruthy());
  });
});

describe("setting up", () => {
  it("shows who is in it, with oneself as the admin", async () => {
    show();
    await setUp(dani);
    expect(sheet().getByRole("heading", { name: "Name the group" })).toBeTruthy();
    expect(sheet().getByTestId("member-self").textContent).toContain("YouAdmin");
    expect(sheet().getByTestId(`member-${dani.accountIdHex}`).textContent).toContain("Dani Roe");
    expect(sheet().getByLabelText("Group name (optional)")).toBeTruthy();
    expect(sheet().getByText("Groups without a name show their members instead.")).toBeTruthy();
  });

  it("needs a name when nobody is chosen", async () => {
    show();
    await setUp();
    const create = () => screen.getByTestId("create-group") as HTMLButtonElement;
    expect(create().disabled).toBe(true);
    expect(sheet().getByText("A group name is required when creating it without members.")).toBeTruthy();
    expect(sheet().getByText("You can add members after creating the group.")).toBeTruthy();
    type("group-name", " ​ ");
    expect(create().disabled).toBe(true);
    type("group-name", "Project North");
    expect(create().disabled).toBe(false);
  });

  it("offers the timer's lengths, and says what they do", async () => {
    show();
    await setUp(dani);
    expect(sheet().getByTestId("group-timer").textContent).toContain("Off");
    await press("group-timer");
    const picker = within(screen.getByTestId("timer-picker"));
    expect(picker.getAllByTestId(/^timer-\d+$/)).toHaveLength(8);
    expect(picker.getByText("Messages are kept until you delete them.")).toBeTruthy();
    // The same radio group as the details editor's: one checked radio, one Tab stop.
    const group = picker.getByRole("radiogroup", { name: "Disappearing messages" });
    expect(within(group).getAllByRole("radio")).toHaveLength(8);
    expect(picker.getByTestId("timer-0").getAttribute("aria-checked")).toBe("true");
    expect(picker.getByTestId("timer-0").tabIndex).toBe(0);
    expect(picker.getByTestId("timer-30").tabIndex).toBe(-1);
    // The arrows move the choice and keep the picker open; a tap chooses and closes it.
    fireEvent.keyDown(group, { key: "ArrowDown" });
    expect(picker.getByTestId("timer-30").getAttribute("aria-checked")).toBe("true");
    expect(picker.getByText("Messages are deleted for everyone after the selected time.")).toBeTruthy();
    expect(screen.getByTestId("timer-picker")).toBeTruthy();
    await press("timer-86400");
    expect(screen.queryByTestId("timer-picker")).toBeNull();
    expect(sheet().getByTestId("group-timer").textContent).toContain("1 day");
    await press("group-timer");
    expect(screen.getByText("Messages are deleted for everyone after the selected time.")).toBeTruthy();
  });

  const photo = { data: "BAUG", mediaType: "image/jpeg", dim: "512x512" };

  async function withPhoto() {
    const source = { url: "", width: 10, height: 10, image: document.createElement("canvas"), release: () => {} };
    vi.spyOn(browserPhotos, "open").mockResolvedValue(source);
    vi.spyOn(browserPhotos, "crop").mockResolvedValue(photo);
    show();
    await setUp(dani);
    fireEvent.change(screen.getByTestId("photo-file"), { target: { files: [new File(["x"], "x.png", { type: "image/png" })] } });
    await press("crop-done");
    await waitFor(() => expect(screen.queryByTestId("crop")).toBeNull());
  }

  it("takes a photo", async () => {
    await withPhoto();
    await press("create-group");
    await gone();
    expect(asked()[0]?.[3].initialImage).toEqual({ ...photo, sourceUrl: null, thumbhash: null });
  });

  it("lets go of a photo", async () => {
    await withPhoto();
    await press("photo");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove photo" }));
    await press("create-group");
    await gone();
    expect(asked()).toHaveLength(1);
    expect(asked()[0]?.[3].initialImage).toBeNull();
  });

  it("takes the group's photo from Photos on a Mac (#1095)", async () => {
    const source = { url: "", width: 10, height: 10, image: document.createElement("canvas"), release: () => {} };
    const opened = vi.spyOn(browserPhotos, "open").mockResolvedValue(source);
    vi.spyOn(browserPhotos, "crop").mockResolvedValue(photo);
    show({}, () => {}, { fileDialog: fakeFileDialog(), computer: "macos" });
    await setUp(dani);
    await waitFor(() => expect(screen.getByTestId("photo").getAttribute("aria-haspopup")).toBe("menu"));
    await press("photo");
    const rows = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
    expect(rows).toEqual(["Choose from Photos", "Choose from Files"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Choose from Photos" }));
    await press("crop-done");
    expect(opened.mock.calls[0]?.[0]).toBeInstanceOf(File);
    await waitFor(() => expect(screen.queryByTestId("crop")).toBeNull());
    await press("create-group");
    await gone();
    expect(asked()[0]?.[3].initialImage).toEqual({ ...photo, sourceUrl: null, thumbhash: null });
  });
});

describe("creating", () => {
  it("asks for what was chosen, cleaned, and opens the group", async () => {
    show();
    await setUp(dani, bo);
    type("group-name", "  Mesh ‮ Aarhus ");
    type("group-description", "  Planning room  ");
    await press("group-timer");
    await press("timer-3600");
    await press("create-group");
    await gone();
    expect(asked()).toEqual([
      [
        expect.any(String),
        "Mesh Aarhus",
        [dani.npub, bo.npub],
        { description: "Planning room", initialImage: null, disappearingMessageSecs: 3600 },
      ],
    ]);
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Mesh Aarhus"));
    expect(toasts.active()).toBeNull();
  });

  // m-privacy (1.8.9, #1055): the timer starts at the device's "Default timer for new chats", and can still be changed.
  it("starts the timer at the device's default", async () => {
    setDefaultTimerSeconds(7 * 86_400);
    try {
      show();
      await setUp();
      expect(screen.getByTestId("group-timer").textContent).toContain("7 days");
      type("group-name", "Project North");
      await press("create-group");
      await gone();
      expect(asked()[0]?.[3].disappearingMessageSecs).toBe(7 * 86_400);
    } finally {
      setDefaultTimerSeconds(0);
    }
  });

  it("makes an empty group that has a name", async () => {
    show();
    await setUp();
    type("group-name", "Project North");
    await press("create-group");
    await gone();
    expect(asked()[0]?.slice(1)).toEqual([
      "Project North",
      [],
      { description: null, initialImage: null, disappearingMessageSecs: 0 },
    ]);
  });

  it("is done once, and cannot be left meanwhile", async () => {
    let gate = { release: () => {} };
    show({}, () => {
      gate = backend.hold("createGroup");
    });
    await setUp(dani);
    await press("create-group");
    await press("create-group");
    expect((screen.getByTestId("sheet-back") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("group-name") as HTMLInputElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByTestId("new-group-sheet")).toBeTruthy();
    gate.release();
    await gone();
    expect(asked()).toHaveLength(1);
  });

  it("goes ahead without somebody, and says why", async () => {
    show({}, () => backend.setMemberStatus(bo.accountIdHex, "missingKeyPackage"));
    await setUp(dani, bo);
    await press("create-group");
    await gone();
    expect(toasts.active()).toMatchObject({
      style: "warning",
      title: "Couldn't add this person",
      message: "Bo Marsh can't get messages in peoples.chat yet. Ask them to open the app, or invite them.",
    });
  });

  it("stays when nobody could be reached, with the reason and the choice, and can be tried again", async () => {
    show({}, () => backend.setMemberStatus(dani.accountIdHex, "missingInboxRoute"));
    await setUp(dani);
    await press("create-group");
    // 5.2.8, and not the relay of their inbox.
    const reason = "Dani Roe can't get messages in peoples.chat yet. Ask them to open the app, or invite them.";
    await waitFor(() => expect(screen.getByTestId("new-group-error").textContent).toBe(reason));
    expect(toasts.active()).toMatchObject({ style: "error", title: "Couldn't create chat", message: reason });
    expect(sheet().getByTestId(`member-${dani.accountIdHex}`)).toBeTruthy();
    backend.setMemberStatus(dani.accountIdHex, "selected");
    await press("create-group");
    await gone();
  });

  it("stays after any other failure, and says what went wrong", async () => {
    show({}, () => backend.fail("createGroup", { code: "AccountSessionBusy" } as never));
    await setUp(dani);
    await press("create-group");
    await screen.findByTestId("new-group-error");
    expect(toasts.active()?.title).toBe("Couldn't create chat");
    await press("create-group");
    await gone();
    expect(asked()).toHaveLength(2);
  });

  it.each([
    ["notFound", "Dani Roe can't get messages in peoples.chat yet. Ask them to open the app, or invite them."],
    ["obsoleteOnly", "Dani Roe needs to update their app before they can be invited."],
  ] as const)("names who has no key package: %s", async (reason, text) => {
    show({}, () => backend.fail("createGroup", { code: "MissingKeyPackage", account: dani.accountIdHex, reason }));
    await setUp(dani);
    await press("create-group");
    await waitFor(() => expect(screen.getByTestId("new-group-error").textContent).toBe(text));
  });

  it("opens a group an earlier attempt made, and makes no other", async () => {
    const groupIdHex = "0".repeat(31) + "2";
    show({}, () => backend.fail("createGroup", { code: "CreatedGroupMemberReportUnavailable", groupIdHex }));
    await setUp(dani);
    await press("create-group");
    await gone();
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Ana"));
    expect(asked()).toHaveLength(1);
    expect(toasts.active()).toBeNull();
  });

  it("opens nothing once the account was switched", async () => {
    let gate = { release: () => {} };
    show({}, () => {
      gate = backend.hold("createGroup");
    });
    await setUp(dani);
    await press("create-group");
    act(() => session.setActiveAccount(eli.accountIdHex));
    await waitFor(() => expect(screen.queryByTestId("new-group-sheet")).toBeNull());
    await act(async () => gate.release());
    expect(screen.queryByTestId("chat-title")).toBeNull();
    expect(toasts.active()).toBeNull();
  });
});
