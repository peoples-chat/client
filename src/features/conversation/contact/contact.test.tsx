// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a person in a chat (#1007), as White Noise Android's Share user does it (ConversationScreen.kt, UserShare.kt), in the
// whole app on the fake back end: Contact in +, the picker, what is sent, and the card that comes of it.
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

const [self, bo, cleo, dani, eli] = fakePeople as [MemberRef, MemberRef, MemberRef, MemberRef, MemberRef];
const groupId = (title: string) =>
  seedChats(self.accountIdHex).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";
const ana = groupId("Ana");
const neighbours = groupId("Neighbours");

let backend: FakeBackend;
let navigation: Navigation;

async function show(chat: string, overrides: Partial<Commands> = {}) {
  backend = createFakeBackend(overrides);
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
              { accountRef: self.accountIdHex, accountIdHex: self.accountIdHex, displayName: "Ava Lind", signedOut: false },
            ],
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("chats");
  act(() => navigation.select(chat));
  await screen.findByTestId("chat-title");
  await waitFor(() => expect((screen.getByTestId("attach-button") as HTMLButtonElement).disabled).toBe(false));
}

/** + on a desktop is a menu; Contact is in it. */
async function openPicker() {
  fireEvent.click(screen.getByTestId("attach-button"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Contact" }));
  return within(await screen.findByTestId("contact-picker"));
}

const rowOf = async (picker: ReturnType<typeof within>, name: string) =>
  (await picker.findByText(name)).closest("button") as HTMLButtonElement;

const cards = () => screen.queryAllByTestId("contact-card");

/** Types a text and sends it, as the reader might paste a reference. */
async function say(text: string) {
  fireEvent.change(await screen.findByTestId("composer-text"), { target: { value: text } });
  await act(async () => fireEvent.click(screen.getByTestId("composer-send")));
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.restoreAllMocks();
});

describe("Contact in +", () => {
  it("opens the people picker, titled Share a contact, without oneself", async () => {
    await show(ana);
    const picker = await openPicker();
    expect(screen.getByRole("dialog", { name: "Share a contact" })).toBeTruthy();
    expect(await rowOf(picker, "Bo Marsh")).toBeTruthy();
    expect(picker.queryByText("Ava Lind")).toBeNull();
    // Nobody chosen: nothing to send.
    expect((picker.getByTestId("contact-picker-send") as HTMLButtonElement).disabled).toBe(true);
  });

  it("sends each person chosen as a message of their own, nostr: and their npub, in the order chosen, and closes", async () => {
    const sent: string[] = [];
    await show(ana);
    const send = backend.commands.sendTextWithClientToken;
    backend.commands.sendTextWithClientToken = vi.fn((scopeId, groupIdHex, text, tags, token) => {
      sent.push(text);
      expect(groupIdHex).toBe(ana);
      expect(tags).toEqual([]);
      return send(scopeId, groupIdHex, text, tags, token);
    });
    const picker = await openPicker();
    fireEvent.click(await rowOf(picker, "Cleo Hart"));
    fireEvent.click(await rowOf(picker, "Bo Marsh"));
    expect(screen.getByRole("dialog", { name: "Share a contact" }).textContent).toContain("2 selected");
    // A second press takes them out again.
    fireEvent.click(await rowOf(picker, "Dani Roe"));
    fireEvent.click(await rowOf(picker, "Dani Roe"));
    await act(async () => fireEvent.click(picker.getByTestId("contact-picker-send")));

    await waitFor(() => expect(sent).toEqual([`nostr:${cleo.npub}`, `nostr:${bo.npub}`]));
    expect(screen.queryByTestId("contact-picker")).toBeNull();
    // Both come back as cards.
    await waitFor(() => expect(cards().map((card) => within(card).getByTestId("contact-card-name").textContent)).toEqual(["Cleo Hart", "Bo Marsh"]));
  });

  it("is in the phone's drawer after Poll (m-attach-more's order)", async () => {
    // Without a camera or a photo library, File, Poll and Contact fit in one row (5.2.30); with them Contact is behind More
    // (drawer.test.tsx).
    window.innerWidth = 390;
    await show(ana);
    fireEvent.click(screen.getByTestId("attach-button"));
    const options = [...(await screen.findByTestId("attach-sheet")).querySelectorAll(".attach-option")].map((option) => option.textContent);
    expect(options).toEqual(["File", "Ask everyone something", "Contact"]);
    fireEvent.click(screen.getByTestId("attach-option-contact"));
    expect(await screen.findByTestId("contact-picker")).toBeTruthy();
    expect(screen.queryByTestId("attach-sheet")).toBeNull();
  });

  it("is not offered while a message is edited", async () => {
    await show(ana);
    await say("hello");
    fireEvent.keyDown(screen.getByTestId("composer-text"), { key: "ArrowUp" });
    await screen.findByTestId("composer-edit");
    // + is not there then, and with it nobody to share.
    expect(screen.queryByTestId("attach-button")).toBeNull();
    expect(screen.queryByTestId("contact-picker")).toBeNull();
  });

  it("chooses somebody named by their key at once", async () => {
    await show(ana);
    const picker = await openPicker();
    fireEvent.change(picker.getByRole("searchbox"), { target: { value: dani.npub } });
    await waitFor(() => expect((picker.getByTestId("contact-picker-send") as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole("dialog", { name: "Share a contact" }).textContent).toContain("1 selected");
  });

  it("says Search by name, and a link or an address still chooses the person (#414, U12)", async () => {
    await show(ana);
    const picker = await openPicker();
    const field = picker.getByTestId("contact-picker-search") as HTMLInputElement;
    expect(field.placeholder).toBe("Search by name");
    fireEvent.change(field, { target: { value: `https://on.peoples.chat/${dani.npub}` } });
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Share a contact" }).textContent).toContain("1 selected"));
    await waitFor(() => expect(field.value).toBe(""));
    fireEvent.change(field, { target: { value: "bo@example.com" } });
    await waitFor(() => expect(screen.getByRole("dialog", { name: "Share a contact" }).textContent).toContain("2 selected"));
  });

  // #1059: through the composer's queue, as a shared location: a refused one stays as a failed bubble to try again.
  it("keeps one that could not be sent as a failed bubble, sends nothing twice, and tries it again on request", async () => {
    await show(ana);
    const send = backend.commands.sendTextWithClientToken;
    const failing = vi.fn(async () => ({ status: "error" as const, error: { code: "runtime", message: "down" } }));
    backend.commands.sendTextWithClientToken = failing as unknown as Commands["sendTextWithClientToken"];
    const picker = await openPicker();
    fireEvent.click(await rowOf(picker, "Bo Marsh"));
    await act(async () => fireEvent.click(picker.getByTestId("contact-picker-send")));

    const notice = await screen.findByTestId("failed-notice");
    expect(notice.textContent).toContain("Not delivered. Tap for options.");
    expect(failing).toHaveBeenCalledOnce();
    // The failed row is the card, not the key.
    const failed = notice.closest("[data-testid=message]") as HTMLElement;
    expect(failed.getAttribute("data-state")).toBe("failed");
    expect(within(failed).getByTestId("contact-card-name").textContent).toBe("Bo Marsh");

    const sent: string[] = [];
    backend.commands.sendTextWithClientToken = vi.fn((scopeId, groupIdHex, text, tags, token) => {
      sent.push(text);
      return send(scopeId, groupIdHex, text, tags, token);
    });
    fireEvent.click(notice);
    await act(async () => fireEvent.click(within(await screen.findByTestId("failed-send")).getByTestId("failed-retry")));
    await waitFor(() => expect(sent).toEqual([`nostr:${bo.npub}`]));
    await waitFor(() => expect(screen.queryByTestId("failed-notice")).toBeNull());
    expect(cards()).toHaveLength(1);
  });

  it("answers the message being answered, as a shared location does", async () => {
    await show(ana);
    const replies: string[] = [];
    const reply = backend.commands.replyToMessageWithClientToken;
    backend.commands.replyToMessageWithClientToken = vi.fn((scopeId, groupIdHex, target, text, tags, token) => {
      replies.push(text);
      return reply(scopeId, groupIdHex, target, text, tags, token);
    });
    const [last] = screen.getAllByTestId("message").slice(-1);
    fireEvent.contextMenu(within(last as HTMLElement).getByTestId("bubble"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Reply" }));
    await screen.findByTestId("composer-reply");
    const picker = await openPicker();
    fireEvent.click(await rowOf(picker, "Bo Marsh"));
    await act(async () => fireEvent.click(picker.getByTestId("contact-picker-send")));
    await waitFor(() => expect(replies).toEqual([`nostr:${bo.npub}`]));
    expect(screen.queryByTestId("composer-reply")).toBeNull();
  });
});

describe("the card", () => {
  async function received(text: string) {
    await show(ana);
    await say(text);
  }

  it("shows the person's photo and name, and Message, in place of the text", async () => {
    await received(`nostr:${cleo.npub}`);
    const card = within(await screen.findByTestId("contact-card"));
    await waitFor(() => expect(card.getByTestId("contact-card-name").textContent).toBe("Cleo Hart"));
    expect(card.getByText("Contact")).toBeTruthy();
    // Their photo, from the back end, over the initials.
    expect(card.getByTestId("avatar-picture").getAttribute("src")).toMatch(/^data:image\//);
    expect(card.getByTestId("contact-card-message").textContent).toBe("Message");
    expect(screen.queryByText(`nostr:${cleo.npub}`)).toBeNull();
  });

  it("opens the person's profile", async () => {
    await received(`nostr:${cleo.npub}`);
    fireEvent.click(await screen.findByTestId("contact-card-open"));
    await waitFor(() => expect(screen.getByTestId("profile-sheet")).toBeTruthy());
    await waitFor(() => expect(within(screen.getByTestId("profile-sheet")).getByTestId("profile-name").textContent).toBe("Cleo Hart"));
  });

  it("Message opens the chat with the person", async () => {
    // In the fake, the chat of two with Cleo is titled Ben.
    await show(neighbours);
    await say(`nostr:${cleo.npub}`);
    fireEvent.click(await screen.findByTestId("contact-card-message"));
    // As from New chat: the chats there are with them, to go on with one (or start another).
    const chooser = within(await screen.findByTestId("conversation-chooser"));
    fireEvent.click(chooser.getByTestId(`choice-${groupId("Ben")}`));
    await waitFor(() => expect(screen.getByTestId("chat-title").textContent).toBe("Ben"));
    expect(screen.queryByTestId("contact-start-prompt")).toBeNull();
  });

  it("names somebody without a profile by their short key, with no initials, and of oneself offers no Message", async () => {
    await received(`nostr:${eli.npub}`);
    const card = within(await screen.findByTestId("contact-card"));
    expect(card.getByTestId("contact-card-name").textContent).toMatch(/^npub1.*…/);
    cleanup();
    await received(`nostr:${self.npub}`);
    await screen.findByTestId("contact-card");
    expect(screen.queryByTestId("contact-card-message")).toBeNull();
  });

  it("is not drawn for text around a person, which stays a message", async () => {
    await received(`This is Cleo: nostr:${cleo.npub}`);
    await waitFor(() => expect(screen.getAllByTestId("message").length).toBeGreaterThan(0));
    expect(cards()).toEqual([]);
  });

  it("is drawn in a group as well", async () => {
    await show(neighbours);
    await say(`nostr:${dani.npub}`);
    expect(await screen.findByTestId("contact-card")).toBeTruthy();
  });
});
