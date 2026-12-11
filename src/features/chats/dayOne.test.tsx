// SPDX-License-Identifier: AGPL-3.0-only
// The chat list on day one (#396, boards 7.1.7, 7.2.4 and 7.1.12): never "No chats yet" for a signed-in profile, one card
// about people until three chats besides the note to self, "Get set up" while the note is the only chat, and a computer's
// pane that brings people.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import type { Invite } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakeLinkCode, fakePeople } from "../../backend/fake";
import type { FakeChat } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { ChatList } from "./ChatList";
import { peopleCardOf, usePeopleCard } from "./dayOne";
import type { FirstSteps } from "./FirstRun";
import { chatId, fakeChat } from "./fixtures";
import { makeNoteToSelf } from "./noteToSelf";

const [ava, bo, cy, di] = fakePeople;
if (!ava || !bo || !cy || !di) throw new Error("the fake knows too few people");
const self: Account = { accountRef: ava.accountIdHex, accountIdHex: ava.accountIdHex, displayName: "Ava", signedOut: false };

let backend: FakeBackend;

/** The whole app, or the list with `firstSteps` of the test's own. */
function show(chats: FakeChat[] = [], options: { firstSteps?: FirstSteps; before?: () => void } = {}) {
  backend = createFakeBackend({}, { seedChats: () => chats });
  options.before?.();
  const { firstSteps } = options;
  const screens: Screens = firstSteps
    ? {
        ...appScreens,
        sections: {
          ...appScreens.sections,
          chats: {
            ...appScreens.sections.chats,
            List: ({ collapsed }) => <ChatList collapsed={collapsed} firstSteps={firstSteps} />,
          },
        },
      }
    : appScreens;
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={screens} accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
}

async function scope() {
  await waitFor(() => expect(backend.calls("openChatListWindow").length).toBeGreaterThan(0));
  return String(backend.calls("openChatListWindow")[0]?.[0]);
}

async function note() {
  const scopeId = await scope();
  let id = "";
  await act(async () => {
    id = await makeNoteToSelf(backend.commands, scopeId, self.accountIdHex);
  });
  await screen.findByTestId(`chat-${id}`);
  return id;
}

/** A chat of two with `with`, as New chat makes it. */
async function chatWith(withIdHex: string) {
  const scopeId = await scope();
  let id = "";
  await act(async () => {
    const { created } = await unwrap(backend.commands.createGroup(scopeId, "", [withIdHex], {}));
    id = created?.groupIdHex ?? "";
  });
  await screen.findByTestId(`chat-${id}`);
  return id;
}

/** The account's invites, the newest first. */
async function invites(): Promise<Invite[]> {
  const answer = await backend.commands.invites(await scope());
  if (answer.status !== "ok") throw new Error("no invites");
  return answer.data;
}

const card = () => screen.findByTestId("first-invite");
const text = (id: string) => screen.getByTestId(id).textContent;
const steps = (): FirstSteps => ({ invite: vi.fn(), shareAgain: vi.fn(), addSomeone: vi.fn(), linkDevice: vi.fn() });
const chats = (count: number, archived = 0) =>
  Array.from({ length: count + archived }, (_, index) =>
    fakeChat({ title: `Friend ${index}`, message: "Hi", direct: true, row: { archived: index >= count } }, index + 1),
  );

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 390;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what the card says", () => {
  const day = 24 * 60 * 60 * 1000;
  const invite = (state: Invite["state"], madeAtMs = 0): Invite => ({
    token: state,
    link: `https://on.peoples.chat/npub1x#${state}`,
    forName: null,
    madeAtMs,
    expiresAtMs: madeAtMs + 7 * day,
    state,
    usedByAccountIdHex: null,
    groupIdHex: null,
  });

  it("is Bring your people with no invite out, Your invite is out with the days left, and Bring more once one was used", () => {
    expect(peopleCardOf([], 0)).toEqual({ type: "bring" });
    expect(peopleCardOf([invite("open")], 0)).toMatchObject({ type: "out", daysLeft: 7 });
    expect(peopleCardOf([invite("open")], 6.5 * day)).toMatchObject({ type: "out", daysLeft: 1 });
    // Run out, though not read again since: no longer out.
    expect(peopleCardOf([invite("open")], 7 * day)).toEqual({ type: "bring" });
    expect(peopleCardOf([invite("expired"), invite("off")], 0)).toEqual({ type: "bring" });
    expect(peopleCardOf([invite("used")], 0)).toEqual({ type: "more" });
    expect(peopleCardOf([invite("off"), invite("used")], 0)).toEqual({ type: "more" });
    // A new link that is out says so, also after somebody joined with an earlier one.
    expect(peopleCardOf([invite("open"), invite("used")], 0)).toMatchObject({ type: "out" });
  });
});

describe("an invite that runs out while the card is shown", () => {
  // #489: a timer may fire a few milliseconds before the clock reaches the time it was set for (Node on Linux).
  it.each([0, 5])("changes the card, also with timers that fire %i ms early", async (early) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-12-10T21:09:00.000Z"));
    // Not a spy: restoreAllMocks would bring the fake back after the real timers.
    const fake = globalThis.setTimeout;
    globalThis.setTimeout = ((run: () => void, ms = 0) => fake(run, Math.max(0, ms - early))) as typeof setTimeout;
    try {
      await runsOut();
    } finally {
      cleanup();
      globalThis.setTimeout = fake;
      vi.useRealTimers();
    }
  });

  async function runsOut() {
    const fakeBackend = createFakeBackend();
    const opened = await fakeBackend.commands.activateAccountScope(self.accountIdHex);
    if (opened.status !== "ok") throw new Error("no scope");
    const { scopeId } = opened.data;
    const made = await fakeBackend.commands.makeInvite(scopeId, null);
    if (made.status !== "ok") throw new Error("no invite");
    // It runs out in four seconds.
    fakeBackend.inviting.age(made.data.token, 7 * 24 * 60 * 60 * 1000 - 4000);
    const { result } = renderHook(() => usePeopleCard(scopeId), {
      wrapper: ({ children }) => <BackendProvider backend={fakeBackend}>{children}</BackendProvider>,
    });
    const advance = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    for (let step = 0; step < 50 && result.current === null; step += 1) await advance(0);
    expect(result.current).toMatchObject({ type: "out", daysLeft: 1 });
    await advance(3999);
    expect(result.current).toMatchObject({ type: "out" });
    // The card looks again at least a second later.
    await advance(1001);
    expect(result.current).toEqual({ type: "bring" });
  }
});

describe("the card on a phone", () => {
  it("says each of its wordings: no invite out, an invite out and unused, somebody joined", async () => {
    const share = vi.fn(async (_: ShareData) => {});
    vi.stubGlobal("navigator", { share });
    show();
    await note();
    await card();
    expect(text("first-invite-title")).toBe("Bring your people");
    expect(text("first-invite-hint")).toBe("Invite the people you talk to most. Each one gets a link and lands in a chat with you.");
    expect(text("first-invite-action")).toBe("Invite");

    fireEvent.click(screen.getByTestId("first-invite-action"));
    await waitFor(() => expect(text("first-invite-title")).toBe("Your invite is out"));
    expect(text("first-invite-hint")).toBe("Whoever opens it lands here. 7 days left.");
    expect(text("first-invite-action")).toBe("Share again");
    const [made] = await invites();
    // "Share again" is the same link once more.
    fireEvent.click(screen.getByTestId("first-invite-action"));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
    expect(share.mock.calls[1]?.[0].text).toContain(made?.link);
    expect(backend.calls("makeInvite")).toHaveLength(1);

    // Somebody the account has no chat of two with, as whoever opens a link usually is.
    const scopeId = await scope();
    let stranger = "";
    for (const person of fakePeople.slice(1)) {
      const answer = await backend.commands.existingDirectConversation(scopeId, person.npub);
      if (answer.status === "ok" && answer.data === null) {
        stranger = person.accountIdHex;
        break;
      }
    }
    let joined = false;
    act(() => void (joined = backend.inviting.join(made?.token ?? "", stranger)));
    expect(joined).toBe(true);
    expect((await invites())[0]?.state).toBe("used");
    await waitFor(() => expect(text("first-invite-title")).toBe("Bring more of your people"));
    expect(text("first-invite-hint")).toBe("Send a link to the next one.");
    expect(text("first-invite-action")).toBe("Invite");
    // "Invite" is a new link.
    fireEvent.click(screen.getByTestId("first-invite-action"));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(3));
    expect(backend.calls("makeInvite")).toHaveLength(2);
    expect(share.mock.calls[2]?.[0].text).not.toContain(made?.link);
  });

  it("ends at three chats besides the note to self, archived ones too", async () => {
    show([], { firstSteps: steps() });
    await note();
    await card();
    await chatWith(bo.accountIdHex);
    await chatWith(cy.accountIdHex);
    expect(screen.getByTestId("first-invite")).toBeTruthy();
    await chatWith(di.accountIdHex);
    await waitFor(() => expect(screen.queryByTestId("first-invite")).toBeNull());
    cleanup();

    show(chats(2), { firstSteps: steps() });
    await card();
    cleanup();
    show(chats(2, 1), { firstSteps: steps() });
    await screen.findByTestId(`chat-${chatId(1)}`);
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(screen.queryByTestId("first-invite")).toBeNull();
  });

  it("is the only card: a missing-messages notice comes before it", async () => {
    show([], { firstSteps: steps() });
    await note();
    await card();
    act(() =>
      backend.setRecoveryStatus({
        notices: [{ noticeId: "a".repeat(48), cause: "epochGap", groupIdHex: null, parkedAtMs: null }],
      }),
    );
    await screen.findByTestId("history-notice");
    await waitFor(() => expect(screen.queryByTestId("first-invite")).toBeNull());
    fireEvent.click(screen.getByTestId("history-dismiss"));
    await card();
  });

  it("is the only card: a device that wants to link comes before it", async () => {
    show([], { firstSteps: steps() });
    await note();
    await card();
    const empty = { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] };
    const prompt = { promptId: "p1", slotIdHex: "5".repeat(64), requestedAt: 1, state: { type: "comparing", code: fakeLinkCode } };
    act(() => backend.setDevices(self.accountIdHex, { snapshot: { ...empty, prompts: [prompt] } } as never));
    // While its sheet is open there is no banner; put away, the banner is the list's one card.
    const sheet = await screen.findByTestId("approve-link");
    const close = within(sheet).getAllByRole("button", { name: "Close" });
    fireEvent.click(close[close.length - 1] as HTMLElement);
    await screen.findByTestId("device-banner");
    await waitFor(() => expect(screen.queryByTestId("first-invite")).toBeNull());
    act(() => backend.setDevices(self.accountIdHex, { snapshot: empty } as never));
    await card();
  });
});

describe("Get set up", () => {
  it("is there while the note to self is the only chat, and ends with the first chat", async () => {
    const firstSteps = steps();
    show([], { firstSteps });
    const id = await note();
    const setUp = await screen.findByTestId("get-set-up");
    expect(within(setUp).getByRole("heading").textContent).toBe("Get set up");
    expect(text("first-add")).toBe("Add someone who is here");
    expect(text("first-link")).toBe("Use peoples.chat on your computer");
    // Under the note to self.
    const row = screen.getByTestId(`chat-${id}`);
    expect(row.compareDocumentPosition(setUp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByTestId("first-add"));
    expect(firstSteps.addSomeone).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByTestId("first-link"));
    expect(firstSteps.linkDevice).toHaveBeenCalledOnce();

    await chatWith(bo.accountIdHex);
    await waitFor(() => expect(screen.queryByTestId("get-set-up")).toBeNull());
    // The card stays: one chat is not three.
    expect(screen.getByTestId("first-invite")).toBeTruthy();
  });

  it("is there before the note to self is made too", async () => {
    show([], { firstSteps: steps() });
    await screen.findByTestId("get-set-up");
    await card();
  });

  it("opens Add someone who is here with its invite code (#392), and offers no computer on a computer", async () => {
    window.innerWidth = 1280;
    show();
    await note();
    fireEvent.click(await screen.findByTestId("first-add"));
    expect(within(await screen.findByTestId("add-here")).getByTestId("invite-code")).toBeTruthy();
    expect(screen.queryByTestId("new-chat-sheet")).toBeNull();
    expect(screen.queryByTestId("first-link")).toBeNull();
  });
});

describe("a computer's pane", () => {
  beforeEach(() => {
    window.innerWidth = 1280;
  });

  it("brings people while the note to self is the only chat and none is open", async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    show();
    const id = await note();
    const pane = await within(screen.getByTestId("main")).findByTestId("bring-people-pane");
    expect(within(pane).getByRole("heading").textContent).toBe("Bring your people");
    expect(text("pane-copy-link")).toBe("Copy my invite link");
    expect(text("pane-show-code")).toBe("Show my code");
    expect(text("pane-link-phone")).toBe("Link my phone");

    // "Copy my invite link": a new link, copied and shown in "Invite people".
    fireEvent.click(screen.getByTestId("pane-copy-link"));
    const link = await screen.findByTestId("invite-link");
    const [made] = await invites();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining(made?.link ?? "-")));
    expect(link.getAttribute("title")).toBe(made?.link);
    fireEvent.click(screen.getByTestId("invite-done"));
    await waitFor(() => expect(screen.queryByTestId("invite-dialog")).toBeNull());

    // "Show my code": "Invite people" with its code.
    fireEvent.click(screen.getByTestId("pane-show-code"));
    expect(await screen.findByTestId("invite-code")).toBeTruthy();
    expect(backend.calls("makeInvite")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("invite-done"));
    await waitFor(() => expect(screen.queryByTestId("invite-dialog")).toBeNull());

    // An open chat takes the pane.
    fireEvent.click(screen.getByTestId(`chat-${id}`));
    await waitFor(() => expect(screen.queryByTestId("bring-people-pane")).toBeNull());
  });

  it("links a phone in the linked devices", async () => {
    show();
    await note();
    fireEvent.click(await screen.findByTestId("pane-link-phone"));
    expect(await screen.findByTestId("devices")).toBeTruthy();
  });

  it("asks to select a chat once there is one besides the note", async () => {
    show();
    await note();
    await screen.findByTestId("bring-people-pane");
    await chatWith(bo.accountIdHex);
    await waitFor(() => expect(within(screen.getByTestId("main")).getByText("Select a chat")).toBeTruthy());
    expect(screen.queryByTestId("bring-people-pane")).toBeNull();
  });
});

describe("no chats yet", () => {
  it("is said in no state of a signed-in profile, at either width", async () => {
    for (const width of [390, 1280]) {
      window.innerWidth = width;
      const states: [string, FakeChat[], (() => Promise<unknown>) | null][] = [
        ["nothing yet", [], null],
        ["the note to self alone", [], note],
        ["one chat", chats(1), null],
        ["every chat archived", chats(0, 2), null],
        ["three chats", chats(3), null],
      ];
      for (const [, seeded, then] of states) {
        show(seeded, { firstSteps: steps() });
        await screen.findByTestId("chats");
        await then?.();
        await act(() => new Promise((done) => setTimeout(done, 50)));
        expect(screen.queryByText("No chats yet")).toBeNull();
        for (const empty of screen.queryAllByTestId("empty-state")) expect(empty.textContent).not.toContain("No chats yet");
        cleanup();
      }
    }
  });
});
