// SPDX-License-Identifier: AGPL-3.0-only
// The chat list's "Back up your profile" (#410, UI spec U8; board 7.9.2): after the first real chat (one besides the note
// to self with a message sent or received in it), once more a week later, then only in Profile.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import { appScreens, type Screens } from "../../app/screens";
import type { Account } from "../../app/session";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakeAccount, type FakeBackend, fakePeople } from "../../backend/fake";
import type { FakeChat } from "../../backend/fake/chats";
import { OFFER_AGAIN_AFTER_MS, recordOf, storedBackups } from "../../backend/fake/backups";
import { ChatList } from "./ChatList";
import type { FirstSteps } from "./FirstRun";
import { chatId, fakeChat } from "./fixtures";
import { makeNoteToSelf } from "../../backend/fake/noteToSelf";

const [ava] = fakePeople;
if (!ava) throw new Error("the fake knows nobody");
const self: Account = { accountRef: ava.accountIdHex, accountIdHex: ava.accountIdHex, displayName: "Ava", signedOut: false };

let backend: FakeBackend;

const steps = (): FirstSteps => ({ invite: vi.fn(), shareAgain: vi.fn(), addSomeone: vi.fn(), linkDevice: vi.fn() });
/** Three chats, so the card about people is over; with a message in each, or none. */
const chats = (message: string | null) =>
  Array.from({ length: 3 }, (_, index) => fakeChat({ title: `Friend ${index}`, message, direct: true }, index + 1));

/** The fake core's records, which last from one start to the next as its file does. */
const file = storedBackups(localStorage);
const record = () => recordOf(file, self.accountIdHex);

function show(seed: FakeChat[], before?: (backend: FakeBackend) => void) {
  backend = createFakeBackend({}, { seedChats: () => seed, backups: file });
  before?.(backend);
  const firstSteps = steps();
  const screens: Screens = {
    ...appScreens,
    sections: {
      ...appScreens.sections,
      chats: { ...appScreens.sections.chats, List: ({ collapsed }) => <ChatList collapsed={collapsed} firstSteps={firstSteps} /> },
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={screens} />
      </BackendProvider>
    </StrictMode>,
  );
}

const settle = () => act(() => new Promise((done) => setTimeout(done, 50)));
const shownCard = () => screen.queryByTestId("backup-card");

async function scope() {
  await waitFor(() => expect(backend.calls("openChatListWindow").length).toBeGreaterThan(0));
  return String(backend.calls("openChatListWindow")[0]?.[0]);
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 390;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("when the list offers the backup", () => {
  it("not before the first real chat, and then at once", async () => {
    show(chats(null));
    await screen.findByTestId(`chat-${chatId(1)}`);
    await settle();
    expect(shownCard()).toBeNull();
    expect(record().realChatAt).toBeNull();

    // A note to self with a message in it is no real chat.
    const scopeId = await scope();
    let note = "";
    await act(async () => {
      note = await makeNoteToSelf(backend.commands, scopeId);
    });
    act(() => void backend.receiveMessage(note, "Buy milk"));
    await screen.findByTestId(`chat-${note}`);
    await settle();
    expect(shownCard()).toBeNull();
    expect(record().realChatAt).toBeNull();

    // A message in a chat with somebody is.
    act(() => void backend.receiveMessage(chatId(2), "Hello"));
    const card = await screen.findByTestId("backup-card");
    expect(card.textContent).toContain("Back up your profile");
    expect(card.textContent).toContain(
      "Save a copy of your profile key, so you can sign in again if you lose this device.",
    );
    expect(within(card).getByTestId("backup-card-back-up").textContent).toBe("Back up");
    expect(within(card).getByTestId("backup-card-dismiss").textContent).toBe("Not now");
    // The card stores its offer in an effect after it is drawn (#541): wait for that, then see that it stays one.
    // Shown, once, though strict mode draws it twice.
    await waitFor(() => expect(record().offered).toHaveLength(1));
    await settle();
    expect(record().realChatAt).toBeTypeOf("number");
    expect(record().offered).toHaveLength(1);
  });

  it("is not shown again on the next start within the week, and once more after it", async () => {
    show(chats("Hi"));
    await screen.findByTestId("backup-card");
    await waitFor(() => expect(record().offered).toHaveLength(1));
    cleanup();

    show(chats("Hi"));
    await screen.findByTestId(`chat-${chatId(1)}`);
    await settle();
    expect(shownCard()).toBeNull();
    cleanup();

    // A week on.
    const [first] = record().offered;
    vi.spyOn(Date, "now").mockReturnValue((first ?? 0) + OFFER_AGAIN_AFTER_MS + 1);
    show(chats("Hi"));
    await screen.findByTestId("backup-card");
    await waitFor(() => expect(record().offered).toHaveLength(2));
    await settle();
    expect(record().offered).toHaveLength(2);
    cleanup();

    // Then only in Profile.
    vi.spyOn(Date, "now").mockReturnValue((first ?? 0) + 5 * OFFER_AGAIN_AFTER_MS);
    show(chats("Hi"));
    await screen.findByTestId(`chat-${chatId(1)}`);
    await settle();
    expect(shownCard()).toBeNull();
  });

  it("is never shown once the profile is backed up", async () => {
    show(chats("Hi"), (fake) => void fake.commands.markProfileBackedUp(self.accountIdHex, "file"));
    await screen.findByTestId(`chat-${chatId(1)}`);
    await settle();
    expect(shownCard()).toBeNull();
  });

  it("goes when the profile is backed up while it is shown", async () => {
    show(chats("Hi"));
    await screen.findByTestId("backup-card");
    await act(async () => void (await backend.commands.markProfileBackedUp(self.accountIdHex, "code")));
    await waitFor(() => expect(shownCard()).toBeNull());
  });

  it("is not shown for a profile whose key this device does not hold", async () => {
    show(chats("Hi"), (fake) =>
      fake.setAccounts([{ ...fakeAccount(self.accountIdHex, ava.npub, "Ava"), localSigning: false, externalSigning: true }]),
    );
    await screen.findByTestId(`chat-${chatId(1)}`);
    await waitFor(() => expect(record().realChatAt).toBeTypeOf("number"));
    await settle();
    expect(shownCard()).toBeNull();
  });

  it("Not now puts it away; Back up opens the backup, with back leading to Profile", async () => {
    show(chats("Hi"));
    fireEvent.click(await screen.findByTestId("backup-card-dismiss"));
    await waitFor(() => expect(shownCard()).toBeNull());
    cleanup();
    localStorage.clear();

    show(chats("Hi"));
    fireEvent.click(await screen.findByTestId("backup-card-back-up"));
    await screen.findByTestId("page-keys");
    await waitFor(() =>
      expect(screen.getByTestId("backup-state").textContent).toBe(
        "Not backed up yet. Your profile key is only on this device.",
      ),
    );
    fireEvent.click(within(screen.getByTestId("main")).getByTestId("back"));
    await screen.findByTestId("page-profile");
  });
});
