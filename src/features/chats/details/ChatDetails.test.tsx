// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios/whitenoise-iosTests/GroupDetailsViewModelTests.swift (the direct-message details) and the boards
// m-contact (1.6.1), d-details (2.1.2) and 5.2.x
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { useApp } from "../../../app/context";
import type { Navigation } from "../../../app/navigation";
import { appScreens } from "../../../app/screens";
import type { Commands, MemberRef } from "../../../backend/backend";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople, ok } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";
import { setCallsEnabled } from "../../calls/enabled";

const [self, bo] = fakePeople as [MemberRef, MemberRef];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const ana = groupId("Ana");
const neighbours = groupId("Neighbours");

let backend: FakeBackend;
let navigation: Navigation;
let copied: string[];

type Snapshot = Commands["groupConversationSnapshot"];

/** `snapshot` is given the fake's own answer, and answers in its place. */
async function show(chat: string, overrides: Partial<Commands> = {}, snapshot?: (real: Snapshot) => Snapshot) {
  backend = createFakeBackend(overrides);
  if (snapshot) backend.commands.groupConversationSnapshot = snapshot(backend.commands.groupConversationSnapshot);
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
          screens={{ ...appScreens, sections: { ...appScreens.sections, chats } }}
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
  act(() => navigation.select(chat));
  await screen.findByTestId("chat-title");
}

const shown = (id: string) => screen.findByTestId(id);
const press = async (id: string) => fireEvent.click(await shown(id));
const absent = (id: string) => waitFor(() => expect(screen.queryByTestId(id)).toBeNull());
const details = async () => within(await shown("chat-details"));

async function openDetails(chat = ana, overrides: Partial<Commands> = {}, snapshot?: (real: Snapshot) => Snapshot) {
  await show(chat, overrides, snapshot);
  await press("open-details");
  // Once the person is read.
  await waitFor(() => expect(screen.getByTestId("profile-name").textContent).toBe("Bo Marsh"));
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
  copied = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

describe("opening", () => {
  it("opens from the title of a chat of two, and of a group", async () => {
    await show(ana);
    await press("open-details");
    expect(await shown("chat-details")).toBeTruthy();
    expect(screen.queryByTestId("profile-sheet")).toBeNull();
    expect(screen.queryByTestId("group-details")).toBeNull();

    act(() => navigation.select(neighbours));
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Neighbours"));
    // The group's title is a button too.
    expect(screen.getByTestId("open-details").tagName).toBe("BUTTON");
    await press("open-details");
    expect(await shown("group-details")).toBeTruthy();
    expect(screen.queryByTestId("chat-details")).toBeNull();
  });

  it("opens from the header's details button", async () => {
    await show(ana);
    expect(screen.getByTestId("open-chat-details").getAttribute("aria-label")).toBe("Chat details");
    await press("open-chat-details");
    expect(await shown("chat-details")).toBeTruthy();
  });

  it("is the panel titled Chat details beside the chat on a desktop, and a page with Back on a phone", async () => {
    await show(ana);
    await press("open-details");
    const panel = await shown("details");
    expect(panel.dataset.beside).toBe("true");
    expect(within(panel).getByRole("heading", { level: 2, name: "Chat details" })).toBeTruthy();
    expect(screen.getByTestId("details-close")).toBeTruthy();
    expect(screen.getByTestId("main").hidden).toBe(false);
    cleanup();

    window.innerWidth = 390;
    await show(ana);
    await press("open-details");
    await shown("chat-details");
    expect(screen.getByTestId("details").dataset.beside).toBeUndefined();
    expect(screen.getByTestId("main").hidden).toBe(true);
    await press("details-back");
    await absent("details");
    expect(screen.getByTestId("main").hidden).toBe(false);
  });

  it("opens the right screen from the menu bar's Info", async () => {
    await show(ana);
    act(() => backend.emit("menuCommandChosen", { command: "toggleInfo" }));
    expect(await shown("chat-details")).toBeTruthy();
    act(() => backend.emit("menuCommandChosen", { command: "toggleInfo" }));
    await absent("details");
    act(() => navigation.select(neighbours));
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Neighbours"));
    act(() => backend.emit("menuCommandChosen", { command: "toggleInfo" }));
    expect(await shown("group-details")).toBeTruthy();
  });

  it("leaves the profile sheet to people one has no chat with", async () => {
    await show(ana);
    act(() => navigation.presentProfile(bo.npub));
    expect(await shown("profile-sheet")).toBeTruthy();
  });
});

describe("the top", () => {
  it("has the picture, the name and the address, and no key", async () => {
    await openDetails();
    const shownDetails = await details();
    await waitFor(() => expect(shownDetails.getByTestId("profile-address").textContent).toBe("bo@example.com"));
    // No "Verified" mark (5.1.v), and no key: it is behind the … menu.
    expect(shownDetails.queryByTestId("profile-verified")).toBeNull();
    expect(shownDetails.queryByRole("button", { name: /npub/ })).toBeNull();
    expect(shownDetails.queryByText(bo.npub)).toBeNull();
  });

  it.each(["mismatch", "lookupFailed"] as const)("leaves out an address that did not check out (%s)", async (verification) => {
    await openDetails(ana, { verifyNip05: async () => ok(verification) });
    await shown("chat-details-timer");
    expect(screen.queryByTestId("profile-address")).toBeNull();
  });

  it("copies the ID from the … menu", async () => {
    await openDetails();
    await press("chat-details-more");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Copy code" }));
    await waitFor(() => expect(copied).toEqual([bo.npub]));
    await waitFor(() => expect(toasts.active()?.title).toBe("Code copied"));
  });

  it("adds the person to a group from the … menu", async () => {
    await openDetails();
    await press("chat-details-more");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add to a group" }));
    expect(await shown("add-to-group-sheet")).toBeTruthy();
  });
});

describe("the round buttons", () => {
  const roundButtons = () =>
    [...screen.getByTestId("chat-details").querySelectorAll(".profile-round")].map((button) => button.textContent);

  // Calls are off on a device until turned on in Developer tools (#508).
  beforeEach(() => setCallsEnabled(true));

  it("are Mute and Search only while calls are off on this device, and Voice and Video once they are on (#508)", async () => {
    setCallsEnabled(false);
    await openDetails();
    await shown("chat-details-mute");
    expect(roundButtons()).toEqual(["Mute", "Search"]);
    expect(screen.queryByTestId("chat-details-video")).toBeNull();
    act(() => setCallsEnabled(true));
    await waitFor(() => expect(roundButtons()).toEqual(["Voice", "Video", "Mute", "Search"]));
  });

  it("are Voice, Video, Mute and Search in a build that can make calls (m-contact, #997)", async () => {
    await openDetails();
    await waitFor(() => expect(roundButtons()).toEqual(["Voice", "Video", "Mute", "Search"]));
  });

  it("are Mute and Search only where the build has no call engine", async () => {
    await openDetails(ana, { callsAvailable: async () => false });
    await shown("chat-details-mute");
    expect(roundButtons()).toEqual(["Mute", "Search"]);
    expect(screen.queryByTestId("chat-details-voice")).toBeNull();
  });

  it("Voice and Video ring the other person, as a voice and as a video call", async () => {
    await openDetails();
    await press("chat-details-voice");
    await waitFor(() => expect(backend.calls("startCall")).toEqual([[expect.any(String), ana, false]]));
    expect(await shown("call-voice")).toBeTruthy();
    // A second call while one rings is refused, and says so (Pika's "Already in a call").
    await press("chat-details-video");
    await waitFor(() => expect(toasts.active()?.title).toBe("You’re already in a call."));
    expect(backend.calls("startCall")).toHaveLength(2);
    await press("call-end");
    await absent("call-voice");
    await press("chat-details-video");
    await waitFor(() => expect(backend.calls("startCall")).toHaveLength(3));
    expect(backend.calls("startCall").at(-1)).toEqual([expect.any(String), ana, true]);
    expect(await shown("call-voice")).toBeTruthy();
  });

  it("are not offered for someone blocked", async () => {
    await openDetails();
    await shown("chat-details-voice");
    await press("block-toggle");
    await press("block-confirm");
    await absent("chat-details-voice");
    expect(roundButtons()).toEqual(["Mute", "Search"]);
  });

  it("mutes for a time from the list's choices, then unmutes", async () => {
    await openDetails();
    await press("chat-details-mute");
    await press("mute-oneHour");
    await waitFor(() => expect(backend.calls("setChatMuted").length).toBe(1));
    expect(backend.calls("setChatMuted")[0]?.[1]).toBe(ana);
    await waitFor(() => expect(screen.getByTestId("chat-details-mute").textContent).toBe("Unmute"));
    await press("chat-details-mute");
    await waitFor(() => expect(backend.calls("clearChatMuted")).toEqual([[expect.any(String), ana]]));
    await waitFor(() => expect(screen.getByTestId("chat-details-mute").textContent).toBe("Mute"));
  });

  it("opens the conversation's search, beside the details on a desktop", async () => {
    await openDetails();
    expect(screen.queryByTestId("conversation-search")).toBeNull();
    await press("chat-details-search");
    expect(await shown("conversation-search")).toBeTruthy();
    expect(screen.getByTestId("chat-details")).toBeTruthy();
  });

  it("goes back to the conversation and opens its search on a phone", async () => {
    window.innerWidth = 390;
    await openDetails();
    await press("chat-details-search");
    await absent("details");
    expect(await shown("conversation-search")).toBeTruthy();
    expect(screen.getByTestId("main").hidden).toBe(false);
  });
});

describe("the rows", () => {
  it("are the design's, in its order", async () => {
    await openDetails();
    const ids = [...screen.getByTestId("chat-details").querySelectorAll("[data-testid]")]
      .map((element) => element.getAttribute("data-testid"))
      .filter((id): id is string =>
        [
          "chat-details-timer",
          "chat-details-media",
          "chat-notifications",
          "nickname",
          "groups",
          "follow",
          "block-toggle",
          "chat-details-report",
          "chat-details-delete",
        ].includes(id ?? ""),
      );
    // Report only when there is a team to report to.
    expect(ids).toEqual([
      "chat-details-timer",
      "chat-details-media",
      "chat-notifications",
      "nickname",
      "groups",
      "follow",
      "block-toggle",
      "chat-details-delete",
    ]);
    expect(screen.getByTestId("follow").textContent).toContain("Add to contacts");
    expect(screen.getByTestId("follow").textContent).toContain("Others can see your contacts.");
    expect(screen.getByTestId("chat-details-media").textContent).toContain("Media, links and files");
  });

  it.each([true, false])("shows the disappearing-message timer; who may change it is MDK's to say (%s)", async (may) => {
    const snapshot =
      (real: Snapshot): Snapshot =>
      async (...args) => {
        const answer = await real(...args);
        if (answer.status !== "ok") return answer;
        const { data } = answer;
        return ok({
          ...data,
          details: { ...data.details, group: { ...data.details.group, disappearingMessageSecs: 7 * 86_400 } },
          managementState: { ...data.managementState, canInvite: may },
        });
      };
    await openDetails(ana, {}, snapshot);
    await waitFor(() => expect(screen.getByTestId("chat-details-timer").textContent).toContain("7 days"));
    const timer = screen.getByTestId("chat-details-timer");
    expect(timer.tagName).toBe(may ? "BUTTON" : "DIV");
    if (!may) return;
    fireEvent.click(timer);
    expect(await shown("timer-sheet")).toBeTruthy();
  });

  it("opens the media, links and files in the details' column, and goes back", async () => {
    await openDetails();
    await press("chat-details-media");
    expect(await shown("shared-media")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Media, links and files" })).toBeTruthy();
    await press("details-page-back");
    expect(await shown("chat-details")).toBeTruthy();
  });

  it("has Report when there is a team, which reports the person to it", async () => {
    await openDetails(ana, { moderationReportingAvailable: async () => ok(true) });
    await press("chat-details-report");
    await shown("report-sheet");
    await press("report-submit");
    await waitFor(() => expect(backend.calls("submitModerationReport").length).toBe(1));
    const [, reported, , , origin] = backend.calls("submitModerationReport")[0] ?? [];
    expect(reported).toBe(bo.accountIdHex);
    expect(origin).toBe("report");
  });

  it("deletes the chat after asking, and closes it", async () => {
    await openDetails();
    await press("chat-details-delete");
    const confirm = await shown("delete-confirm");
    expect(confirm.textContent).toContain("Delete this chat?");
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(backend.calls("deleteGroupLocal").length + backend.calls("leaveGroup").length).toBeGreaterThan(0));
    await absent("chat-details");
  });

  it("blocks from its Block row", async () => {
    await openDetails();
    await press("block-toggle");
    expect(await shown("block-dialog")).toBeTruthy();
  });
});

describe("Share contact (5.3.29)", () => {
  it("sits after Groups in common, says what it does, and opens the person's code and link", async () => {
    await openDetails();
    const ids = [...(await shown("chat-details")).querySelectorAll("[data-testid]")].map((row) => row.getAttribute("data-testid"));
    expect(ids.indexOf("groups")).toBeGreaterThan(-1);
    expect(ids.indexOf("share-contact")).toBeGreaterThan(ids.indexOf("groups"));
    expect(ids.indexOf("share-contact")).toBeLessThan(ids.indexOf("block-toggle"));
    const row = await shown("share-contact");
    expect(row.textContent).toContain("Share contact");
    expect(row.textContent).toContain("Copy Bo Marsh's code or show it");

    await press("share-contact");
    const sheet = within(await shown("share-contact-sheet"));
    expect(screen.getByRole("dialog", { name: "Share contact" })).toBeTruthy();
    expect(sheet.getByTestId("qr-code")).toBeTruthy();
    // Their link, not one's own; and no picture, and the letter says nothing in their name.
    expect(sheet.getByTestId("letter").textContent).toBe("Say hi to Bo Marsh!");
    await act(async () => fireEvent.click(sheet.getByTestId("copy-own-link")));
    await waitFor(() => expect(copied).toEqual([`https://on.peoples.chat/${bo.npub}`]));
    expect(sheet.queryByTestId("share-picture")).toBeNull();
  });
});
