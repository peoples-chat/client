// SPDX-License-Identifier: AGPL-3.0-only
// The note to self in the chat list (#395, board 7.1.8): pinned, the bookmark, its title and hint, and no Leave.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { ChatList } from "./ChatList";
import { makeNoteToSelf, noteToSelfName } from "./noteToSelf";

const [ava, bo] = fakePeople;
if (!ava || !bo) throw new Error("the fake knows too few people");
const self: Account = { accountRef: ava.accountIdHex, accountIdHex: ava.accountIdHex, displayName: "Ava", signedOut: false };

let backend: FakeBackend;

/** A new profile's list, with its first steps. */
async function show() {
  backend = createFakeBackend({}, { seedChats: () => [] });
  const screens: Screens = {
    sections: {
      ...appScreens.sections,
      chats: {
        ...appScreens.sections.chats,
        List: ({ collapsed }) => (
          <ChatList collapsed={collapsed} firstSteps={{ invite: () => {}, linkDevice: () => {} }} />
        ),
      },
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={screens} accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("first-invite");
  const [scopeId = ""] = backend.calls("openChatListWindow")[0] ?? [];
  return scopeId as string;
}

async function note(scopeId: string) {
  let id = "";
  await act(async () => {
    id = await makeNoteToSelf(backend.commands, scopeId, self.accountIdHex);
  });
  return id;
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});
afterEach(cleanup);

describe("the note to self in the list", () => {
  it("is pinned, with the bookmark, its title and the hint while it is empty, beside the first steps", async () => {
    const scopeId = await show();
    const id = await note(scopeId);
    const row = await screen.findByTestId(`chat-${id}`);
    await waitFor(() => expect(within(row).getByTestId("row-preview-text").textContent).toBe("Write yourself a note, a link or a photo"));
    expect(within(row).getByText("Note to self")).toBeTruthy();
    expect(within(row).getByLabelText("Pinned")).toBeTruthy();
    expect(row.querySelector(".ui-avatar-green")).not.toBeNull();
    // The first steps stay while it is the only chat (m-chats-first).
    expect(screen.getByTestId("first-invite")).toBeTruthy();
    expect(screen.getByTestId("first-link")).toBeTruthy();
    expect(screen.queryByText("No chats yet")).toBeNull();
  });

  it("offers no Leave, where a group of the same name with somebody else does", async () => {
    const scopeId = await show();
    const id = await note(scopeId);
    let other = "";
    await act(async () => {
      const { created } = await unwrap(backend.commands.createGroup(scopeId, noteToSelfName, [bo.accountIdHex], {}));
      other = created?.groupIdHex ?? "";
    });
    const otherRow = await screen.findByTestId(`chat-${other}`);
    // A group with somebody else is not the note: the usual hint, and "Get set up" goes (#396).
    await waitFor(() => expect(screen.queryByTestId("get-set-up")).toBeNull());
    expect(within(otherRow).getByTestId("row-preview-text").textContent).toBe("No messages yet");

    fireEvent.contextMenu(await screen.findByTestId(`chat-${id}`));
    const menu = await screen.findByTestId("chat-menu");
    expect(within(menu).queryByTestId("action-leave")).toBeNull();
    expect(within(menu).getByTestId("action-mute")).toBeTruthy();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("chat-menu")).toBeNull());

    fireEvent.contextMenu(otherRow);
    expect(within(await screen.findByTestId("chat-menu")).getByTestId("action-leave")).toBeTruthy();
  });
});
