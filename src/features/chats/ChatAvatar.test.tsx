// SPDX-License-Identifier: AGPL-3.0-only
// A chat's avatar: a person is a round seal and a group a square stamp, so that a group is never taken for a person (what
// #505 is for). Without a picture each has a print of its own; the note to self has its bookmark.
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import type { PresentedChatRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { avatarSrc } from "../../backend/people";
import { stampOf } from "../../ui/stamp";
import { ChatAvatar } from "./ChatAvatar";
import { fakeAvatarAsset } from "./fixtures";
import { makeNoteToSelf } from "./noteToSelf";

const [me, bo, cleo] = fakePeople;
if (!me || !bo || !cleo) throw new Error("the fake knows too few people");
const self: Account = { accountRef: me.accountIdHex, accountIdHex: me.accountIdHex, displayName: "Emil Dahl", pictureUrl: null, signedOut: false };

let backend: FakeBackend;
let scopeId = "";

/** Draws the chat that `make` answers, in the app. */
async function draw(make: () => Promise<string>, size = 52, change: (chat: PresentedChatRow) => PresentedChatRow = (chat) => chat) {
  const chat = await unwrap(backend.commands.presentedChatListRow(scopeId, await make()));
  if (!chat) throw new Error("no row");
  const Probe = () => <div data-testid="probe"><ChatAvatar chat={change(chat)} size={size} /></div>;
  const screens: Screens = { sections: { ...appScreens.sections, chats: { ...appScreens.sections.chats, List: Probe } } };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={screens} accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("probe");
  return chat;
}

const avatar = () => screen.getByTestId("probe").querySelector<HTMLElement>(".ui-avatar");
const group = (name: string, members: string[]) => async () =>
  (await unwrap(backend.commands.createGroup(scopeId, name, members, { description: null, initialImage: null, disappearingMessageSecs: 0 }))).created
    ?.groupIdHex ?? "";

beforeEach(async () => {
  localStorage.clear();
  window.innerWidth = 390;
  backend = createFakeBackend({}, { seedChats: () => [] });
  scopeId = (await unwrap(backend.commands.activateAccountScope(self.accountIdHex))).scopeId;
});
afterEach(cleanup);

describe("a chat's avatar", () => {
  it("is a round seal for a person, printed by their key", async () => {
    await draw(() => unwrap(backend.commands.startDirectConversation(scopeId, bo.accountIdHex, 0)));
    const { pattern, ink } = stampOf(bo.accountIdHex);
    expect(avatar()?.classList.contains("ui-avatar-group")).toBe(false);
    expect(avatar()?.dataset.print).toBe(`${pattern} ${ink}`);
    expect(avatar()?.style.width).toBe("52px");
  });

  it("is a stamp for a group, printed by its id, and asks nobody for the members", async () => {
    const chat = await draw(group("Climbing", [bo.accountIdHex, cleo.accountIdHex]), 40);
    const { pattern, ink } = stampOf(chat.row.groupIdHex);
    expect(avatar()?.classList.contains("ui-avatar-group")).toBe(true);
    expect(avatar()?.dataset.print).toBe(`${pattern} ${ink}`);
    expect(avatar()?.style.width).toBe("40px");
    expect(backend.calls("groupMemberIdsPage")).toEqual([]);
  });

  it("is a stamp for a group of two as well, and for one with nobody else in it", async () => {
    await draw(group("Two of us", [bo.accountIdHex]));
    expect(avatar()?.classList.contains("ui-avatar-group")).toBe(true);
    cleanup();
    await draw(group("Just me", []));
    expect(avatar()?.classList.contains("ui-avatar-group")).toBe(true);
  });

  it("is the group's own picture on the stamp", async () => {
    const chat = await draw(group("Climbing", [bo.accountIdHex]), 52, (row) => ({ ...row, avatarAsset: fakeAvatarAsset(row.row.groupIdHex) }));
    expect(avatar()?.classList.contains("ui-avatar-group")).toBe(true);
    await waitFor(() =>
      expect(avatar()?.querySelector("img")?.getAttribute("src")).toBe(avatarSrc(backend, scopeId, fakeAvatarAsset(chat.row.groupIdHex))),
    );
  });

  it("is the bookmark for the note to self", async () => {
    await draw(() => makeNoteToSelf(backend.commands, scopeId, self.accountIdHex));
    await waitFor(() => expect(avatar()?.classList.contains("ui-avatar-green")).toBe(true));
    expect(avatar()?.querySelector("svg")).not.toBeNull();
  });
});
