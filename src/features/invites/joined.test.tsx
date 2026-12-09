// SPDX-License-Identifier: AGPL-3.0-only
// UI spec P0 card 5 (boards 7.1.9 and 7.1.10) against the fake back end: somebody joins by the account's invite link; the
// inviter gets a toast and a notification, the chat on top of the list marked "New" until it is opened, the line in the
// chat, and quick replies that send an ordinary message and go once anything is sent.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import type { InviteJoined, PresentedChatRow } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { joinedChats, joinedChatsKey, joinedPreview, joinedReplies, joinerName } from "./joined";
import { wordJoined } from "./InviteJoinedNotices";

const self = fakePeople[0]?.accountIdHex ?? "";
/** Somebody the account has no chat with, as who opens the link usually is. */
const directPeers = new Set(seedChats(self).flatMap(({ presentation }) => presentation.peerId ?? []));
const stranger = fakePeople.slice(1).find(({ accountIdHex }) => !directPeers.has(accountIdHex))?.accountIdHex ?? "";

let backend: FakeBackend;

async function show(prepare?: (fake: FakeBackend) => void) {
  backend = createFakeBackend();
  prepare?.(backend);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          accounts={{
            load: async () => [{ accountRef: self, accountIdHex: self, displayName: "Emil Dahl", signedOut: false }],
          }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("chats");
  // The active account's scope is open: the fake knows whose link it is.
  await waitFor(() => expect(backend.calls("invites").length).toBeGreaterThan(0));
}

/** Mor opens the link and the app accepts her request. Answers the chat's id. */
function join(forName: string | null = "Mor", joiner = stranger): string {
  const token = backend.inviting.invite(forName) ?? "";
  const heard: InviteJoined[] = [];
  const stop = backend.listen("inviteJoined", (joined) => void heard.push(joined));
  act(() => {
    expect(backend.inviting.join(token, joiner)).toBe(true);
  });
  void stop.then((unlisten) => unlisten());
  return heard[0]?.groupIdHex ?? "";
}

const rowOf = (groupIdHex: string) => screen.findByTestId(`chat-${groupIdHex}`);
/** The first chat that is not pinned: pinned chats stay above every other, as in White Noise's list. */
const firstRow = () =>
  [...screen.getByTestId("chat-scroller").querySelectorAll<HTMLElement>("button.chat-open")].find(
    (row) => !row.querySelector('[aria-label="Pinned"]'),
  );

async function openChat(groupIdHex: string) {
  fireEvent.click(await rowOf(groupIdHex));
  return screen.findByTestId("conversation");
}

beforeEach(() => {
  toasts.dismiss();
  localStorage.clear();
});
afterEach(cleanup);

describe("when somebody joins by the account's invite link", () => {
  it("says so in a toast", async () => {
    await show();
    join();
    const toast = await screen.findByTestId("toast");
    expect(toast.textContent).toContain("Mor joined from your invite");
    expect(toast.className).toContain("ui-toast-success");
  });

  it("shows a notification with the same words; generic previews name nobody", async () => {
    await show();
    const groupIdHex = join();
    await waitFor(() => expect(backend.calls("showDesktopNotification")).toHaveLength(1));
    expect(backend.calls("showDesktopNotification")[0]?.[0]).toEqual({
      identifier: `invite-joined:${self}:${groupIdHex}`,
      title: "Someone joined from your invite",
      body: "Say hello.",
    });
  });

  it("names them in the notification when previews show who it is", async () => {
    await show((fake) => void fake.commands.setNotificationPreviewMode("senderOnly"));
    join();
    await waitFor(() => expect(backend.calls("showDesktopNotification")).toHaveLength(1));
    expect(backend.calls("showDesktopNotification")[0]?.[0]?.title).toBe("Mor joined from your invite");
  });

  it("shows no notification while the account's notifications are off, but the toast still", async () => {
    await show((fake) => void fake.commands.setLocalNotificationsEnabled(self, false));
    join();
    expect((await screen.findByTestId("toast")).textContent).toContain("Mor joined from your invite");
    await waitFor(() => expect(backend.calls("notificationSettings").length).toBeGreaterThan(0));
    expect(backend.calls("showDesktopNotification")).toHaveLength(0);
  });

  it("puts the chat on top of the list, says to say hello, and marks it New; no request", async () => {
    await show();
    const groupIdHex = join();
    const row = await rowOf(groupIdHex);
    await waitFor(() => expect(firstRow()).toBe(row));
    expect(within(row).getByTestId("row-preview-text").textContent).toBe("Joined from your invite. Say hello.");
    expect(within(row).getByTestId("chat-row-new").textContent).toBe("New");
    expect(within(row).queryByText("Request")).toBeNull();
  });

  it("is New until the chat is opened, and no longer after", async () => {
    await show();
    const groupIdHex = join();
    expect(within(await rowOf(groupIdHex)).getByTestId("chat-row-new")).toBeTruthy();
    await openChat(groupIdHex);
    await waitFor(() => expect(within(screen.getByTestId(`chat-${groupIdHex}`)).queryByTestId("chat-row-new")).toBeNull());
    expect(joinedChats.get(self, groupIdHex)?.fresh).toBe(false);
  });
});

describe("the chat they joined", () => {
  it("starts with the system line above the encryption line", async () => {
    await show();
    const conversation = await openChat(join());
    const joinedLine = await within(conversation).findByTestId("invite-joined-line");
    const encrypted = within(conversation).getByTestId("encrypted-line");
    expect(joinedLine.textContent).toBe("Mor joined from your invite link");
    expect(encrypted.textContent).toBe("Messages and calls here are end-to-end encrypted");
    expect(joinedLine.compareDocumentPosition(encrypted) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(conversation).queryByText("No messages yet")).toBeNull();
  });

  it("offers Hi Mor! and You made it above the message field", async () => {
    await show();
    const conversation = await openChat(join());
    const replies = await within(conversation).findByTestId("quick-replies");
    expect(within(replies).getAllByTestId("quick-reply").map((reply) => reply.textContent)).toEqual([
      "Hi Mor!",
      "You made it",
    ]);
    expect(replies.compareDocumentPosition(within(conversation).getByTestId("composer"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("sends a quick reply as an ordinary message, and the replies go", async () => {
    await show();
    const groupIdHex = join();
    const conversation = await openChat(groupIdHex);
    const [hi] = await within(conversation).findAllByTestId("quick-reply");
    await waitFor(() => expect(hi?.hasAttribute("disabled")).toBe(false));
    fireEvent.click(hi as HTMLElement);
    await waitFor(() => expect(backend.calls("sendTextWithClientToken").map(([, group, text]) => [group, text])).toEqual([
      [groupIdHex, "Hi Mor!"],
    ]));
    expect(within(conversation).queryByTestId("quick-replies")).toBeNull();
    expect(await within(conversation).findByText("Hi Mor!")).toBeTruthy();
    // The line stays at the start of the chat.
    expect(within(conversation).getByTestId("invite-joined-line")).toBeTruthy();
  });

  it("loses its quick replies once anything is sent, also what was typed", async () => {
    await show();
    const conversation = await openChat(join());
    await within(conversation).findByTestId("quick-replies");
    const field = within(conversation).getByRole("textbox");
    fireEvent.change(field, { target: { value: "Welcome!" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(await within(conversation).findByText("Welcome!")).toBeTruthy();
    await waitFor(() => expect(within(conversation).queryByTestId("quick-replies")).toBeNull());
  });

  it("keeps its quick replies when only they wrote", async () => {
    await show();
    const groupIdHex = join();
    act(() => void backend.receiveMessage(groupIdHex, "Hello, I'm here"));
    const conversation = await openChat(groupIdHex);
    expect(await within(conversation).findByText("Hello, I'm here")).toBeTruthy();
    expect(within(conversation).getByTestId("quick-replies")).toBeTruthy();
  });
});

describe("a chat joined while the page did not listen", () => {
  it("is known from the account's used invites: the line, not New", async () => {
    let groupIdHex = "";
    await show();
    groupIdHex = join("Bo");
    cleanup();
    localStorage.clear();
    toasts.dismiss();
    // The same back end, a new page: the event was told to the page before.
    render(
      <StrictMode>
        <BackendProvider backend={backend}>
          <App
            accounts={{
              load: async () => [{ accountRef: self, accountIdHex: self, displayName: "Emil Dahl", signedOut: false }],
            }}
          />
        </BackendProvider>
      </StrictMode>,
    );
    const row = await rowOf(groupIdHex);
    await waitFor(() =>
      expect(within(row).getByTestId("row-preview-text").textContent).toBe("Joined from your invite. Say hello."),
    );
    expect(within(row).queryByTestId("chat-row-new")).toBeNull();
    const conversation = await openChat(groupIdHex);
    expect((await within(conversation).findByTestId("invite-joined-line")).textContent).toBe(
      "Bo joined from your invite link",
    );
  });
});

describe("the rules", () => {
  it("name the joiner by the nickname, whom the invite was for, then their profile", () => {
    expect(joinerName({ nickname: "Mum", forName: "Mor", profileName: "Mette" })).toBe("Mum");
    expect(joinerName({ nickname: " ", forName: "Mor", profileName: "Mette" })).toBe("Mor");
    expect(joinerName({ forName: null, profileName: "Mette" })).toBe("Mette");
    expect(joinerName({})).toBeNull();
  });

  it("greet without a name when there is none", () => {
    expect(joinedReplies(null, t)).toEqual(["Hi!", "You made it"]);
    expect(wordJoined({ accountIdHex: "A", groupIdHex: "B", joinerAccountIdHex: "c", forName: null }, null, false, t))
      .toEqual({ identifier: "invite-joined:a:b", title: "Someone joined from your invite", body: "Say hello." });
  });

  it("leave a draft's preview and a departure's to the row", () => {
    const joined = { joinerAccountIdHex: stranger, forName: "Mor", fresh: true };
    const [base] = seedChats(self);
    if (!base) throw new Error("no chats");
    const empty = { ...base, row: { ...base.row, lastMessage: null }, preview: { type: "empty" } } as PresentedChatRow;
    expect(joinedPreview(empty, joined, t)).toBe("Joined from your invite. Say hello.");
    expect(joinedPreview(empty, null, t)).toBeNull();
    const draft = {
      ...empty,
      preview: { type: "draft", draft: { text: "Hej", attachmentKind: null, attachmentCount: 0 } },
    } as PresentedChatRow;
    expect(joinedPreview(draft, joined, t)).toBeNull();
    const left = { ...empty, row: { ...empty.row, selfMembership: "left" } } as PresentedChatRow;
    expect(joinedPreview(left, joined, t)).toBeNull();
  });

  it("keep nothing that cannot be read", () => {
    localStorage.setItem(joinedChatsKey, "{not json");
    expect(joinedChats.get(self, "aa")).toBeNull();
    localStorage.setItem(joinedChatsKey, JSON.stringify({ [`${self}:aa`]: { fresh: "yes" } }));
    expect(joinedChats.get(self, "aa")).toBeNull();
  });
});
