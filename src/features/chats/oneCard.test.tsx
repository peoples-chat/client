// SPDX-License-Identifier: AGPL-3.0-only
// The chat list's one card (#409, UI spec 5.2): the first that is due of a device, messages that may be missing, the card
// about people, and notifications that are off (shown once). Several "History may be incomplete" notices are one card.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import type { HistoryNotice } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, type FakeBackend, fakeLinkCode, fakePeople, fakePhone } from "../../backend/fake";
import type { FakeChat } from "../../backend/fake/chats";
import { offCardSeenKey } from "../notifications/NotificationsOffCard";
import { ChatList } from "./ChatList";
import type { FirstSteps } from "./FirstRun";
import { chatId, fakeChat } from "./fixtures";
import { firstCard, listCards } from "./listCard";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");
const self: Account = { accountRef: ava.accountIdHex, accountIdHex: ava.accountIdHex, displayName: "Ava", signedOut: false };

let backend: FakeBackend;

const steps = (): FirstSteps => ({ invite: vi.fn(), shareAgain: vi.fn(), addSomeone: vi.fn(), linkDevice: vi.fn() });
const chats = (count: number) =>
  Array.from({ length: count }, (_, index) => fakeChat({ title: `Friend ${index}`, message: "Hi", direct: true }, index + 1));

/** The app with `chats`; `before` runs on the new fake before anything is drawn. */
function show(seed: FakeChat[], before?: (backend: FakeBackend) => Promise<void> | void, given?: FakeBackend) {
  backend = given ?? createFakeBackend({}, { seedChats: () => seed });
  const ready = before?.(backend);
  const firstSteps = steps();
  const screens: Screens = {
    ...appScreens,
    sections: {
      ...appScreens.sections,
      chats: { ...appScreens.sections.chats, List: ({ collapsed }) => <ChatList collapsed={collapsed} firstSteps={firstSteps} /> },
    },
  };
  const draw = () =>
    render(
      <StrictMode>
        <BackendProvider backend={backend}>
          <App screens={screens} accounts={{ load: async () => [self] }} />
        </BackendProvider>
      </StrictMode>,
    );
  return ready ? ready.then(draw) : Promise.resolve(draw());
}

const notice = (id: string, cause: HistoryNotice["cause"]): HistoryNotice => ({
  noticeId: id.repeat(48),
  cause,
  groupIdHex: null,
  parkedAtMs: null,
});
const cardIds = ["device-banner", "history-notice", "first-invite", "notifications-off-card"];
const cards = () => cardIds.filter((id) => screen.queryAllByTestId(id).length > 0);
const settle = () => act(() => new Promise((done) => setTimeout(done, 50)));
const offNotifications = (fake: FakeBackend) =>
  fake.commands.setLocalNotificationsEnabled(self.accountRef, false).then(() => undefined);

const empty = { newDevice: null, prompts: [], moves: [], deviceGroupStalled: false, chatProgress: [] };
const linkRequest = {
  snapshot: {
    ...empty,
    prompts: [{ promptId: "p1", slotIdHex: "5".repeat(64), requestedAt: 1, state: { type: "comparing", code: fakeLinkCode } }],
  },
};

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 390;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the order", () => {
  it("is a device, missing messages, people, notifications, a backup, bringing chats over", () => {
    expect(listCards).toEqual(["device", "history", "people", "notifications", "backup", "bringChats"]);
  });

  it("shows only the first of the cards that are due", () => {
    expect(firstCard({})).toBeNull();
    expect(firstCard({ device: false, history: false })).toBeNull();
    expect(firstCard({ history: true, device: true })).toBe("device");
    expect(firstCard({ people: true, history: true })).toBe("history");
    expect(firstCard({ notifications: true, people: true })).toBe("people");
    expect(firstCard({ backup: true, notifications: true })).toBe("notifications");
    expect(firstCard({ bringChats: true, backup: true })).toBe("backup");
    expect(firstCard({ bringChats: true })).toBe("bringChats");
    // Each one is the only card when everything is due.
    const all = Object.fromEntries(listCards.map((card) => [card, true]));
    for (const [index, card] of listCards.entries()) {
      const due = { ...all, ...Object.fromEntries(listCards.slice(0, index).map((before) => [before, false])) };
      expect(firstCard(due)).toBe(card);
    }
  });
});

describe("one card on the list", () => {
  it("with a device and missing messages due, shows the device; once it is dealt with, the notice", async () => {
    await show(chats(1));
    await screen.findByTestId("first-invite");
    act(() => backend.setRecoveryStatus({ notices: [notice("a", "epochGap")] }));
    await screen.findByTestId("history-notice");
    expect(cards()).toEqual(["history-notice"]);
    act(() => backend.setDevices(self.accountIdHex, linkRequest as never));
    // Its sheet opens first; put away, the banner is the one card.
    const sheet = await screen.findByTestId("approve-link");
    const close = within(sheet).getAllByRole("button", { name: "Close" });
    fireEvent.click(close[close.length - 1] as HTMLElement);
    await screen.findByTestId("device-banner");
    expect(cards()).toEqual(["device-banner"]);
    act(() => backend.setDevices(self.accountIdHex, { snapshot: empty } as never));
    await screen.findByTestId("history-notice");
    expect(cards()).toEqual(["history-notice"]);
  });

  it("with the people card and notifications off due, shows the people card, and keeps the other for later", async () => {
    await show(chats(1), offNotifications);
    await screen.findByTestId("first-invite");
    await settle();
    expect(cards()).toEqual(["first-invite"]);
    // Not shown, so not used up.
    expect(localStorage.getItem(offCardSeenKey)).toBeNull();
  });
});

describe("History may be incomplete", () => {
  it("is one card with a count for several notices, each still dismissed on its own", async () => {
    await show(chats(3));
    await screen.findByTestId(`chat-${chatId(1)}`);
    act(() =>
      backend.setRecoveryStatus({
        notices: [notice("a", "deliveryLoss"), notice("b", "incrementalHistory"), notice("c", "epochGap")],
      }),
    );
    const card = await screen.findByTestId("history-notice");
    expect(screen.getAllByTestId("history-notice")).toHaveLength(1);
    expect(within(card).getByTestId("history-count").textContent).toBe("3 notices");
    expect(card.textContent).toContain("Some messages may not have reached this device.");

    fireEvent.click(within(card).getByTestId("history-dismiss"));
    await waitFor(() => expect(screen.getByTestId("history-count").textContent).toBe("2 notices"));
    expect(backend.calls("dismissHistoryNotice").map((call) => call[1])).toEqual(["a".repeat(48)]);
    expect(screen.getByTestId("history-notice").textContent).toContain("Messages from while you were away may be incomplete.");

    fireEvent.click(screen.getByTestId("history-dismiss"));
    // One left: no count.
    await waitFor(() => expect(screen.queryByTestId("history-count")).toBeNull());
    expect(screen.getAllByTestId("history-notice")).toHaveLength(1);
  });
});

describe("Notifications are off", () => {
  it("shows when the account's notifications are off and no other card is due, and only once", async () => {
    const fake = createFakeBackend({}, { seedChats: () => chats(3) });
    await show([], offNotifications, fake);
    const card = await screen.findByTestId("notifications-off-card");
    expect(cards()).toEqual(["notifications-off-card"]);
    expect(card.textContent).toContain("Notifications are off");
    expect(card.textContent).toContain("You won’t hear about new messages.");
    expect(within(card).getByTestId("notifications-off-turn-on").textContent).toBe("Turn on");
    expect(within(card).getByTestId("notifications-off-dismiss").textContent).toBe("Not now");
    expect(JSON.parse(localStorage.getItem(offCardSeenKey) ?? "[]")).toEqual([self.accountIdHex]);
    cleanup();

    // The same account on a later start: not again.
    await show([], undefined, fake);
    await screen.findByTestId(`chat-${chatId(1)}`);
    await settle();
    expect(cards()).toEqual([]);
  });

  it("shows on a phone that refused notifications, though the account's are on", async () => {
    const fake = createFakeBackend({}, { seedChats: () => chats(3), phone: fakePhone({ notificationPermission: "denied" }) });
    await show([], undefined, fake);
    await screen.findByTestId("notifications-off-card");
    expect(cards()).toEqual(["notifications-off-card"]);
  });

  it("is not shown while notifications are on", async () => {
    await show(chats(3));
    await screen.findByTestId(`chat-${chatId(1)}`);
    await settle();
    expect(cards()).toEqual([]);
  });

  it("Not now puts it away; Turn on opens the notification settings", async () => {
    await show(chats(3), offNotifications);
    fireEvent.click(await screen.findByTestId("notifications-off-dismiss"));
    await waitFor(() => expect(cards()).toEqual([]));
    cleanup();
    localStorage.clear();

    await show(chats(3), offNotifications);
    fireEvent.click(await screen.findByTestId("notifications-off-turn-on"));
    await screen.findByTestId("notifications");
  });
});
