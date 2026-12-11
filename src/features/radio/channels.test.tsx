// SPDX-License-Identifier: AGPL-3.0-only
// The Radio channels filter of the chat list and an open channel (#510), over the fake back end's radio (#509).
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import type { Account } from "../../app/session";
import { unwrap } from "../../backend/call";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, FAKE_RADIO_PORT, type FakeBackend, fakePeople, fakeRadio } from "../../backend/fake";
import { setLanguage, t } from "../../i18n";
import { resetForgetOldFolders } from "../chats/ChatFilter";
import { designChats } from "../chats/fixtures";
import { radioChannelId, radioChannelIndex } from "./channels";

configure({ asyncUtilTimeout: 4000 });

const accountIdHex = fakePeople[0]?.accountIdHex ?? "";
const self: Account = { accountRef: accountIdHex, accountIdHex, displayName: "Emil Dahl", signedOut: false };

let backend: FakeBackend;

function show({ radio = false }: { radio?: boolean } = {}) {
  backend = createFakeBackend({}, { seedChats: () => designChats(), computer: "macos" });
  if (radio) backend.radio.pairNow(FAKE_RADIO_PORT);
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App accounts={{ load: async () => [self] }} />
      </BackendProvider>
    </StrictMode>,
  );
}

const chip = (filter: string) => screen.queryByTestId(`list-filter-${filter}`);
const pressed = (filter: string) => chip(filter)?.getAttribute("aria-pressed");
const chatRows = () => within(screen.getByTestId("chats")).queryAllByTestId(/^chat-[0-9a-f]+$/);
const channelRows = () => within(screen.getByTestId("chats")).queryAllByTestId(/^radio-channel-\d+$/);
const text = (element: Element | null | undefined) => element?.textContent ?? "";
const disabled = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement | HTMLTextAreaElement).disabled;
const value = (testId: string) => (screen.getByTestId(testId) as HTMLTextAreaElement).value;

async function chatsShown() {
  await waitFor(() => expect(chatRows().length).toBeGreaterThan(0));
}

beforeEach(() => {
  resetForgetOldFolders();
  setLanguage("en");
  localStorage.clear();
});

afterEach(cleanup);

describe("the Radio channels chip (#510)", () => {
  it("is hidden without a radio", async () => {
    show();
    await chatsShown();
    expect(chip("all")).not.toBeNull();
    expect(chip("archived")).not.toBeNull();
    expect(chip("radio")).toBeNull();
  });

  it("appears unselected when a radio connects, and All stays chosen", async () => {
    show();
    await chatsShown();
    expect(chip("radio")).toBeNull();
    act(() => backend.radio.pairNow(FAKE_RADIO_PORT));
    await waitFor(() => expect(chip("radio")).not.toBeNull());
    expect(text(chip("radio"))).toBe(t("chats.filter-radio"));
    expect(pressed("radio")).toBe("false");
    expect(pressed("all")).toBe("true");
  });

  it("All, Direct, Groups and Archived never show a channel", async () => {
    show({ radio: true });
    await chatsShown();
    await waitFor(() => expect(chip("radio")).not.toBeNull());
    expect(channelRows()).toEqual([]);
    for (const filter of ["direct", "groups", "archived", "all"]) {
      fireEvent.click(chip(filter) as HTMLElement);
      await waitFor(() => expect(pressed(filter)).toBe("true"));
      // Each filter's list (or its empty state) is drawn, and no channel is among it.
      await waitFor(() =>
        expect(screen.queryByTestId("chat-scroller") ?? screen.queryByTestId(`list-filter-empty-${filter}`)).not.toBeNull(),
      );
      expect(channelRows()).toEqual([]);
      expect(screen.queryByTestId("radio-channels")).toBeNull();
    }
  });

  it("shows only the radio's channels, one row each with its name and last message", async () => {
    show({ radio: true });
    await chatsShown();
    backend.radio.setChannels([
      { index: 0, name: "Public" },
      { index: 2, name: "Hikers" },
    ]);
    fireEvent.click(await screen.findByTestId("list-filter-radio"));
    expect(pressed("radio")).toBe("true");
    expect(pressed("all")).toBe("false");
    const list = await screen.findByTestId("radio-channels");
    await waitFor(() => expect(channelRows().map((row) => row.dataset.testid)).toEqual(["radio-channel-0", "radio-channel-2"]));
    expect(chatRows()).toEqual([]);
    const [publicRow, hikers] = channelRows();
    expect(text(publicRow)).toContain("Public");
    expect(text(publicRow)).toContain("Sofie T1000: Loud and clear from the harbour 👍");
    expect(text(hikers)).toContain("Hikers");
    expect(text(hikers)).toContain(t("radio.channel-no-messages"));

    // A message that arrives is the row's last one.
    act(() => backend.radio.receiveOnChannel(2, "Cai", "trail is clear"));
    await waitFor(() => expect(text(within(list).getByTestId("radio-channel-2"))).toContain("Cai: trail is clear"));
  });

  it("goes away when the radio disconnects, and the list goes back to All", async () => {
    show({ radio: true });
    await chatsShown();
    fireEvent.click(await screen.findByTestId("list-filter-radio"));
    await screen.findByTestId("radio-channels");
    expect(chatRows()).toEqual([]);

    act(() => backend.radio.unplug(FAKE_RADIO_PORT));
    await waitFor(() => expect(chip("radio")).toBeNull());
    expect(pressed("all")).toBe("true");
    expect(screen.queryByTestId("radio-channels")).toBeNull();
    await chatsShown();

    // Back again, the chip is there and not chosen: the list stays on All.
    act(() => backend.radio.plug(FAKE_RADIO_PORT, fakeRadio));
    await waitFor(() => expect(chip("radio")).not.toBeNull());
    expect(pressed("radio")).toBe("false");
    expect(pressed("all")).toBe("true");
  });
});

describe("an open radio channel (#510)", () => {
  async function openPublic() {
    show({ radio: true });
    await chatsShown();
    fireEvent.click(await screen.findByTestId("list-filter-radio"));
    fireEvent.click(await screen.findByTestId("radio-channel-0"));
    await screen.findByTestId("radio-channel-composer");
  }
  const received = () => screen.queryAllByTestId("radio-channel-message");

  it("shows the messages with the sender names the radio gives, under the note that it is public", async () => {
    await openPublic();
    expect(text(await screen.findByTestId("chat-title"))).toBe("Public");
    expect(text(screen.getByTestId("radio-channel-note"))).toBe(t("radio.channel-note"));
    await waitFor(() => expect(received()).toHaveLength(2));
    expect(screen.getAllByTestId("radio-channel-sender").map((sender) => sender.textContent)).toEqual([
      "Hilltop-Rpt",
      "Sofie T1000",
    ]);
    expect(text(received()[0])).toContain("Repeater back up after the storm. Signal check anyone?");

    act(() => backend.radio.receiveOnChannel(0, null, "no name here"));
    await waitFor(() => expect(received()).toHaveLength(3));
    expect(text(screen.getAllByTestId("radio-channel-sender").at(-1))).toBe(t("radio.channel-someone"));
  });

  it("is text only: the composer has a field and a send button, and messages have no actions", async () => {
    await openPublic();
    const composer = screen.getByTestId("radio-channel-composer");
    expect(within(composer).getAllByRole("button")).toEqual([screen.getByTestId("radio-channel-send")]);
    expect(within(composer).getAllByRole("textbox")).toEqual([screen.getByTestId("radio-channel-text")]);
    await waitFor(() => expect(received()).toHaveLength(2));
    expect(within(screen.getByTestId("radio-channel-messages")).queryAllByRole("button")).toEqual([]);
  });

  it("sends to the channel: the message is kept as sent and shown as the user's", async () => {
    await openPublic();
    expect(disabled("radio-channel-send")).toBe(true);
    fireEvent.change(screen.getByTestId("radio-channel-text"), { target: { value: "Hello from the hill" } });
    expect(disabled("radio-channel-send")).toBe(false);
    fireEvent.click(screen.getByTestId("radio-channel-send"));

    await waitFor(() => expect(text(screen.queryByTestId("radio-channel-own"))).toContain("Hello from the hill"));
    expect(value("radio-channel-text")).toBe("");
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(accountIdHex));
    const kept = await unwrap(backend.commands.radioChannelMessages(scopeId, 0));
    expect(kept.at(-1)).toMatchObject({ text: "Hello from the hill", outgoing: true, sender: fakeRadio.name });
  });

  it("sends with Return on a computer", async () => {
    await openPublic();
    const field = screen.getByTestId("radio-channel-text");
    fireEvent.change(field, { target: { value: "on return" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await waitFor(() => expect(text(screen.queryByTestId("radio-channel-own"))).toContain("on return"));
  });

  it("says why a message wasn't sent, and keeps the text", async () => {
    await openPublic();
    fireEvent.change(screen.getByTestId("radio-channel-text"), { target: { value: "x".repeat(200) } });
    fireEvent.click(screen.getByTestId("radio-channel-send"));
    expect(text(await screen.findByTestId("radio-channel-error"))).toBe(t("errors.radio-channel-too-long"));
    expect(value("radio-channel-text")).toBe("x".repeat(200));
    expect(screen.queryByTestId("radio-channel-own")).toBeNull();
  });

  it("keeps its messages when the radio disconnects, and can't send until it is back", async () => {
    await openPublic();
    await waitFor(() => expect(received()).toHaveLength(2));
    act(() => backend.radio.unplug(FAKE_RADIO_PORT));
    expect(text(await screen.findByTestId("radio-channel-offline"))).toBe(t("errors.radio-channel-no-radio"));
    expect(disabled("radio-channel-text")).toBe(true);
    expect(disabled("radio-channel-send")).toBe(true);
    expect(received()).toHaveLength(2);
    expect(text(screen.getByTestId("chat-title"))).toBe("Public");

    act(() => backend.radio.plug(FAKE_RADIO_PORT, fakeRadio));
    await waitFor(() => expect(disabled("radio-channel-text")).toBe(false));
    expect(screen.queryByTestId("radio-channel-offline")).toBeNull();
  });
});

describe("a channel's id in the chats section", () => {
  it("is told apart from a group's", () => {
    expect(radioChannelIndex(radioChannelId(0))).toBe(0);
    expect(radioChannelIndex(radioChannelId(7))).toBe(7);
    expect(radioChannelIndex("ab".repeat(32))).toBeNull();
    expect(radioChannelIndex("radio-channel:x")).toBeNull();
    expect(radioChannelIndex(null)).toBeNull();
  });
});
