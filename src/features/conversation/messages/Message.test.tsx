// SPDX-License-Identifier: AGPL-3.0-only
// What a row says and does. How it looks is in tests/browser/messages.spec.ts.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, fakePeople } from "../../../backend/fake";
import type { FakeEvent } from "../../../backend/fake/conversations";
import { seedChats } from "../../../backend/fake/chats";
import { newKeys } from "../../../backend/fake/fixtures";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { setLanguage, t } from "../../../i18n";
import { isBubble } from "../actions/rules";
import { translations } from "../../../i18n/language";
import { toasts } from "../../../ui";
import { Timeline } from "../timeline/Timeline";
import { useConversationWindow } from "../timeline/useConversationWindow";
import { type MessageActions, openInBrowser } from "./actions";
import { ana, link, longMessages, mention, para, self, stateMessages, text, tokens } from "./fixtures";
import { Message, type MessageParts } from "./Message";
import { groupTones, hashedTone, type SenderTone } from "./senderTones";

const groupIdHex = seedChats(self.accountIdHex).find(({ row }) => row.title === "Neighbours")?.row.groupIdHex ?? "";

afterEach(() => {
  cleanup();
  toasts.dismiss();
  setLanguage("system");
  delete translations.de;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
});

async function show(
  events: FakeEvent[],
  {
    actions,
    parts,
    group = true,
    blockedAuthors,
    newest = false,
    senderTones,
    choosing,
  }: {
    senderTones?: ReadonlyMap<string, SenderTone>;
    choosing?: boolean;
    actions?: Partial<MessageActions>;
    parts?: MessageParts;
    group?: boolean;
    blockedAuthors?: ReadonlySet<string>;
    /** Every row is told it is the user's newest message. */
    newest?: boolean;
  } = {},
) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
  const ids = events.map((event) => backend.receiveEvent(groupIdHex, event));
  const all = { openProfile: vi.fn(), openChat: vi.fn(), openExternal: vi.fn(), ...actions };
  function Screen() {
    const open = useConversationWindow({ scopeId, groupIdHex });
    return (
      <Timeline
        open={open}
        blockedAuthors={blockedAuthors}
        renderMessage={(row) => (
          <Message {...row} ownAccountIdHex={self.accountIdHex} group={group} actions={all} parts={parts} newest={newest} senderTones={senderTones} choosing={choosing} />
        )}
      />
    );
  }
  const view = render(
    <BackendProvider backend={backend}>
      <Screen />
    </BackendProvider>,
  );
  await screen.findAllByTestId("timeline-row");
  const rowOf = (index: number) => {
    const row = view.container.querySelector<HTMLElement>(`[data-message-id="${ids[index]}"]`);
    if (!row) throw new Error("no such row");
    return row;
  };
  return { actions: all, rowOf, backend, ...view };
}

const said = (timeline: FakeEvent["timeline"], own = false): FakeEvent => {
  const sender = own ? self : ana;
  return { timeline: { sender: sender.accountIdHex, direction: own ? "sent" : "received", ...timeline } };
};
const body = (...inlines: Parameters<typeof para>) => ({ plaintext: "x", contentTokens: tokens(para(...inlines)) });

describe("a bubble", () => {
  it("says whose message it is, once a run", async () => {
    const { rowOf } = await show([said({ plaintext: "one" }), said({ plaintext: "two" }), said({ plaintext: "mine" }, true)]);
    expect(within(rowOf(0)).getByRole("group", { name: "Message from Ben" })).toBeTruthy();
    expect(within(rowOf(0)).getByTestId("sender").textContent).toBe("Ben");
    expect(within(rowOf(1)).queryByTestId("sender")).toBeNull();
    expect(within(rowOf(2)).getByRole("group", { name: "Your message" })).toBeTruthy();
    expect(within(rowOf(2)).queryByTestId("sender")).toBeNull();
  });

  it("has the time at the end of a run, and for a screen reader always", async () => {
    const { rowOf } = await show([said({ plaintext: "one" }), said({ plaintext: "two" })]);
    const meta = (index: number) => within(rowOf(index)).getByTestId("message-meta");
    expect(meta(0).className).toBe("ui-visually-hidden");
    expect(meta(1).className).toBe("message-meta");
    expect(meta(0).textContent).toMatch(/\d/);
  });

  it("names nobody in a chat of two", async () => {
    const { rowOf } = await show([said({ plaintext: "one" })], { group: false });
    expect(within(rowOf(0)).queryByTestId("sender")).toBeNull();
  });

  it("is another's that this account wrote elsewhere, as one's own", async () => {
    const { rowOf } = await show([said({ plaintext: "x", sender: self.accountIdHex, direction: "received", sourceMessageIdHex: null })]);
    expect(within(rowOf(0)).getByTestId("message").dataset.state).toBe("sent");
  });

  it("is of its text as it is when there is no Markdown", async () => {
    const { rowOf } = await show([said({ plaintext: ` a\n\n\n\nb <b>c</b> @${ana.npub} `, contentTokens: tokens() }), { ...said({ plaintext: "x" }) }]);
    expect(within(rowOf(0)).getByTestId("message-body").textContent).toBe("a\n\nb <b>c</b> @Ben");
  });

  it("opens the profile of its sender", async () => {
    const { actions, rowOf } = await show([said({ plaintext: "one" })]);
    fireEvent.click(within(rowOf(0)).getByTestId("sender"));
    expect(actions.openProfile).toHaveBeenCalledWith(ana.npub);
  });
});

// UI spec U26, after White Noise's GroupMessageIdentityLane and TimelineItem.swift (showsAvatar).
describe("a group's people", () => {
  const avatar = (row: HTMLElement) => within(row).queryByTestId("sender-avatar");

  it("have their picture at the end of each run, beside the bubble", async () => {
    const { rowOf } = await show([
      said({ plaintext: "one" }),
      said({ plaintext: "two" }),
      said({ plaintext: "three" }),
      said({ plaintext: "mine" }, true),
      said({ plaintext: "again" }),
    ]);
    expect(avatar(rowOf(0))).toBeNull();
    expect(avatar(rowOf(1))).toBeNull();
    expect(avatar(rowOf(2))).not.toBeNull();
    expect(avatar(rowOf(4))).not.toBeNull();
    // The name at the start of the run, the picture at its end.
    expect(within(rowOf(0)).queryByTestId("sender")).not.toBeNull();
    expect(within(rowOf(2)).queryByTestId("sender")).toBeNull();
    // Every message of the run keeps the lane, so their bubbles line up.
    for (const index of [0, 1, 2, 4]) expect(within(rowOf(index)).queryByTestId("sender-lane")).not.toBeNull();
  });

  it("have a picture once a run when it is one message", async () => {
    const { rowOf } = await show([said({ plaintext: "one" })]);
    const lane = within(rowOf(0)).getByTestId("sender-lane");
    expect(within(lane).getByTestId("sender-avatar")).toBeTruthy();
    expect(within(rowOf(0)).getByTestId("sender")).toBeTruthy();
  });

  it("have their print without a picture, named for a screen reader", async () => {
    const { rowOf } = await show([said({ plaintext: "one" })]);
    const button = within(rowOf(0)).getByTestId("sender-avatar");
    expect(button.getAttribute("aria-label")).toBe("Ben");
    expect(button.querySelector(".ui-avatar-print")).not.toBeNull();
    expect(within(button).queryByTestId("avatar-picture")).toBeNull();
  });

  it("open the sender's profile from the picture", async () => {
    const { actions, rowOf } = await show([said({ plaintext: "one" })]);
    fireEvent.click(within(rowOf(0)).getByTestId("sender-avatar"));
    expect(actions.openProfile).toHaveBeenCalledWith(ana.npub);
  });

  it("have no lane in one's own messages, nor in a chat of two", async () => {
    const own = await show([said({ plaintext: "mine" }, true)]);
    expect(within(own.rowOf(0)).queryByTestId("sender-lane")).toBeNull();
    cleanup();
    const direct = await show([said({ plaintext: "one" })], { group: false });
    expect(within(direct.rowOf(0)).queryByTestId("sender-lane")).toBeNull();
    expect(avatar(direct.rowOf(0))).toBeNull();
  });

  it("have no lane while messages are chosen, and keep their names", async () => {
    const { rowOf } = await show([said({ plaintext: "one" })], { choosing: true });
    expect(within(rowOf(0)).queryByTestId("sender-lane")).toBeNull();
    expect(avatar(rowOf(0))).toBeNull();
    expect(within(rowOf(0)).getByTestId("sender")).toBeTruthy();
  });

  it("have no lane beside a line about the group", async () => {
    await show(stateMessages());
    const lines = screen.getAllByTestId("system-row");
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.closest('[data-testid="timeline-row"]')?.querySelector('[data-testid="sender-lane"]')).toBeNull();
    }
  });

  it("have their names in the colour the group gives them", async () => {
    const tones = new Map<string, SenderTone>([[ana.accountIdHex.toLowerCase(), "olive"]]);
    const { rowOf } = await show([said({ plaintext: "one" })], { senderTones: tones });
    const name = within(rowOf(0)).getByTestId("sender");
    expect(name.dataset.tone).toBe("olive");
    expect(name.className).toContain("message-sender-olive");
  });

  it("all differ in colour in a group of eight", async () => {
    const people = [...fakePeople.map(({ accountIdHex }) => accountIdHex), ...newKeys];
    expect(new Set(people).size).toBe(8);
    const tones = groupTones(people);
    const others = people.filter((id) => id !== self.accountIdHex);
    const { rowOf } = await show(
      others.map((sender) => ({ timeline: { sender, direction: "received", plaintext: "hej" } }) as FakeEvent),
      { senderTones: tones },
    );
    const shown = others.map((_, index) => within(rowOf(index)).getByTestId("sender").dataset.tone);
    expect(shown).toHaveLength(7);
    expect(new Set([...shown, tones.get(self.accountIdHex.toLowerCase())]).size).toBe(8);
  });

  it("have the hash's colour before the group is read", async () => {
    const { rowOf } = await show([said({ plaintext: "one" })]);
    expect(within(rowOf(0)).getByTestId("sender").dataset.tone).toBe(hashedTone(ana.accountIdHex));
  });
});

describe("how far it got", () => {
  const own = (change: FakeEvent["timeline"]) => said({ plaintext: "x", ...change }, true);

  it("is said of one's own messages", async () => {
    const { rowOf } = await show([
      own({ sourceMessageIdHex: null }),
      own({ invalidationStatus: "local_publish_failed" }),
      own({}),
      said({ plaintext: "theirs" }),
    ]);
    expect(within(rowOf(0)).getByRole("img", { name: "Sending…" })).toBeTruthy();
    expect(within(rowOf(1)).getByRole("img", { name: "Not delivered" })).toBeTruthy();
    expect(within(rowOf(2)).getByRole("img", { name: "Sent" })).toBeTruthy();
    expect(within(rowOf(3)).queryByTestId("delivery")).toBeNull();
  });

  it("is a way to the options of one that failed", async () => {
    const showFailed = vi.fn();
    const edit = { editCount: 1, latestEditMessageIdHex: "0a", editedAt: 1 };
    const failed = { invalidationStatus: "local_publish_failed" };
    const { rowOf } = await show([own(failed), own({ ...failed, edit }), own({ ...failed, deleted: true })], { actions: { showFailed } });
    fireEvent.click(within(rowOf(0)).getByRole("button", { name: "Not delivered. Tap for options." }));
    expect(showFailed).toHaveBeenCalledWith(rowOf(0).dataset.messageId);
    // The notice takes the place of the time, unless there is more to say.
    expect(within(rowOf(0)).getByTestId("message-meta").className).toBe("ui-visually-hidden");
    expect(within(rowOf(1)).getByTestId("message-meta").className).toBe("message-meta");
    expect(within(rowOf(2)).queryByTestId("failed-notice")).toBeNull();
    expect(within(rowOf(2)).queryByTestId("delivery")).toBeNull();
  });

  it("goes with edits and reports", async () => {
    const showEdits = vi.fn();
    const edit = { editCount: 1, latestEditMessageIdHex: "0a", editedAt: 1 };
    const { rowOf } = await show([own({ edit }), said({ plaintext: "x", hasReports: true })], { actions: { showEdits } });
    fireEvent.click(within(rowOf(0)).getByRole("button", { name: "Edited" }));
    expect(showEdits).toHaveBeenCalledTimes(1);
    expect(within(rowOf(1)).getByRole("img", { name: "Reported message" })).toBeTruthy();
  });
});

describe("the word under the user's newest message (U10)", () => {
  const own = (change: FakeEvent["timeline"]) => said({ plaintext: "x", ...change }, true);
  const radio = (confirmation: "confirmed" | null): FakeEvent["radio"] => ({
    messageIdHex: "", outgoing: true, sentAtMs: 1, confirmation, confirmedAtMs: null, receivedAtMs: null, hops: null,
    snrQuarterDb: null,
  });

  it("is Sent once it went out, from this device or another, and under a poll", async () => {
    const { rowOf } = await show(
      [own({}), said({ plaintext: "x", sender: self.accountIdHex, direction: "received", sourceMessageIdHex: null }), own({ kind: 1068 })],
      { newest: true },
    );
    for (const index of [0, 1, 2]) expect(within(rowOf(index)).getByTestId("message-sent").textContent).toBe("Sent");
    // The tick stays in the bubble.
    expect(within(rowOf(0)).getByRole("img", { name: "Sent" })).toBeTruthy();
  });

  it("is not there while it waits, when it failed, was deleted or is somebody else's", async () => {
    const { rowOf } = await show(
      [
        own({ sourceMessageIdHex: null }),
        own({ invalidationStatus: "local_publish_failed" }),
        own({ deleted: true }),
        said({ plaintext: "theirs" }),
      ],
      { newest: true, actions: { showFailed: vi.fn() } },
    );
    for (const index of [0, 1, 2, 3]) expect(within(rowOf(index)).queryByTestId("message-sent")).toBeNull();
    expect(within(rowOf(0)).getByRole("img", { name: "Sending…" })).toBeTruthy();
    expect(within(rowOf(1)).getByTestId("failed-notice")).toBeTruthy();
  });

  it("is not there on one that went by radio: its line is m-chat-radio's", async () => {
    const { rowOf } = await show(
      [{ ...own({ sourceMessageIdHex: null }), radio: radio("confirmed") }, { ...own({}), radio: radio("confirmed") }],
      { newest: true },
    );
    for (const index of [0, 1]) {
      expect(within(rowOf(index)).queryByTestId("message-sent")).toBeNull();
      expect(within(rowOf(index)).getByTestId("message-radio")).toBeTruthy();
    }
    expect(within(rowOf(0)).getByRole("img", { name: "Confirmed by the other radio" })).toBeTruthy();
  });

  it("is only under the newest", async () => {
    const { rowOf } = await show([own({})]);
    expect(within(rowOf(0)).queryByTestId("message-sent")).toBeNull();
  });

  it("is in Danish", async () => {
    setLanguage("da");
    const { rowOf } = await show([own({})], { newest: true });
    expect(within(rowOf(0)).getByTestId("message-sent").textContent).toBe("Sendt");
  });
});

describe("a link", () => {
  const address = "https://example.com/plan";
  const withLink = said(body(text("see "), link(address, "the plan")));

  it("has no address of its own and opens only when asked", async () => {
    const { actions } = await show([withLink]);
    const shown = screen.getByRole("link", { name: "the plan" });
    expect(shown.hasAttribute("href")).toBe(false);
    expect(shown.tabIndex).toBe(0);
    fireEvent.click(shown);
    expect(actions.openExternal).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "This link opens example.com:" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("cancel-link"));
    expect(screen.queryByTestId("link-sheet")).toBeNull();
    fireEvent.keyDown(shown, { key: "Enter" });
    fireEvent.click(screen.getByTestId("open-link"));
    expect(actions.openExternal).toHaveBeenCalledWith(address);
    expect(screen.queryByTestId("link-sheet")).toBeNull();
  });

  it("can be copied, in the sheet or by its menu", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await show([withLink]);
    const shown = screen.getByRole("link", { name: "the plan" });
    fireEvent.click(shown);
    await act(async () => void fireEvent.click(screen.getByTestId("copy-link")));
    expect(writeText).toHaveBeenLastCalledWith(address);
    expect(toasts.active()?.title).toBe("Copied");
    await act(async () => void fireEvent.contextMenu(shown));
    expect(writeText).toHaveBeenCalledTimes(2);
  });

  it("leads to people and chats in the app", async () => {
    const chat = "ab".repeat(16);
    const { actions } = await show([said(body(link(`marmot://chat/${chat}`, "our chat"), text(" "), mention(ana)))]);
    fireEvent.click(screen.getByRole("link", { name: "our chat" }));
    expect(actions.openChat).toHaveBeenCalledWith(chat);
    fireEvent.click(screen.getByRole("link", { name: "@Ben" }));
    expect(actions.openProfile).toHaveBeenCalledWith(ana.npub);
    expect(screen.queryByTestId("link-sheet")).toBeNull();
  });

  it("is text when it leads nowhere", async () => {
    const { rowOf } = await show([said(body(link("javascript:alert(1)", "bad"), text(" "), link("marmot://chat/x", "worse")))]);
    expect(within(rowOf(0)).queryByRole("link")).toBeNull();
    expect(within(rowOf(0)).getByTestId("message-body").textContent).toBe("bad worse");
  });

  it("opens a window that does not know who opened it, or says that it could not", async () => {
    const opened = { opener: window as Window | null, location: { href: "" } };
    const open = vi.spyOn(window, "open").mockReturnValue(opened as Window);
    await openInBrowser(address);
    expect(opened).toEqual({ opener: null, location: { href: address } });
    open.mockReturnValue(null);
    await openInBrowser(address);
    expect(toasts.active()?.title).toBe("Couldn’t open the link");
  });

  describe("in the app", () => {
    const opener = (answer: () => Promise<unknown>) => {
      vi.stubGlobal("isTauri", true);
      const calls: { command: string; args: unknown }[] = [];
      mockIPC((command, args) => {
        calls.push({ command, args });
        return answer();
      });
      return calls;
    };
    afterEach(() => clearMocks());

    it("hands a web link to the system's browser through Tauri's opener, and opens no window", async () => {
      const calls = opener(async () => null);
      const open = vi.spyOn(window, "open");
      const before = window.location.href;
      await openInBrowser(address);
      await openInBrowser("http://example.com/");
      expect(calls).toEqual([
        { command: "plugin:opener|open_url", args: { url: address } },
        { command: "plugin:opener|open_url", args: { url: "http://example.com/" } },
      ]);
      expect(open).not.toHaveBeenCalled();
      expect(window.location.href).toBe(before);
      expect(toasts.active()).toBeNull();
    });

    it("says that it could not when the opener refuses", async () => {
      opener(() => Promise.reject(new Error("forbidden")));
      await openInBrowser(address);
      expect(toasts.active()?.title).toBe("Couldn’t open the link");
    });

    it("asks nothing for a link that is not http or https, which its capability does not allow", async () => {
      const calls = opener(async () => null);
      for (const url of ["mailto:a@b.com", "tel:+15551234567", "file:///etc/passwd", "javascript:alert(1)"]) {
        toasts.dismiss();
        await openInBrowser(url);
        expect(toasts.active()?.title).toBe("Couldn’t open the link");
      }
      expect(calls).toEqual([]);
    });
  });

  const clipboard = () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    return writeText;
  };

  it("has a copy action for screen readers, also where there is no sheet", async () => {
    const writeText = clipboard();
    const chat = `marmot://chat/${"ab".repeat(16)}`;
    await show([withLink, said(body(link(chat, "our chat"), text(" "), link(address, "the plan")))]);
    expect(screen.getAllByTestId("copy-message-link").map((button) => button.textContent)).toEqual([
      "Copy link",
      expect.stringMatching(/^Copy link: chat\/abab/),
      "Copy link: example.com/plan",
    ]);
    const copy = screen.getByRole("button", { name: /^Copy link: chat/ });
    expect(copy.tabIndex).toBe(-1);
    await act(async () => void fireEvent.click(copy));
    expect(writeText).toHaveBeenLastCalledWith(chat);
  });

  it("is copied from the keyboard", async () => {
    const writeText = clipboard();
    await show([withLink]);
    const shown = screen.getByRole("link", { name: "the plan" });
    await act(async () => void fireEvent.keyDown(shown, { key: "c" }));
    expect(writeText).not.toHaveBeenCalled();
    await act(async () => void fireEvent.keyDown(shown, { key: "c", metaKey: true }));
    expect(writeText).toHaveBeenCalledWith(address);
  });

  describe("under a finger", () => {
    const send = (type: string, x = 0, pointerType = "touch") => {
      const event = Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x }), { pointerType });
      return act(async () => void fireEvent(screen.getByRole("link", { name: "the plan" }), event));
    };
    const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
    const click = () => fireEvent.click(screen.getByRole("link", { name: "the plan" }));
    const start = async () => {
      const writeText = clipboard();
      await show([withLink]);
      vi.useFakeTimers();
      return writeText;
    };

    it("is copied when held, and then does not open", async () => {
      const writeText = await start();
      await send("pointerdown");
      await wait(499);
      expect(writeText).not.toHaveBeenCalled();
      await wait(1);
      expect(writeText).toHaveBeenCalledExactlyOnceWith(address);
      await send("contextmenu");
      expect(writeText).toHaveBeenCalledTimes(1);
      await send("pointerup");
      click();
      expect(screen.queryByTestId("link-sheet")).toBeNull();
      await send("pointerdown");
      await send("pointerup");
      click();
      expect(screen.getByTestId("link-sheet")).toBeTruthy();
    });

    it("is copied once when the menu comes before", async () => {
      const writeText = await start();
      await send("pointerdown");
      await wait(400);
      await send("contextmenu");
      await wait(500);
      expect(writeText).toHaveBeenCalledTimes(1);
      click();
      expect(screen.queryByTestId("link-sheet")).toBeNull();
    });

    it.each([
      ["moves", "pointermove", 11],
      ["is lifted", "pointerup", 0],
      ["scrolls", "pointercancel", 0],
    ])("is not copied when it %s", async (_, type, x) => {
      const writeText = await start();
      await send("pointerdown");
      await wait(300);
      await send(type, x);
      await wait(500);
      expect(writeText).not.toHaveBeenCalled();
    });

    it("is copied when it trembles, and never by holding a mouse", async () => {
      const writeText = await start();
      await send("pointerdown", 0, "mouse");
      await wait(600);
      expect(writeText).not.toHaveBeenCalled();
      await send("pointerdown");
      await send("pointermove", 4);
      await wait(500);
      expect(writeText).toHaveBeenCalledTimes(1);
    });
  });
});

describe("a moment", () => {
  it("says it in full, and follows the clock when relative", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-03-06T18:20:00Z"));
    const unixSeconds = String(Date.UTC(2026, 2, 6, 18, 30) / 1000);
    await show([said(body({ type: "timestamp", unixSeconds, style: "relative" }))]);
    const time = screen.getByTestId("md-time");
    expect(time.textContent).toMatch(/^in (10|9) minutes/);
    expect(time.title).toContain("Friday, March 6, 2026");
    for (let minute = 0; minute < 3; minute += 1) await act(async () => void vi.advanceTimersByTime(61_000));
    expect(time.textContent).toMatch(/^in 6 minutes/);
  });

  const visibility = (value: DocumentVisibilityState) => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(value);
    return act(async () => void fireEvent(document, new Event("visibilitychange")));
  };
  const moment = (style: "relative" | "longDateTime") =>
    said(body({ type: "timestamp", unixSeconds: String(Date.UTC(2026, 2, 6, 18, 30) / 1000), style }));

  it("waits while nobody sees it, and is right on coming back", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-03-06T18:20:00Z"));
    await show([moment("relative")]);
    const time = screen.getByTestId("md-time");
    const before = time.textContent;
    await visibility("hidden");
    for (let minute = 0; minute < 5; minute += 1) await act(async () => void vi.advanceTimersByTime(60_000));
    expect(time.textContent).toBe(before);
    await visibility("visible");
    expect(time.textContent).toMatch(/^in 4 minutes/);
    for (let minute = 0; minute < 2; minute += 1) await act(async () => void vi.advanceTimersByTime(61_000));
    expect(time.textContent).toMatch(/^in [12] minutes?/);
  });

  describe("with another time zone", () => {
    /** The device's, for whoever names none. */
    let zone = "UTC";
    const { DateTimeFormat } = Intl;
    const inZone = () =>
      vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locales, options) {
        return new DateTimeFormat(locales, { ...options, timeZone: options?.timeZone ?? zone });
      } as typeof Intl.DateTimeFormat);

    it.each([
      ["on coming back", () => visibility("visible")],
      ["in front again", () => act(async () => void fireEvent(window, new Event("focus")))],
    ])("is written anew %s, and so is the time of every message", async (_, notice) => {
      zone = "UTC";
      inZone();
      await show([moment("longDateTime"), said({ plaintext: "x" })]);
      const time = screen.getByTestId("md-time");
      const shownAt = () => screen.getAllByTestId("message-meta").map((meta) => meta.textContent);
      const before = shownAt();
      expect(time.textContent).toContain("6:30");
      zone = "Asia/Kolkata";
      await notice();
      expect(time.textContent).toContain("12:00");
      expect(time.title).toContain("Saturday, March 7");
      expect(shownAt()).not.toEqual(before);
    });

    it("is written anew in the locale of the device", async () => {
      zone = "UTC";
      inZone();
      await show([moment("longDateTime")]);
      const time = screen.getByTestId("md-time");
      expect(time.textContent).toContain("6:30");
      vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB");
      await act(async () => void fireEvent(window, new Event("languagechange")));
      expect(time.textContent).toContain("18:30");
    });
  });
});

describe("lines and cards", () => {
  it("are there for what MDK vouches for and what has something to say", async () => {
    await show(stateMessages());
    expect(screen.getAllByTestId("system-row").map((row) => row.textContent)).toEqual([
      "Ana added Dan",
      "You set disappearing messages to 7 days",
    ]);
    expect(screen.getAllByTestId("deleted").map((row) => row.textContent)).toEqual([
      "This message was deleted.",
      "You deleted this message.",
      "This message was deleted by an admin.",
    ]);
    expect(screen.getAllByTestId("agent-operation")).toHaveLength(1);
    expect(screen.getByTestId("agent-activity").textContent).toBe("Reading the recipe");
    expect(screen.getByRole("img", { name: "Thinking" })).toBeTruthy();
    expect(screen.getByText("This poll can’t be displayed.")).toBeTruthy();
    expect(screen.getAllByTestId("attachment").map((row) => row.textContent)).toEqual(["shopping.pdf", "Unsupported attachment."]);
    expect(screen.getByTestId("standalone-emoji").textContent).toContain("🎉");
  });

  it("draw a call that is over as a line, red when the user missed it, and nothing for another call signal (#997)", async () => {
    const signal = (call: FakeEvent["call"], sender = ana.accountIdHex): FakeEvent => ({
      timeline: { kind: 10, plaintext: '{"v":1,"ns":"pika.call","type":"call.end"}', sender },
      call,
    });
    const line = { callId: "c", caller: ana.accountIdHex, video: false, durationSecs: null };
    await show([
      signal({ ...line, outcome: "answered", durationSecs: 252 }),
      signal({ ...line, outcome: "missed", video: true }),
      signal({ ...line, outcome: "missed", caller: self.accountIdHex }, self.accountIdHex),
      signal({ ...line, outcome: "declined" }),
      signal({ ...line, outcome: "declined", caller: self.accountIdHex, video: true }, self.accountIdHex),
      signal(null),
    ]);
    const lines = screen.getAllByTestId("call-line");
    expect(lines.map((row) => row.textContent)).toEqual([
      "Voice call, 04:12",
      "Missed video call",
      "Voice call, not answered",
      "Declined voice call",
      "Video call declined",
    ]);
    expect(lines.map((row) => row.dataset.missed === "true")).toEqual([false, true, false, false, false]);
    // No bubble, so no actions.
    for (const row of lines) {
      expect(row.closest("[data-testid=timeline-row]")?.querySelector("[data-testid=message]")).toBeNull();
    }
    expect(isBubble({ kind: 10 } as TimelineMessageRecord, t)).toBe(false);
  });

  it("show what is left of a message as other features draw it", async () => {
    const parts: MessageParts = { attachments: () => <b>a picture</b>, poll: () => <b>a poll</b>, sticker: () => <b>a sticker</b> };
    const poll = { question: "Tea?", options: [], pollType: "singleChoice" as const, participants: 0, localSelection: [], creator: "", endsAt: null, open: true };
    const sticker = { packCoordinate: "", shortcode: "", plaintextSha256: "" };
    const events = [...stateMessages().slice(-1), said({ kind: 1068, poll }), said({ sticker })];
    await show(events, { parts });
    for (const part of ["a picture", "a poll", "a sticker"]) expect(screen.getByText(part)).toBeTruthy();
    cleanup();
    await show(events.slice(1));
    expect(screen.getByText("Poll: Tea?")).toBeTruthy();
    expect(screen.getByText("Sticker")).toBeTruthy();
  });

  it("show the event of another app", async () => {
    await show(stateMessages());
    fireEvent.click(screen.getByRole("button", { name: /Unsupported event Kind 4242.*View event data/ }));
    const sheet = screen.getByRole("dialog", { name: "Event data" });
    expect(within(sheet).getByTestId("event-json").textContent).toContain('"content": "{\\"move\\":\\"e4\\"}"');
    expect(within(sheet).getByRole("button", { name: "Copy JSON" })).toBeTruthy();
  });

  it("show four kinds of reactions and how many more", async () => {
    await show(stateMessages());
    expect(screen.getByTestId("reactions").textContent).toBe("8 reactions👍❤️ 2😂 3🎉 4+2");
  });

  // ReactionPills.kt: a count of one is not drawn, and the accessible name still has it.
  it("show one reaction as its emoji alone, saying how many to a screen reader", async () => {
    await show(stateMessages());
    expect(screen.getByRole("img", { name: "👍, 1 reaction" }).textContent).toBe("👍");
    expect(screen.getByRole("img", { name: "❤️, 2 reactions" }).textContent).toBe("❤️ 2");
    cleanup();
    await show(stateMessages(), { actions: { toggleReaction: vi.fn(), showReactions: vi.fn() } });
    const chips = screen.getAllByTestId("reaction");
    expect(chips.map((chip) => chip.textContent)).toEqual(["👍", "❤️ 2", "😂 3", "🎉 4"]);
    expect(chips.map((chip) => chip.getAttribute("aria-label"))).toEqual([
      "👍, 1 reaction",
      "❤️, 2 reactions",
      "😂, 3 reactions",
      "🎉, 4 reactions",
    ]);
    expect(screen.getByRole("button", { name: "👍, 1 reaction" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("a quote", () => {
  const reply = said({ plaintext: "yes", replyToMessageIdHex: "ff".repeat(32) });

  it("says when its message is not there, and still leads to it", async () => {
    await show([reply]);
    fireEvent.click(screen.getByRole("button", { name: "Reply to Message: Message unavailable" }));
    await vi.waitFor(() => expect(toasts.active()?.title).toBe("Original message is no longer available"));
  });
});

// TimelineStore.swift: setBlockedAuthorIds, visibleTimelineItem and replyPreview.
describe("somebody blocked", () => {
  const quoted = { messageIdHex: "ee".repeat(32), replyToMessageIdHex: null, sender: ana.accountIdHex, plaintext: "secret" };
  const preview = { ...quoted, contentTokens: tokens(para(text("secret"))), kind: 9, sticker: null, media: [], deleted: false, deletionSource: "unknown" };
  const reply = said({ plaintext: "answer", replyToMessageIdHex: quoted.messageIdHex, replyPreview: { ...preview, invalidationStatus: null, thread: null } as never }, true);

  it("is not heard: their messages of every kind are left out, matched in any case", async () => {
    const blocked = new Set([ana.accountIdHex.toLowerCase()]);
    const upper = { timeline: { sender: ana.accountIdHex.toUpperCase(), direction: "received", plaintext: "shouting" } } as FakeEvent;
    await show([said({ plaintext: "hidden" }), upper, said({ plaintext: "seen" }, true), said({ plaintext: "also hidden", kind: 1068 })], {
      blockedAuthors: blocked,
    });
    // The chat's earlier messages are by others.
    const rows = screen.getAllByTestId("timeline-row").map((row) => row.textContent ?? "");
    expect(rows).toHaveLength(3);
    expect(rows.at(-1)).toContain("seen");
    expect(screen.queryByText("hidden")).toBeNull();
    expect(screen.queryByText("shouting")).toBeNull();
  });

  it("is not quoted: a reply to them stays, without their words", async () => {
    await show([reply], { blockedAuthors: new Set([ana.accountIdHex]) });
    expect(screen.getByText("answer")).toBeTruthy();
    expect(screen.queryByTestId("quote")).toBeNull();
    expect(screen.queryByText("secret")).toBeNull();
    cleanup();
    await show([reply]);
    expect(screen.getByTestId("quote").textContent).toContain("secret");
  });

  it("leaves the empty conversation when they wrote everything, and is heard again when unblocked", async () => {
    const backend = createFakeBackend();
    const { scopeId } = await unwrap(backend.commands.activateAccountScope(self.accountIdHex));
    backend.receiveEvent(groupIdHex, said({ plaintext: "only theirs" }));
    const everybody = new Set(fakePeople.map(({ accountIdHex }) => accountIdHex));
    function Screen({ blocked }: { blocked: ReadonlySet<string> }) {
      const open = useConversationWindow({ scopeId, groupIdHex });
      return <Timeline open={open} blockedAuthors={blocked} renderMessage={({ message }) => <p>{message.timeline.plaintext}</p>} />;
    }
    const view = render(
      <BackendProvider backend={backend}>
        <Screen blocked={everybody} />
      </BackendProvider>,
    );
    expect(await screen.findByText("No messages yet")).toBeTruthy();
    expect(screen.queryByTestId("timeline-row")).toBeNull();
    view.rerender(
      <BackendProvider backend={backend}>
        <Screen blocked={new Set()} />
      </BackendProvider>,
    );
    expect(await screen.findByText("only theirs")).toBeTruthy();
  });
});

describe("a long message", () => {
  it("is folded, or read on its own", async () => {
    const { rowOf } = await show(longMessages());
    const first = within(rowOf(0));
    expect(first.getByTestId("message-body").textContent).not.toContain("Line 20");
    fireEvent.click(first.getByRole("button", { name: "Read more" }));
    expect(first.getByTestId("message-body").textContent).toContain("Line 20");
    expect(first.queryByTestId("read-more")).toBeNull();
    fireEvent.click(within(rowOf(1)).getByRole("button", { name: "Read more" }));
    // Its Markdown cannot be shown whole, so the text is as it was written.
    expect(screen.getByRole("dialog", { name: "Message" }).textContent).toContain("word ".repeat(1800));
  });
});

it("says everything in the language in use", async () => {
  translations.de = { "messages.deleted": "Diese Nachricht wurde gelöscht.", "messages.sent": "Gesendet" };
  const { rowOf } = await show([said({ deleted: true }), said({ plaintext: "x" }, true)]);
  act(() => setLanguage("de"));
  expect(screen.getByTestId("deleted").textContent).toBe("Diese Nachricht wurde gelöscht.");
  expect(within(rowOf(1)).getByRole("img", { name: "Gesendet" })).toBeTruthy();
});
