// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { useApp } from "../../app/context";
import type { Navigation } from "../../app/navigation";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../backend/fake";
import { type FakeChat, seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { resetForgetOldFolders } from "./ChatFilter";
import { ChatList } from "./ChatList";
import type { FirstSteps } from "./FirstRun";
import { chatId, designChats, fakeChat, manyChats } from "./fixtures";
import { setKeepMutedArchived } from "./preferences";

// Searches wait for a pause in the typing; a busy machine makes the wait longer.
configure({ asyncUtilTimeout: 4000 });

const account = (index: number): Account => {
  const accountIdHex = fakePeople[index]?.accountIdHex ?? "";
  return { accountRef: accountIdHex, accountIdHex, displayName: "Emil Dahl", signedOut: false };
};
const self = account(0);

let backend: FakeBackend;
let navigation: Navigation;

function show(chats: FakeChat[], options: { firstSteps?: FirstSteps; before?: () => void; accounts?: Account[] } = {}) {
  backend = createFakeBackend({}, { seedChats: () => chats });
  options.before?.();
  const screens: Screens = {
    sections: {
      ...appScreens.sections,
      chats: {
        ...appScreens.sections.chats,
        List: function List({ collapsed }) {
          navigation = useApp().navigation;
          return <ChatList collapsed={collapsed} firstSteps={options.firstSteps} />;
        },
      },
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={screens} accounts={{ load: async () => options.accounts ?? [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
}

const row = (number: number) => screen.findByTestId(`chat-${chatId(number)}`);
const titles = () => within(screen.getByRole("list", { name: "Chats" })).getAllByRole("listitem").map((item) => item.dataset.id);
/** A screen or so; not past the end, where jsdom does not stop. */
async function down(scroller: HTMLElement) {
  scroller.scrollTop += 38 * 76;
  await act(async () => void fireEvent.scroll(scroller));
  await act(() => new Promise((done) => setTimeout(done, 200)));
}
const press = (id: string) => fireEvent.click(screen.getByTestId(id));

async function openMenu(number: number) {
  fireEvent.contextMenu(await row(number));
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.useRealTimers();
});

describe("the list", () => {
  it("shows the chats in MDK's order and follows them", async () => {
    show(designChats());
    await row(1);
    // The archived chat 9 is behind the Archived row; the groups you left (10, 11) stay in the list.
    expect(titles()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 11].map(chatId));
    const [scopeId = ""] = backend.calls("openChatListWindow")[0] ?? [];
    await act(async () => void (await backend.commands.setChatPinned(scopeId, chatId(8), true)));
    await waitFor(() => expect(titles()[0]).toBe(chatId(8)));
  });

  it("shows a request with the design's preview and a Request label in place of a + (5.2.1)", async () => {
    show(designChats());
    const request = await row(3);
    expect(request.textContent).toContain("Karen Winther");
    expect(request.textContent).toContain("Wants to chat with you");
    const label = request.querySelector(".ui-badge");
    expect(label?.textContent).toBe("Request");
    expect(label?.querySelector("svg")).toBeNull();
    // An unread chat keeps its count.
    expect((await row(2)).querySelector(".ui-badge")?.textContent).toBe("2");
  });

  it("leaves out a request from somebody blocked, as MDK hides it, and shows it again when unblocked", async () => {
    show(designChats());
    await row(3);
    const karen = "3".padStart(64, "0");
    act(() => backend.setBlockedUsers([karen]));
    await waitFor(() => expect(screen.queryByTestId(`chat-${chatId(3)}`)).toBeNull());
    expect(titles()).not.toContain(chatId(3));
    act(() => backend.setBlockedUsers([]));
    await row(3);
  });

  it("says where a row is in the list", async () => {
    show(designChats());
    const item = (await row(2)).closest("li");
    expect(item?.getAttribute("aria-posinset")).toBe("2");
    expect(item?.getAttribute("aria-setsize")).toBe("10");
  });

  it("opens a chat", async () => {
    show(designChats());
    fireEvent.click(await row(2));
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Familien");
    expect((await row(2)).getAttribute("aria-current")).toBe("true");
    expect(navigation.state().items.chats).toBe(chatId(2));
  });

  it("draws a part of a long list and pages to the rest", async () => {
    show(manyChats(120));
    await row(1);
    expect(titles().length).toBeLessThan(40);
    const scroller = screen.getByTestId("chat-scroller");
    scroller.scrollTop = 45 * 76;
    fireEvent.scroll(scroller);
    await row(52);
    await waitFor(() => expect(backend.calls("pageChatListWindow").map(([, , direction]) => direction)).toEqual(["forward"]));
    expect(screen.queryByTestId(`chat-${chatId(1)}`)).toBeNull();
  });

  it("tells the window which row is looked at once the scrolling stops", async () => {
    show(manyChats(120));
    await row(1);
    vi.useFakeTimers();
    const scroller = screen.getByTestId("chat-scroller");
    scroller.scrollTop = 10 * 76;
    fireEvent.scroll(scroller);
    act(() => void vi.advanceTimersByTime(149));
    expect(backend.calls("setChatListWindowAnchor")).toEqual([]);
    await act(async () => void vi.advanceTimersByTime(1));
    expect(backend.calls("setChatListWindowAnchor").map(([, , id]) => id)).toEqual([chatId(11)]);
  });

  it("returns to the newest chats, also when scrolling there is heard before the answer", async () => {
    show(manyChats(500));
    await row(1);
    const scroller = screen.getByTestId("chat-scroller");
    for (let step = 0; step < 20 && !screen.queryByTestId("return-to-newest"); step += 1) await down(scroller);
    const gate = backend.hold("returnChatListWindowToTop");
    const pages = backend.calls("pageChatListWindow").length;
    const anchors = backend.calls("setChatListWindowAnchor").length;
    press("return-to-newest");
    fireEvent.scroll(scroller);
    await act(() => new Promise((done) => setTimeout(done, 200)));
    await act(async () => gate.release());
    await row(1);
    expect(scroller.scrollTop).toBe(0);
    expect(backend.calls("pageChatListWindow").length).toBe(pages);
    expect(backend.calls("setChatListWindowAnchor").length).toBe(anchors);
  }, 12_000);

  it("keeps its place on a phone while a chat is open over it", async () => {
    window.innerWidth = 390;
    show(manyChats(500));
    await row(1);
    const scroller = screen.getByTestId("chat-scroller");
    for (let step = 0; step < 20 && !screen.queryByTestId("return-to-newest"); step += 1) await down(scroller);
    await down(scroller);
    const [, second = ""] = titles();
    const place = () => Number.parseFloat(screen.getByTestId(`chat-${second}`).closest("li")?.style.top ?? "") - scroller.scrollTop;
    const was = place();
    const pages = backend.calls("pageChatListWindow").length;
    const anchors = backend.calls("setChatListWindowAnchor").length;
    // A last move, and a tap before it is over.
    fireEvent.scroll(scroller);
    fireEvent.click(screen.getByTestId(`chat-${second}`));
    expect(scroller.closest("[hidden]")).not.toBeNull();
    // What a browser says of a hidden scroller.
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    const [scopeId = ""] = backend.calls("openChatListWindow")[0] ?? [];
    await act(async () => void (await backend.commands.setChatPinned(scopeId, chatId(490), true)));
    await act(async () => void (await backend.commands.setGroupArchived(scopeId, chatId(Number.parseInt(second, 16) - 8), true)));
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(backend.calls("pageChatListWindow").length).toBe(pages);
    expect(backend.calls("setChatListWindowAnchor").length).toBe(anchors);
    act(() => navigation.back());
    expect(place()).toBe(was);
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(place()).toBe(was);
    expect(backend.calls("pageChatListWindow").slice(pages).map(([, , direction]) => direction)).not.toContain("backward");
  }, 12_000);

  it("keeps the last bit of scrolling that the browser had not told of when a chat was opened", async () => {
    window.innerWidth = 390;
    show(manyChats(40));
    await row(1);
    const scroller = screen.getByTestId("chat-scroller");
    scroller.scrollTop = 760;
    fireEvent.scroll(scroller);
    const opened = await row(12);
    scroller.scrollTop = 690;
    fireEvent.click(opened);
    scroller.scrollTop = 0;
    act(() => navigation.back());
    expect(scroller.scrollTop).toBe(690);
  });

  it("says that a page failed, keeps its rows, and does not ask again by itself", async () => {
    show(manyChats(120), { before: () => backend.refuse("pageChatListWindow", 9) });
    await row(1);
    press("load-more");
    expect((await screen.findByTestId("page-error")).textContent).toBe("Something went wrong. Please try again.");
    expect(titles().length).toBeGreaterThan(5);
    expect(backend.calls("pageChatListWindow").length).toBe(1);
  });

  it("keeps the row with the focus drawn", async () => {
    show(manyChats(40));
    (await row(1)).focus();
    const scroller = screen.getByTestId("chat-scroller");
    scroller.scrollTop = 30 * 76;
    fireEvent.scroll(scroller);
    await row(35);
    expect(document.activeElement).toBe(await row(1));
  });

  it("is walked with the arrow keys, Home and End", async () => {
    show(manyChats(40));
    (await row(1)).focus();
    const key = (name: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key: name });
    key("ArrowDown");
    expect(document.activeElement).toBe(await row(2));
    key("End");
    expect(document.activeElement).toBe(await row(40));
    key("ArrowUp");
    expect(document.activeElement).toBe(await row(39));
    key("Home");
    key("ArrowUp");
    expect(document.activeElement).toBe(await row(1));
  });

  it("says that it loads, that it failed, and loads again", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    show(designChats(), { before: () => backend.refuse("activateAccountScope", 99) });
    const alert = await within(await screen.findByTestId("list")).findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load chats");
    cleanup();

    show(designChats(), { before: () => (gate = backend.hold("openChatListWindow")) });
    expect((await within(await screen.findByTestId("list")).findByRole("status")).textContent).toBe("Loading…");
    await act(async () => gate?.release());
    await row(1);
    cleanup();

    // The list's window and the pane's three; each twice in strict mode.
    show(designChats(), { before: () => backend.refuse("openChatListWindow", 8) });
    const failed = within(await screen.findByTestId("list"));
    expect((await failed.findByRole("alert")).textContent).toContain("Couldn't load chats");
    fireEvent.click(failed.getByTestId("retry"));
    await row(1);
  });

  // #489: the test owns the clock. A timer may fire a few milliseconds before the wall clock reaches the time it was set
  // for (Node on Linux reads a cached loop time); the row still stops showing the message.
  it.each([0, 5])("shows what expires until it does, with timers that fire %i ms early", async (early) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-10T21:09:00.000Z"));
    // Not a spy: restoreAllMocks would bring the fake back after the real timers.
    const fake = globalThis.setTimeout;
    globalThis.setTimeout = ((run: () => void, ms = 0) => fake(run, Math.max(0, ms - early))) as typeof setTimeout;
    try {
      // Sooner than the list's half-minute tick, as on the runner, where the test failed.
      const expiry = Date.now() + 4000;
      const message = { plaintext: "Hi", retentionSeconds: 60, retentionExpiresAt: expiry / 1000 };
      show([fakeChat({ title: "Astrid", direct: true, message }, 1)]);
      const text = () => screen.queryByTestId(`chat-${chatId(1)}`)?.textContent;
      const advance = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      for (let step = 0; step < 50 && !text(); step += 1) await advance(0);
      expect(text()).toContain("Hi");
      await advance(expiry - 1 - Date.now());
      expect(text()).toContain("Hi");
      await advance(1);
      await advance(0);
      expect(text()).toContain("Message expired");
    } finally {
      cleanup();
      globalThis.setTimeout = fake;
      vi.useRealTimers();
    }
  });

  // ChatsListViewModel.Item.init with BlockedUsersModel.showsBlockedPeerPreview.
  it("does not show a blocked person's last message in a direct chat, and shows it again when unblocked", async () => {
    const peer = (1).toString(16).padStart(64, "0");
    const group = { plaintext: "Dinner on Friday", sender: peer, senderDisplayName: "Astrid" };
    show([fakeChat({ title: "Astrid", direct: true, message: "Call me tonight" }, 1), fakeChat({ title: "Familien", message: group }, 2)]);
    expect((await row(1)).textContent).toContain("Call me tonight");
    act(() => backend.setBlockedUsers([peer]));
    await waitFor(async () => expect((await row(1)).textContent).toContain("You blocked this user"));
    expect((await row(1)).textContent).not.toContain("Call me tonight");
    // A group stays the group's.
    expect((await row(2)).textContent).toContain("Dinner on Friday");
    act(() => backend.setBlockedUsers([]));
    await waitFor(async () => expect((await row(1)).textContent).toContain("Call me tonight"));
  });

  // Design audit P3: the row names a shared person as their card in the chat does, and calls a location a location.
  it("says Contact with the shared person's name, and Location for a shared location", async () => {
    const [, bo, , , eli] = fakePeople;
    const location = "https://www.google.com/maps/search/?api=1&query=52.520008%2C13.404954";
    show([
      fakeChat({ title: "Astrid", direct: true, message: `nostr:${bo?.npub}` }, 1),
      fakeChat({ title: "Jonas", direct: true, message: location }, 2),
      // Eli has published no profile: the row says only what it is.
      fakeChat({ title: "Familien", message: `nostr:${eli?.npub}` }, 3),
    ]);
    const text = async (number: number) => within(await row(number)).getByTestId("row-preview-text").textContent;
    await waitFor(async () => expect(await text(1)).toBe("Contact: Bo Marsh"));
    expect(await text(2)).toBe("Location");
    expect((await row(2)).textContent).not.toContain("google");
    await waitFor(async () => expect((await row(3)).textContent).toContain("Mor: Contact"));
    expect(await text(3)).toBe("Contact");
    expect((await row(3)).textContent).not.toContain("npub");
  });

  // #971: a newly linked device brings the chat, not the other person's profile. ChatsListViewModel.scheduleRowEnrichment
  // and ProfileStore.scheduleProfileRefresh.
  it("fetches the profile of the other person of a direct chat it cannot name, and of nobody else", async () => {
    const peer = fakePeople[1]?.accountIdHex ?? "";
    const known = fakePeople[2]?.accountIdHex ?? "";
    show([
      fakeChat({ title: "", direct: true, message: "Written on the phone", presentation: { titleSource: "peerFallback", peerId: peer } }, 1),
      fakeChat({ title: "Astrid", direct: true, message: "Hi", presentation: { peerId: known } }, 2),
      fakeChat({ title: "Familien", message: "Dinner", presentation: { titleSource: "peerFallback" } }, 3),
    ]);
    expect((await row(1)).textContent).toContain("Unknown user");
    await waitFor(() => expect(backend.calls("refreshProfile")).toEqual([[peer]]));
    // The list changing does not ask again while the profile is fetched or was just found.
    act(() => backend.setBlockedUsers([known]));
    await waitFor(async () => expect((await row(2)).textContent).toContain("You blocked this user"));
    expect(backend.calls("refreshProfile")).toEqual([[peer]]);
  });

  it("is of the active account", async () => {
    show(designChats(), { accounts: [self, account(1)] });
    await row(1);
    expect(backend.calls("activateAccountScope").map(([ref]) => ref)).toContain(self.accountRef);
  });

  it("follows its account into a new scope, and leaves another's alone", async () => {
    show(designChats());
    await row(1);
    const before = backend.calls("activateAccountScope").length;
    await act(async () =>
      backend.emit("accountScopeChanged", { scope: { scopeId: "x", accountIdHex: account(1).accountIdHex } }),
    );
    expect(backend.calls("activateAccountScope").length).toBe(before);
    expect(backend.calls("openChatListWindow").some(([scopeId]) => scopeId === "x")).toBe(false);
    // The scope the event names is taken as it is: nothing is activated again.
    await act(async () => backend.emit("accountScopeChanged", { scope: { scopeId: "y", accountIdHex: self.accountIdHex } }));
    await waitFor(() => expect(backend.calls("openChatListWindow").some(([scopeId]) => scopeId === "y")).toBe(true));
    expect(backend.calls("activateAccountScope").length).toBe(before);
  });
});

describe("the filter (#1079)", () => {
  const chip = (filter: string) => screen.getByTestId(`list-filter-${filter}`);
  const pressed = () =>
    within(screen.getByTestId("list-filters"))
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-pressed") === "true")
      .map((button) => button.textContent);

  it("is All, Direct, Groups and Archived, with All chosen at start", async () => {
    show(designChats());
    await row(1);
    const group = screen.getByRole("group", { name: "Filter chats" });
    expect(within(group).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "All",
      "Direct",
      "Groups",
      "Archived",
    ]);
    expect(pressed()).toEqual(["All"]);
    // Nothing to make, name or order: no menu, no editor, no folder.
    expect(screen.queryByTestId("more-filters")).toBeNull();
    expect(screen.queryByTestId("manage-folders")).toBeNull();
    expect(document.body.textContent?.toLowerCase()).not.toContain("folder");
  });

  it("shows the chats of each filter, as MDK is asked for them", async () => {
    show(designChats());
    await row(1);
    press("list-filter-direct");
    await waitFor(() => expect(titles()).toEqual([1, 3, 4, 5, 6, 7].map(chatId)));
    expect(pressed()).toEqual(["Direct"]);
    expect(backend.calls("openChatListWindow").map(([, query]) => query)).toContainEqual({
      view: "chats",
      filter: [{ type: "condition", condition: "direct" }],
    });
    // A group you left is still a group (s-m-chats-requests), and a chat whose kind is not known stays with the groups.
    press("list-filter-groups");
    await waitFor(() => expect(titles()).toEqual([2, 8, 10, 11].map(chatId)));
    expect(backend.calls("openChatListWindow").map(([, query]) => query)).toContainEqual({
      view: "chats",
      filter: [
        { type: "not", child: 1 },
        { type: "condition", condition: "direct" },
      ],
    });
    press("list-filter-archived");
    await waitFor(() =>
      expect(within(screen.getByRole("list", { name: "Archived" })).getAllByRole("listitem").map((item) => item.dataset.id)).toEqual([
        chatId(9),
      ]),
    );
    press("list-filter-all");
    await waitFor(() => expect(titles()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 10, 11].map(chatId)));
  });

  it("is the only place archived chats show: no Archived row or page", async () => {
    show(designChats());
    await row(1);
    expect(titles()).not.toContain(chatId(9));
    expect(screen.queryByTestId("archived-row")).toBeNull();
    press("list-filter-direct");
    await waitFor(() => expect(titles()).toEqual([1, 3, 4, 5, 6, 7].map(chatId)));
    press("list-filter-groups");
    await waitFor(() => expect(titles()).toEqual([2, 8, 10, 11].map(chatId)));
    press("list-filter-archived");
    expect(await row(9)).toBeTruthy();
    expect(screen.queryByTestId("archived-page")).toBeNull();
  });

  it("archives and unarchives as before: a chat moves between All and Archived", async () => {
    show(designChats());
    await openMenu(1);
    press("action-archive");
    await waitFor(() => expect(titles()).not.toContain(chatId(1)));
    press("list-filter-archived");
    await row(1);
    fireEvent.contextMenu(await row(9));
    press("action-unarchive");
    await waitFor(() => expect(screen.queryByTestId(`chat-${chatId(9)}`)).toBeNull());
    press("list-filter-all");
    await waitFor(() => expect(titles()).toContain(chatId(9)));
    expect(titles()).not.toContain(chatId(1));
  });

  it("opens an archived chat, which stays archived and selected", async () => {
    show(designChats());
    await row(1);
    press("list-filter-archived");
    fireEvent.click(await row(9));
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Old flat");
    expect((await row(9)).getAttribute("aria-current")).toBe("true");
    expect(pressed()).toEqual(["Archived"]);
  });

  it("says in words when a filter holds nothing", async () => {
    show([fakeChat({ title: "Bakers", message: "Hi" }, 1)]);
    await row(1);
    press("list-filter-direct");
    expect((await screen.findByTestId("list-filter-empty-direct")).textContent).toBe("No one-to-one chats");
    press("list-filter-archived");
    expect((await screen.findByTestId("list-filter-empty-archived")).textContent).toBe(
      "No archived chatsChats you archive will appear here.",
    );
    cleanup();
    show([fakeChat({ title: "Astrid", direct: true, message: "Hi" }, 1)]);
    await row(1);
    press("list-filter-groups");
    expect((await screen.findByTestId("list-filter-empty-groups")).textContent).toBe("No groups");
  });

  it("says so when the last archived chat is restored", async () => {
    show(designChats());
    await row(1);
    press("list-filter-archived");
    fireEvent.contextMenu(await row(9));
    press("action-unarchive");
    expect((await screen.findByTestId("list-filter-empty-archived")).textContent).toContain("No archived chats");
  });

  it("puts a declined request (left and archived) under Archived, not in All", async () => {
    // Declining leaves the group and archives it (marmot-app's decline_group_invite).
    show([
      fakeChat({ title: "Astrid", direct: true, message: "Hi" }, 1),
      fakeChat({ title: "Bakers", message: null, row: { selfMembership: "left", archived: true } }, 2),
    ]);
    await row(1);
    expect(titles()).toEqual([chatId(1)]);
    press("list-filter-archived");
    expect((await row(2)).textContent).toContain("You left");
  });

  it("keeps the groups you left or were removed from in the list, saying so", async () => {
    show(designChats());
    const left = await row(10);
    const removed = await row(11);
    expect(left.textContent).toContain("Running group");
    expect(left.textContent).toContain("You left");
    expect(removed.textContent).toContain("Book club");
    expect(removed.textContent).toContain("You were removed");
    // Where their activity puts them: after the chats, the oldest last.
    expect(titles().slice(-2)).toEqual([10, 11].map(chatId));
  });

  it("is not kept: a new start shows All", async () => {
    show(designChats());
    await row(1);
    press("list-filter-groups");
    await waitFor(() => expect(pressed()).toEqual(["Groups"]));
    cleanup();
    show(designChats());
    await row(1);
    expect(pressed()).toEqual(["All"]);
    expect(chip("all").getAttribute("aria-pressed")).toBe("true");
  });

  it("removes the folders #918 stored on this device, once, and reads them no more", async () => {
    resetForgetOldFolders();
    localStorage.setItem(`chatFolders.${self.accountIdHex}`, JSON.stringify({ v: 1, folders: [] }));
    localStorage.setItem("chatFolders.other", "{}");
    localStorage.setItem("chatFoldersKeep", "x");
    show(designChats());
    await row(1);
    expect(localStorage.getItem(`chatFolders.${self.accountIdHex}`)).toBeNull();
    expect(localStorage.getItem("chatFolders.other")).toBeNull();
    expect(localStorage.getItem("chatFoldersKeep")).toBe("x");
    // Once while the app runs: written again, it is left alone.
    localStorage.setItem("chatFolders.other", "{}");
    cleanup();
    show(designChats());
    await row(1);
    expect(localStorage.getItem("chatFolders.other")).toBe("{}");
  });
});

describe("no chats", () => {
  it("is never said to a signed-in profile: the list gets it set up, and a computer's pane brings people (#396)", async () => {
    show([], { firstSteps: { invite: () => {}, addSomeone: () => {} } });
    await screen.findByTestId("get-set-up");
    expect(within(screen.getByTestId("main")).getByTestId("bring-people-pane")).toBeTruthy();
    expect(screen.queryByText("No chats yet")).toBeNull();
    cleanup();
    window.innerWidth = 390;
    show([], { firstSteps: { invite: () => {}, addSomeone: () => {} } });
    await within(await screen.findByTestId("list")).findByTestId("get-set-up");
    expect(screen.queryByText("No chats yet")).toBeNull();
  });

  it("says that the chats are archived when all are, and the pane asks to select", async () => {
    show([fakeChat({ title: "Old flat", message: "Bye", row: { archived: true } }, 1)]);
    expect(await within(await screen.findByTestId("list")).findByTestId("list-all-archived")).toBeTruthy();
    expect(screen.getByTestId("list-all-archived").textContent).toContain("All your chats are archived");
    expect(within(screen.getByTestId("main")).getByText("Select a chat")).toBeTruthy();
    expect(screen.queryByText("No chats yet")).toBeNull();
  });

  it("offers the first steps that lead somewhere", async () => {
    const invite = vi.fn();
    show([], { firstSteps: { invite } });
    fireEvent.click(await screen.findByTestId("first-invite-action"));
    expect(invite).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("first-link")).toBeNull();
    cleanup();
    show(designChats(), { firstSteps: { invite } });
    await row(1);
    expect(screen.queryByTestId("first-invite")).toBeNull();
  });
});

describe("searching", () => {
  const search = (text: string) => fireEvent.change(screen.getByTestId("chat-search"), { target: { value: text } });

  it("shows what MDK finds in the filter, and the list again without text", async () => {
    show(designChats());
    await row(1);
    search(" lift ");
    expect(screen.getByRole("status").textContent).toBe("Searching…");
    await waitFor(() => expect(titles()).toEqual([4, 8].map(chatId)));
    // Not the last call: the list's count of chats (useOtherChats) may refresh after the search when the machine is busy.
    expect(backend.calls("chatListIds").map(([, query]) => query)).toContainEqual({
      view: "chats",
      filter: [
        { type: "any", children: [1, 2] },
        { type: "text", text: "lift" },
        { type: "messageText", text: "lift" },
      ],
    });
    search("nothing like it");
    expect(await screen.findByText("No results")).toBeTruthy();
    search("  ");
    await waitFor(() => expect(titles().length).toBe(10));
  });

  it("finds the groups you left among the chats", async () => {
    show(designChats());
    await row(1);
    search("Friday");
    await waitFor(() => expect(titles()).toEqual([chatId(11)]));
    cleanup();
    const now = Date.now();
    show([
      fakeChat({ title: "Ski trip", message: "Snow at last" }, 1, now, 3 * 86_400_000),
      fakeChat({ title: "Ski club", message: "Bye", row: { selfMembership: "left" } }, 2, now, 3_600_000),
      fakeChat({ title: "Astrid", direct: true, message: "Hi" }, 3, now, 60_000),
    ]);
    await row(1);
    search("ski");
    // By their activity, as MDK orders both views: the group you left an hour ago above the trip of three days ago.
    await waitFor(() => expect(titles()).toEqual([2, 1].map(chatId)));
  });

  it("waits for a pause in the typing", async () => {
    show(designChats());
    await row(1);
    search("l");
    search("li");
    search("lift");
    await waitFor(() => expect(titles()).toEqual([4, 8].map(chatId)));
    // The app's group notices list every chat once, without a filter; the search asks once in Chats and once in Left.
    const asked = backend.calls("chatListIds").filter(([, { filter }]) => filter.length > 0);
    expect(asked.map(([, { view }]) => view).sort()).toEqual(["chats", "left"]);
  });

  it("says when it failed, and tries again", async () => {
    show(designChats());
    await row(1);
    // After the app's group notices have listed the chats.
    await waitFor(() => expect(backend.calls("groupChangesNotDelivered").length).toBeGreaterThan(0));
    backend.refuse("chatListIds");
    search("lift");
    expect((await screen.findByText("Search couldn't be completed.")).closest("[role=alert]")).toBeTruthy();
    press("retry");
    await waitFor(() => expect(titles()).toEqual([4, 8].map(chatId)));
  });

  it.each([501, 500])("says at the end of the matches that there are more than it can show: of %s", async (count) => {
    show(manyChats(count));
    await row(1);
    search("group");
    await waitFor(() => expect(screen.getByTestId(`chat-${chatId(1)}`)).toBeTruthy());
    const [, query] = backend.calls("openChatListWindow").at(-1) ?? [];
    const [node] = query?.filter ?? [];
    expect(node?.type === "groupIds" && node.groupIds.length).toBe(500);
    const note = () => screen.queryByText("Showing the first 500 matches. Refine your search to see the rest.");
    const scroller = screen.getByTestId("chat-scroller");
    for (let step = 0; step < 30 && screen.queryByTestId("load-more"); step += 1) {
      expect(note()).toBeNull();
      await down(scroller);
    }
    expect(screen.queryByTestId("load-more")).toBeNull();
    for (let step = 0; step < 8 && !screen.queryByTestId(`chat-${chatId(500)}`); step += 1) await down(scroller);
    expect(await row(500)).toBeTruthy();
    expect(note() !== null).toBe(count > 500);
  }, 20_000);

  it("ends when a chat is opened on a phone, and stays on a desktop", async () => {
    window.innerWidth = 390;
    show(designChats());
    await row(1);
    search("lift");
    await waitFor(() => expect(titles()).toEqual([4, 8].map(chatId)));
    fireEvent.click(await row(4));
    expect((screen.getByTestId("chat-search") as HTMLInputElement).value).toBe("");
    cleanup();
    window.innerWidth = 1280;
    show(designChats());
    await row(1);
    search("lift");
    await waitFor(() => expect(titles()).toEqual([4, 8].map(chatId)));
    fireEvent.click(await row(4));
    expect((screen.getByTestId("chat-search") as HTMLInputElement).value).toBe("lift");
  });
});

describe("the actions", () => {
  it("pin, unpin, mark, archive and restore", async () => {
    show(designChats());
    await openMenu(4);
    press("action-pin");
    await waitFor(() => expect(titles()[0]).toBe(chatId(4)));
    await openMenu(4);
    press("action-unpin");
    await waitFor(() => expect(titles()[0]).toBe(chatId(1)));
    await openMenu(4);
    press("action-unread");
    await waitFor(async () => expect(within(await row(4)).getByRole("img", { name: "Unread" })).toBeTruthy());
    await openMenu(4);
    press("action-read");
    await waitFor(async () => expect(within(await row(4)).queryByRole("img", { name: "Unread" })).toBeNull());
    await openMenu(4);
    press("action-archive");
    await waitFor(() => expect(titles()).not.toContain(chatId(4)));
  });

  // #537: a right-click on a row below the fold scrolls it into view, and the browser may tell of that scroll after the
  // menu opened. Only a scroll that moves the row closes the menu.
  it("stay open through a scroll that does not move the row, and close on one that does", async () => {
    show(designChats());
    await openMenu(4);
    const scroller = screen.getByTestId("chat-scroller");
    fireEvent.scroll(scroller);
    expect(screen.getByTestId("chat-menu")).toBeTruthy();
    const rowBox = (await row(4)).parentElement;
    if (!rowBox) throw new Error("no row");
    rowBox.getBoundingClientRect = () => DOMRect.fromRect({ x: 0, y: -40, width: 280, height: 64 });
    fireEvent.scroll(scroller);
    await waitFor(() => expect(screen.queryByTestId("chat-menu")).toBeNull());
  });

  it("close the ⋯ button's menu on a scroll that moves the button", async () => {
    show(designChats());
    const more = await screen.findByTestId(`more-${chatId(4)}`);
    fireEvent.click(more);
    const scroller = screen.getByTestId("chat-scroller");
    fireEvent.scroll(scroller);
    expect(screen.getByTestId("chat-menu")).toBeTruthy();
    more.getBoundingClientRect = () => DOMRect.fromRect({ x: 240, y: -40, width: 32, height: 32 });
    fireEvent.scroll(scroller);
    await waitFor(() => expect(screen.queryByTestId("chat-menu")).toBeNull());
  });

  it("mark the unread messages of a chat as read, through its last message", async () => {
    show(designChats());
    const familien = await row(2);
    expect(within(familien).getByRole("img", { name: "2 unread messages" })).toBeTruthy();
    await openMenu(2);
    press("action-read");
    await waitFor(async () => expect(within(await row(2)).queryByRole("img", { name: /unread/i })).toBeNull());
    const lastMessage = designChats()[1]?.row.lastMessage?.messageIdHex;
    expect(lastMessage).toBeTruthy();
    expect(backend.calls("markTimelineMessageRead")).toEqual([[expect.any(String), chatId(2), lastMessage]]);
    expect(backend.calls("setChatManuallyUnread")).toEqual([]);
    // Read, it offers the mark again.
    await openMenu(2);
    expect(screen.getByTestId("action-unread")).toBeTruthy();
    expect(screen.queryByTestId("action-read")).toBeNull();
  });

  it("clear the user's own mark of a chat without messages", async () => {
    const empty = fakeChat({ title: "Quiet", message: null, row: { manuallyMarkedUnread: true } }, 1);
    show([empty]);
    await openMenu(1);
    press("action-read");
    await waitFor(() => expect(backend.calls("setChatManuallyUnread")).toEqual([[expect.any(String), chatId(1), false]]));
    expect(backend.calls("markTimelineMessageRead")).toEqual([]);
  });

  it("say when marking as read failed", async () => {
    show(designChats(), { before: () => backend.refuse("markTimelineMessageRead") });
    await openMenu(2);
    press("action-read");
    expect(await screen.findByText("Couldn't mark as read")).toBeTruthy();
    expect(screen.getByText("Try again.")).toBeTruthy();
    expect(within(await row(2)).getByRole("img", { name: "2 unread messages" })).toBeTruthy();
  });

  it("mute for a time, and unmute", async () => {
    show(designChats());
    await openMenu(2);
    press("action-mute");
    const picker = within(screen.getByTestId("mute-picker"));
    expect(picker.getByText("Choose how long to mute Familien.")).toBeTruthy();
    // In sentence case, as every sheet of the design is; White Noise Mac's lengths (no "1 day").
    expect(picker.getByRole("heading").textContent).toBe("Mute notifications");
    const lengths = ["oneHour", "eightHours", "oneWeek", "indefinitely"].map((d) => screen.getByTestId(`mute-${d}`).textContent);
    expect(lengths).toEqual(["For 1 hour", "For 8 hours", "For 1 week", "Until I turn it back on"]);
    const before = Date.now();
    press("mute-oneHour");
    await waitFor(async () => expect(within(await row(2)).getByRole("img", { name: "Muted" })).toBeTruthy());
    const until = backend.calls("setChatMuted")[0]?.[2] ?? 0;
    expect(until).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(until).toBeLessThan(before + 3_700_000);
    await openMenu(2);
    press("action-unmute");
    await waitFor(async () => expect(within(await row(2)).queryByRole("img", { name: "Muted" })).toBeNull());
  });

  it.each([
    ["pin", "setChatPinned", "Couldn't update pin", "Try again."],
    ["unread", "setChatManuallyUnread", "Couldn't mark as unread", "Try again."],
    ["unmute", "clearChatMuted", "Couldn't update notifications", "Try again."],
    ["archive", "setGroupArchived", "Couldn't archive chat", "Something went wrong. Please try again."],
  ] as const)("say when %s failed", async (action, command, title, message) => {
    show(designChats(), { before: () => backend.refuse(command) });
    await openMenu(4);
    press(`action-${action}`);
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("run one at a time for a chat, which cannot be opened meanwhile", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    show(designChats(), { before: () => (gate = backend.hold("setChatPinned")) });
    await openMenu(4);
    press("action-pin");
    const working = await row(4);
    expect(await within(working).findByRole("img", { name: "Updating…" })).toBeTruthy();
    fireEvent.click(working);
    expect(navigation.state().items.chats).toBeNull();
    await openMenu(4);
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    // Another pin waits too.
    await openMenu(2);
    press("action-pin");
    expect(backend.calls("setChatPinned").length).toBe(1);
    await act(async () => gate?.release());
    await waitFor(() => expect(within(working).queryByRole("img", { name: "Updating…" })).toBeNull());
  });

  it("outlive a change of the filter", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    const before = () => {
      gate = backend.hold("setChatPinned");
      backend.refuse("setChatPinned");
    };
    show(designChats(), { before });
    await openMenu(2);
    press("action-pin");
    press("list-filter-groups");
    await waitFor(() => expect(titles()).toEqual([2, 8, 10, 11].map(chatId)));
    expect(within(await row(2)).getByRole("img", { name: "Updating…" })).toBeTruthy();
    await openMenu(2);
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    await openMenu(8);
    press("action-pin");
    expect(backend.calls("setChatPinned").length).toBe(1);
    press("list-filter-all");
    await act(async () => gate?.release());
    expect(await screen.findByText("Couldn't update pin")).toBeTruthy();
    expect(within(await row(2)).queryByRole("img", { name: "Updating…" })).toBeNull();
  });

  it("outlive the start of a search", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    const before = () => {
      gate = backend.hold("setGroupArchived");
      backend.refuse("setGroupArchived");
    };
    show(designChats(), { before });
    await openMenu(4);
    press("action-archive");
    fireEvent.change(screen.getByTestId("chat-search"), { target: { value: "lift" } });
    await waitFor(() => expect(titles()).toEqual([4, 8].map(chatId)));
    expect(within(await row(4)).getByRole("img", { name: "Updating…" })).toBeTruthy();
    await act(async () => gate?.release());
    expect(await screen.findByText("Couldn't archive chat")).toBeTruthy();
  });

  it("are a menu at the pointer, which Escape closes and gives the focus back", async () => {
    show(designChats());
    const more = await screen.findByTestId(`more-${chatId(2)}`);
    expect(more.getAttribute("aria-label")).toBe("Actions for Familien");
    more.focus();
    fireEvent.click(more);
    const menu = screen.getByRole("menu", { name: "Familien" });
    const items = within(menu).getAllByRole("menuitem");
    // Two unread messages: they can be marked as read from here (ChatsListView.swift, markRead).
    expect(items.map((item) => item.textContent)).toEqual([
      "Pin",
      "Mute notifications",
      "Mark as read",
      "Archive",
      "Leave group",
    ]);
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[4]);
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("are a sheet on a phone", async () => {
    window.innerWidth = 390;
    show(designChats());
    await openMenu(1);
    const sheet = screen.getByRole("dialog", { name: "Astrid Holm" });
    expect(within(sheet).getByText("Unpin")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

/** The fake's own chats, whose groups it knows: 1 "Weekend trip" (the account its only admin), 2 Ana and 4 Ben (chats of
 * two), 3 "Book club" (a member), 5 "Neighbours" (one of two admins), 8 "Running group" (left). */
describe("leaving and deleting (#979)", () => {
  const usual = () => show(seedChats(self.accountIdHex));
  const lastItem = () => screen.getAllByRole("menuitem").at(-1)?.textContent;
  /** Presses a button of a question, which comes once the group was read. */
  const answer = async (id: string, name: string) =>
    fireEvent.click(within(await screen.findByTestId(id)).getByRole("button", { name }));

  it("end a group's menu with Leave group, which asks in the design's words and leaves", async () => {
    usual();
    await openMenu(3);
    expect(lastItem()).toBe("Leave group");
    expect(screen.queryByTestId("action-delete")).toBeNull();
    press("action-leave");
    const confirm = await screen.findByTestId("leave-confirm");
    expect(within(confirm).getByRole("heading").textContent).toBe("Leave “Book club”?");
    expect(confirm.textContent).toContain("You'll stop getting messages from this group.");
    fireEvent.click(within(confirm).getByRole("button", { name: "Leave group" }));
    await waitFor(() => expect(backend.calls("leaveGroup")).toEqual([[expect.any(String), chatId(3)]]));
    // A group you left stays in the list and says so (#978).
    await waitFor(async () => expect((await row(3)).textContent).toContain("You left"));
    expect(screen.queryByTestId("leave-confirm")).toBeNull();
  });

  it("leave nothing when the question is cancelled", async () => {
    usual();
    await openMenu(3);
    press("action-leave");
    await answer("leave-confirm", "Cancel");
    expect(screen.queryByTestId("leave-confirm")).toBeNull();
    expect(backend.calls("leaveGroup")).toEqual([]);
    expect(titles()).toContain(chatId(3));
  });

  it("let the only admin pick who takes over, then leave (useLeaveFlow)", async () => {
    usual();
    await openMenu(1);
    press("action-leave");
    const sheet = within(await screen.findByTestId("admin-handoff"));
    expect(screen.queryByTestId("leave-confirm")).toBeNull();
    fireEvent.click(sheet.getAllByRole("radio")[0] as HTMLElement);
    press("admin-handoff-confirm");
    await waitFor(() => expect(backend.calls("leaveGroup")).toEqual([[expect.any(String), chatId(1)]]));
    expect(backend.calls("promoteAdmin").length).toBe(1);
    await waitFor(async () => expect((await row(1)).textContent).toContain("You left"));
  });

  it("end the menu of a chat of two with Delete chat, which asks in one sentence and removes it from this device", async () => {
    usual();
    fireEvent.click(await row(2));
    expect(navigation.state().items.chats).toBe(chatId(2));
    await openMenu(2);
    expect(lastItem()).toBe("Delete chat");
    expect(screen.queryByTestId("action-leave")).toBeNull();
    press("action-delete");
    const confirm = await screen.findByTestId("delete-confirm");
    expect(within(confirm).getByRole("heading").textContent).toBe("Delete this chat?");
    expect(within(confirm).getByText("It is removed from this device.")).toBeTruthy();
    fireEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(backend.calls("deleteGroupLocal")).toEqual([[expect.any(String), chatId(2)]]));
    expect(backend.calls("leaveGroup")).toEqual([]);
    await waitFor(() => expect(titles()).not.toContain(chatId(2)));
    expect(navigation.state().items.chats).toBeNull();
  });

  it("end the menu of a group that is over with Delete chat", async () => {
    usual();
    // A group you left is in the list itself (#978), not under a Left filter.
    expect((await row(8)).textContent).toContain("You left");
    await openMenu(8);
    expect(lastItem()).toBe("Delete chat");
    press("action-delete");
    await answer("delete-confirm", "Delete");
    await waitFor(() => expect(backend.calls("deleteGroupLocal")).toEqual([[expect.any(String), chatId(8)]]));
    await waitFor(() => expect(screen.queryByTestId(`chat-${chatId(8)}`)).toBeNull());
  });

  it("say when a delete failed, and keep the chat", async () => {
    show(seedChats(self.accountIdHex), { before: () => backend.refuse("deleteGroupLocal") });
    await openMenu(2);
    press("action-delete");
    await answer("delete-confirm", "Delete");
    const alert = await screen.findByTestId("leave-alert");
    expect(alert.textContent).toContain("Couldn't delete chat");
    fireEvent.click(within(alert).getByRole("button", { name: "OK" }));
    expect(screen.queryByTestId("leave-alert")).toBeNull();
    expect(titles()).toContain(chatId(2));
  });

  it("show the row busy while it leaves, and offer nothing else meanwhile", async () => {
    let gate: ReturnType<FakeBackend["hold"]> | undefined;
    show(seedChats(self.accountIdHex), { before: () => (gate = backend.hold("leaveGroup")) });
    await openMenu(3);
    press("action-leave");
    await answer("leave-confirm", "Leave group");
    expect(await within(await row(3)).findByRole("img", { name: "Updating…" })).toBeTruthy();
    await openMenu(3);
    expect(screen.queryByTestId("chat-menu")).toBeNull();
    await act(async () => gate?.release());
    await waitFor(async () => expect((await row(3)).textContent).toContain("You left"));
  });
});

describe("a finger", () => {
  const pointer = { pointerId: 1, pointerType: "touch", isPrimary: true };
  // jsdom has no PointerEvent with these fields.
  const send = (element: Element, type: string, x: number, y = 0) =>
    fireEvent(element, Object.assign(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }), pointer));

  beforeEach(() => {
    window.innerWidth = 390;
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(374);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("holds a row for its menu, and does not open it", async () => {
    show(designChats());
    const element = await row(1);
    vi.useFakeTimers();
    send(element, "pointerdown", 100);
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.getByTestId("chat-actions")).toBeTruthy();
    send(element, "pointerup", 100);
    fireEvent.click(element, { detail: 1 });
    expect(navigation.state().items.chats).toBeNull();
  });

  it("swipes to the actions; a press brings the row back", async () => {
    show(designChats());
    const element = await row(2);
    send(element, "pointerdown", 300);
    send(element, "pointermove", 250);
    send(element, "pointermove", 200);
    send(element, "pointerup", 200);
    expect(screen.getByTestId("swipe-mute").getAttribute("aria-label")).toBe("Mute");
    expect(screen.getByTestId("swipe-archive")).toBeTruthy();
    fireEvent.click(element);
    expect(screen.queryByTestId("swipe-mute")).toBeNull();
    expect(navigation.state().items.chats).toBeNull();
    fireEvent.click(element);
    expect(navigation.state().items.chats).toBe(chatId(2));
  });

  it("swipes one row at a time, and back", async () => {
    show(designChats());
    const swipe = (element: Element, by: number) => {
      send(element, "pointerdown", 200);
      send(element, "pointermove", 200 + by / 2);
      send(element, "pointermove", 200 + by);
      send(element, "pointerup", 200 + by);
    };
    swipe(await row(4), 100);
    expect(screen.getByTestId("swipe-unread")).toBeTruthy();
    swipe(await row(5), 100);
    expect(screen.getAllByTestId("swipe-unread").length).toBe(1);
    fireEvent.click(screen.getByTestId("swipe-pin"));
    await waitFor(() => expect(titles()[0]).toBe(chatId(5)));
    expect(screen.queryByTestId("swipe-unread")).toBeNull();
  });

  it("swipes in Mark as read first for a chat with unread messages", async () => {
    show(designChats());
    const element = await row(2);
    send(element, "pointerdown", 200);
    send(element, "pointermove", 250);
    send(element, "pointermove", 300);
    send(element, "pointerup", 300);
    expect(screen.getByTestId("swipe-read").getAttribute("aria-label")).toBe("Mark as read");
    fireEvent.click(screen.getByTestId("swipe-read"));
    await waitFor(async () => expect(within(await row(2)).queryByRole("img", { name: /unread/i })).toBeNull());
    expect(backend.calls("markTimelineMessageRead").length).toBe(1);
  });

  it("swipes in Delete for a chat of two and Leave for a group, each asking first (#979)", async () => {
    show(seedChats(self.accountIdHex));
    const swipeAside = async (number: number) => {
      const element = await row(number);
      send(element, "pointerdown", 300);
      send(element, "pointermove", 250);
      send(element, "pointermove", 150);
      send(element, "pointerup", 150);
    };
    await swipeAside(2);
    expect(screen.getByTestId("swipe-delete").getAttribute("aria-label")).toBe("Delete");
    expect(screen.queryByTestId("swipe-leave")).toBeNull();
    fireEvent.click(screen.getByTestId("swipe-delete"));
    expect(await screen.findByTestId("delete-confirm")).toBeTruthy();
    fireEvent.click(within(screen.getByTestId("delete-confirm")).getByRole("button", { name: "Cancel" }));
    expect(backend.calls("deleteGroupLocal")).toEqual([]);
    await swipeAside(3);
    expect(screen.getByTestId("swipe-leave").getAttribute("aria-label")).toBe("Leave");
    expect(screen.queryByTestId("swipe-delete")).toBeNull();
    fireEvent.click(screen.getByTestId("swipe-leave"));
    expect(await screen.findByTestId("leave-confirm")).toBeTruthy();
  });

  it("scrolls without swiping", async () => {
    show(designChats());
    const element = await row(2);
    send(element, "pointerdown", 300, 100);
    send(element, "pointermove", 295, 140);
    send(element, "pointermove", 200, 140);
    send(element, "pointerup", 200, 140);
    expect(screen.queryByTestId("swipe-mute")).toBeNull();
  });
});

describe("an open chat", () => {
  it("that is not there yet is waited for, then unavailable, and waited for again", async () => {
    show(designChats());
    await row(1);
    vi.useFakeTimers();
    act(() => navigation.select(chatId(99)));
    const pane = within(screen.getByTestId("main"));
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(4999)));
    expect(pane.getByRole("status")).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(2)));
    expect(pane.getByText("Chat unavailable")).toBeTruthy();
    fireEvent.click(pane.getByTestId("chat-retry"));
    expect(pane.getByRole("status")).toBeTruthy();
  });
});

// m-storage (1.8.10, #1055): "Keep muted chats archived", a device choice the chat list applies with the archive command.
describe("keeping muted chats archived", () => {
  it("leaves muted chats where they are while it is off", async () => {
    show(designChats());
    await waitFor(() => expect(titles()).toContain(chatId(4)));
    expect(backend.calls("setGroupArchived")).toEqual([]);
  });

  it("archives a muted chat, and one muted later, while it is on", async () => {
    setKeepMutedArchived(true);
    show(designChats());
    await waitFor(() => expect(titles()).not.toContain(chatId(4)));
    expect(backend.calls("setGroupArchived")).toEqual([[expect.any(String), chatId(4), true]]);
    expect(titles()).toContain(chatId(2));

    await openMenu(2);
    press("action-mute");
    press("mute-oneHour");
    await waitFor(() => expect(titles()).not.toContain(chatId(2)));
    press("list-filter-archived");
    expect(await row(2)).toBeTruthy();
    expect(await row(4)).toBeTruthy();
  });

  it("archives it again when it is brought back while still muted", async () => {
    setKeepMutedArchived(true);
    show(designChats());
    await waitFor(() => expect(backend.calls("setGroupArchived")).toHaveLength(1));
    press("list-filter-archived");
    fireEvent.contextMenu(await row(4));
    press("action-unarchive");
    await waitFor(() => expect(backend.calls("setGroupArchived")).toHaveLength(3));
    expect(backend.calls("setGroupArchived")[2]).toEqual([expect.any(String), chatId(4), true]);
    expect(await row(4)).toBeTruthy();
  });

  it("stops when it is turned off: a chat muted then stays among the chats", async () => {
    setKeepMutedArchived(true);
    show(designChats());
    await waitFor(() => expect(titles()).not.toContain(chatId(4)));
    act(() => setKeepMutedArchived(false));
    await openMenu(2);
    press("action-mute");
    press("mute-oneHour");
    await waitFor(async () => expect(within(await row(2)).getByRole("img", { name: "Muted" })).toBeTruthy());
    expect(titles()).toContain(chatId(2));
    expect(backend.calls("setGroupArchived")).toHaveLength(1);
  });
});
