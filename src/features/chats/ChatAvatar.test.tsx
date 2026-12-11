// SPDX-License-Identifier: AGPL-3.0-only
// A chat's avatar (#505, board 7.4.8 A "Overlap means group", Brian's decision of 11 December 2026): one circle is one
// person, two overlapping circles a group. The group's own picture in front of a plain circle; else the first two members
// other than the account, in the order MDK lists them; a group of two that member and the account; the note to self its
// bookmark.
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import type { CachedIdentity, PresentedChatRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { avatarSrc, profilePictureSrc } from "../../backend/people";
import { personTone } from "../../ui";
import { ChatAvatar } from "./ChatAvatar";
import { fakeAvatarAsset } from "./fixtures";
import { faceIdsOf, faceStoreOf } from "./groupFaces";
import { makeNoteToSelf } from "./noteToSelf";

const [me, bo, cleo, dani] = fakePeople;
if (!me || !bo || !cleo || !dani) throw new Error("the fake knows too few people");
const ownPicture = "https://pictures.example/emil.jpg";
const self: Account = {
  accountRef: me.accountIdHex,
  accountIdHex: me.accountIdHex,
  displayName: "Emil Dahl",
  pictureUrl: ownPicture,
  signedOut: false,
};

/** What this device knows of each person's profile, as `cachedIdentities` answers it. */
type Profiles = Record<string, { name: string | null; pictureUrl: string | null }>;

let backend: FakeBackend;
let scopeId = "";

/** The chat the probe draws. */
let shown: { chat: PresentedChatRow; size: number } | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function draw(chat: PresentedChatRow, size = 52) {
  act(() => {
    shown = { chat, size };
    for (const listener of listeners) listener();
  });
}

function Probe() {
  const drawn = useSyncExternalStore(subscribe, () => shown);
  return <div data-testid="probe">{drawn && <ChatAvatar chat={drawn.chat} size={drawn.size} />}</div>;
}

async function show(profiles: Profiles = {}) {
  backend = createFakeBackend({}, { seedChats: () => [] });
  const cached = backend.commands.cachedIdentities;
  backend.commands.cachedIdentities = async (ids) => {
    const answer = await cached(ids);
    if (answer.status !== "ok") return answer;
    return {
      ...answer,
      data: answer.data.map((identity): CachedIdentity => {
        const profile = profiles[identity.requestedId];
        return profile ? { ...identity, resolvedName: profile.name, pictureUrl: profile.pictureUrl } : identity;
      }),
    };
  };
  const screens: Screens = {
    sections: { ...appScreens.sections, chats: { ...appScreens.sections.chats, List: () => <Probe /> } },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={screens} accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("probe");
  scopeId = (await unwrap(backend.commands.activateAccountScope(self.accountIdHex))).scopeId;
}

async function group(name: string, members: string[]): Promise<PresentedChatRow> {
  let id = "";
  await act(async () => {
    const { created } = await unwrap(
      backend.commands.createGroup(scopeId, name, members, {
        description: null,
        initialImage: null,
        disappearingMessageSecs: 0,
      }),
    );
    id = created?.groupIdHex ?? "";
  });
  const chat = await unwrap(backend.commands.presentedChatListRow(scopeId, id));
  if (!chat) throw new Error("no row");
  return chat;
}

const probe = () => screen.getByTestId("probe");
const faces = () => screen.findByTestId("chat-avatar-group-faces");
const back = (pair: HTMLElement) => pair.querySelector<HTMLElement>(".ui-avatar-pair-back > .ui-avatar");
const front = (pair: HTMLElement) => pair.querySelector<HTMLElement>(".ui-avatar-pair-front > .ui-avatar");
const pictureOf = (avatar: HTMLElement | null) => avatar?.querySelector("img")?.getAttribute("src") ?? null;
const pictured = (address: string) => profilePictureSrc(backend, scopeId, address);
const box = (element: Element | null) => (element as HTMLElement | null)?.style.width;

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 390;
  shown = null;
});
afterEach(cleanup);

describe("which two faces", () => {
  const own = "aa";
  it("are the first two members other than the account, in the order MDK lists them", () => {
    expect(faceIdsOf([own, "b", "c", "d"], own)).toEqual(["b", "c"]);
    expect(faceIdsOf(["b", own, "c"], own)).toEqual(["b", "c"]);
    expect(faceIdsOf(["B", "AA", "c"], own)).toEqual(["B", "c"]);
  });

  it("are that member and the account in a group of two, and none in a group of one", () => {
    expect(faceIdsOf([own, "b"], own)).toEqual(["b", own]);
    expect(faceIdsOf([own], own)).toEqual([]);
  });
});

const withPicture = (chat: PresentedChatRow): PresentedChatRow => ({
  ...chat,
  avatarAsset: fakeAvatarAsset(chat.row.groupIdHex),
});

describe("a chat's avatar", () => {
  it("is one circle for a person, 52 wide in the phone's list", async () => {
    await show({ [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null } });
    let id = "";
    await act(async () => {
      id = await unwrap(backend.commands.startDirectConversation(scopeId, bo.accountIdHex, 0));
    });
    const chat = await unwrap(backend.commands.presentedChatListRow(scopeId, id));
    if (!chat) throw new Error("no row");
    draw(chat);
    await waitFor(() => expect(probe().querySelectorAll(".ui-avatar")).toHaveLength(1));
    expect(probe().querySelector(".ui-avatar-pair")).toBeNull();
    expect(box(probe().querySelector(".ui-avatar"))).toBe("52px");
  });

  it("is the group's own picture, 44 of 52, at the bottom left in front of a plain circle", async () => {
    await show();
    draw(withPicture(await group("Climbing", [bo.accountIdHex, cleo.accountIdHex])));
    const pair = await screen.findByTestId("chat-avatar-group-picture");
    expect(box(pair)).toBe("52px");
    expect(pictureOf(front(pair))).toBe(avatarSrc(backend, scopeId, fakeAvatarAsset(shown?.chat.row.groupIdHex ?? "")));
    expect(box(front(pair))).toBe("44px");
    expect(back(pair)?.classList.contains("ui-avatar-back")).toBe(true);
    expect(box(back(pair))).toBe("44px");
    // A group with a picture asks nobody for its members.
    expect(backend.calls("groupMemberIdsPage")).toEqual([]);
  });

  it("is two members' pictures, 32 of 52, the first who joined in front with a ring", async () => {
    await show({
      [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: "https://pictures.example/bo.png" },
      [cleo.accountIdHex]: { name: "Cleo Hart", pictureUrl: "https://pictures.example/cleo.png" },
      [dani.accountIdHex]: { name: "Dani Roe", pictureUrl: "https://pictures.example/dani.png" },
    });
    draw(await group("Climbing", [bo.accountIdHex, cleo.accountIdHex, dani.accountIdHex]));
    const pair = await faces();
    expect(pair.classList.contains("ui-avatar-pair-ring")).toBe(true);
    expect(pictureOf(front(pair))).toBe(pictured("https://pictures.example/bo.png"));
    expect(pictureOf(back(pair))).toBe(pictured("https://pictures.example/cleo.png"));
    expect(box(front(pair))).toBe("32px");
    expect(box(back(pair))).toBe("32px");
  });

  it("is two members' initials in their colours when neither has a picture", async () => {
    await show({
      [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null },
      [cleo.accountIdHex]: { name: "Cleo Hart", pictureUrl: null },
    });
    draw(await group("Climbing", [bo.accountIdHex, cleo.accountIdHex]));
    const pair = await faces();
    await waitFor(() => expect(front(pair)?.textContent).toBe("BM"));
    expect(back(pair)?.textContent).toBe("CH");
    expect(pictureOf(front(pair))).toBeNull();
    expect(pictureOf(back(pair))).toBeNull();
    expect(front(pair)?.className).toContain(`ui-avatar-${personTone(bo.accountIdHex)}`);
    expect(back(pair)?.className).toContain(`ui-avatar-${personTone(cleo.accountIdHex)}`);
  });

  it("is a picture and initials when only one of the two has a picture", async () => {
    await show({
      [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null },
      [cleo.accountIdHex]: { name: "Cleo Hart", pictureUrl: "https://pictures.example/cleo.png" },
    });
    draw(await group("Climbing", [bo.accountIdHex, cleo.accountIdHex]));
    const pair = await faces();
    await waitFor(() => expect(front(pair)?.textContent).toBe("BM"));
    expect(pictureOf(front(pair))).toBeNull();
    expect(pictureOf(back(pair))).toBe(pictured("https://pictures.example/cleo.png"));
  });

  it("is the other member and the account in a group of two", async () => {
    await show({ [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null } });
    draw(await group("Two of us", [bo.accountIdHex]));
    const pair = await faces();
    await waitFor(() => expect(front(pair)?.textContent).toBe("BM"));
    // The account's own picture, behind.
    expect(pictureOf(back(pair))).toBe(pictured(ownPicture));
    expect(back(pair)?.textContent).toContain("ED");
  });

  it("is the bookmark for the note to self, and no faces", async () => {
    await show();
    let id = "";
    await act(async () => {
      id = await makeNoteToSelf(backend.commands, scopeId, self.accountIdHex);
    });
    const chat = await unwrap(backend.commands.presentedChatListRow(scopeId, id));
    if (!chat) throw new Error("no row");
    draw(chat);
    await waitFor(() => expect(probe().querySelector(".ui-avatar-green")).not.toBeNull());
    expect(probe().querySelector(".ui-avatar-pair")).toBeNull();
  });

  it("keeps the group's icon for a group with nobody else in it", async () => {
    await show();
    draw(await group("Just me", []));
    await waitFor(() => expect(backend.calls("groupMemberIdsPage").length).toBeGreaterThan(0));
    await act(async () => {});
    expect(probe().querySelector(".ui-avatar-pair")).toBeNull();
    expect(probe().querySelectorAll(".ui-avatar")).toHaveLength(1);
  });

  it("keeps the same faces when a newer member writes", async () => {
    await show({
      [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null },
      [cleo.accountIdHex]: { name: "Cleo Hart", pictureUrl: null },
      [dani.accountIdHex]: { name: "Dani Roe", pictureUrl: null },
    });
    const chat = await group("Climbing", [bo.accountIdHex, cleo.accountIdHex, dani.accountIdHex]);
    draw(chat);
    let pair = await faces();
    await waitFor(() => expect(front(pair)?.textContent).toBe("BM"));
    const asked = backend.calls("groupMemberIdsPage").length;
    // Dani, the newest member, writes: the row has a new last message and moves up.
    const lastMessage = { ...(chat.row.lastMessage ?? {}), sender: dani.accountIdHex, timelineAt: chat.row.updatedAt + 60 };
    draw({
      ...chat,
      row: { ...chat.row, updatedAt: chat.row.updatedAt + 60, activitySortAt: chat.row.updatedAt + 60, lastMessage } as PresentedChatRow["row"],
    });
    // The members are read again for the changed row, and the faces are the same.
    await waitFor(() => expect(backend.calls("groupMemberIdsPage").length).toBeGreaterThan(asked));
    await act(async () => {});
    pair = await faces();
    expect(front(pair)?.textContent).toBe("BM");
    expect(back(pair)?.textContent).toBe("CH");
    expect(within(pair).queryByText("DR")).toBeNull();
  });

  it("has the faces of a group read together with one MDK no longer knows", async () => {
    await show({
      [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null },
      [cleo.accountIdHex]: { name: "Cleo Hart", pictureUrl: null },
    });
    const chat = await group("Climbing", [bo.accountIdHex, cleo.accountIdHex]);
    const store = faceStoreOf(backend, scopeId, self.accountIdHex);
    await act(async () => {
      store.check("ab".repeat(32), "1");
      store.check(chat.row.groupIdHex, "1");
    });
    await waitFor(() => expect(store.faces(chat.row.groupIdHex)?.map((face) => face.name)).toEqual(["Bo Marsh", "Cleo Hart"]));
    expect(store.faces("ab".repeat(32))).toBeUndefined();
  });

  it("has the same proportions at 40 in the header and 28 in search", async () => {
    await show({
      [bo.accountIdHex]: { name: "Bo Marsh", pictureUrl: null },
      [cleo.accountIdHex]: { name: "Cleo Hart", pictureUrl: null },
    });
    const chat = await group("Climbing", [bo.accountIdHex, cleo.accountIdHex]);
    draw(chat, 40);
    let pair = await faces();
    expect([box(pair), box(front(pair)), box(back(pair))]).toEqual(["40px", "25px", "25px"]);
    draw(chat, 28);
    pair = await faces();
    expect([box(pair), box(front(pair)), box(back(pair))]).toEqual(["28px", "17px", "17px"]);
    draw(withPicture(chat), 40);
    pair = await screen.findByTestId("chat-avatar-group-picture");
    expect([box(pair), box(front(pair))]).toEqual(["40px", "34px"]);
    draw(withPicture(chat), 28);
    pair = await screen.findByTestId("chat-avatar-group-picture");
    expect([box(pair), box(front(pair))]).toEqual(["28px", "24px"]);
  });
});
