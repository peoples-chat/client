// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-linux/tests/app/thread_send_test.odin and the behaviour of whitenoise-linux/app/threads.odin: a thread is
// opened, read, answered, nested and left, in the app as it mounts a conversation, on the fake back end.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../app/App";
import { type AppContextValue, useApp } from "../../../app/context";
import { appScreens } from "../../../app/screens";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { toasts } from "../../../ui";

const self = fakePeople[0]?.accountIdHex ?? "";
const ana = fakePeople[1]?.accountIdHex ?? "";
const club = seedChats(self).find(({ row }) => row.title === "Book club")?.row.groupIdHex ?? "";

let backend: FakeBackend;
let app: AppContextValue;

const tokens = (content: string) => ({
  blocks: [{ type: "paragraph" as const, inlines: [{ type: "text" as const, content }] }],
  truncated: false,
  blankLinesBefore: [0],
});

async function show() {
  backend = createFakeBackend();
  const chats = {
    ...appScreens.sections.chats,
    ListActions: function Actions() {
      app = useApp();
      return null;
    },
  };
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App
          screens={{ Profile: appScreens.Profile, sections: { ...appScreens.sections, chats } }}
          accounts={{ load: async () => [{ accountRef: self, accountIdHex: self, displayName: "Emil Dahl", signedOut: false }] }}
        />
      </BackendProvider>
    </StrictMode>,
  );
  await screen.findByTestId("chats");
  act(() => app.navigation.select(club));
  await screen.findByTestId("conversation");
}

/** Ana writes a message to the club. Answers its id. */
function receive(text: string, thread: { root: string; parent: string } | null = null, sender = ana): string {
  let id = "";
  act(() => {
    id = backend.receiveEvent(club, {
      timeline: {
        sender,
        ...(sender === self && { direction: "sent" }),
        plaintext: text,
        contentTokens: tokens(text),
        ...(thread && {
          kind: 1111,
          thread: { rootMessageIdHex: thread.root, parentMessageIdHex: thread.parent },
          replyToMessageIdHex: thread.parent,
        }),
      },
    });
  });
  return id;
}

const conversation = () => within(screen.getByTestId("conversation"));
const rowOf = async (text: string) =>
  (await conversation().findByText(text)).closest<HTMLElement>("[data-message-id]") as HTMLElement;

async function menuItems(text: string) {
  const row = await rowOf(text);
  fireEvent.contextMenu(within(row).getByTestId("bubble"));
  const menu = await screen.findByTestId("action-menu");
  return menu;
}

async function replyInThread(text: string) {
  const menu = await menuItems(text);
  fireEvent.click(within(menu).getByTestId("action-thread"));
  await screen.findByTestId("thread-view");
}

async function write(text: string) {
  const field = screen.getByTestId("composer-text");
  fireEvent.change(field, { target: { value: text } });
  fireEvent.click(screen.getByTestId("composer-send"));
  await waitFor(() => expect((screen.getByTestId("composer-text") as HTMLTextAreaElement).value).toBe(""));
}

beforeEach(() => toasts.dismiss());
afterEach(cleanup);

describe("a thread", () => {
  it("is opened with Reply in thread, answered in, and left, and its root then counts the answers", async () => {
    await show();
    const root = receive("Who reads chapter 4?");
    await replyInThread("Who reads chapter 4?");

    // The bar, the root above the rule, and nothing below it yet.
    const view = within(screen.getByTestId("thread-view"));
    expect(view.getByTestId("thread-title").textContent).toBe("Thread");
    expect(document.activeElement).toBe(view.getByTestId("thread-title"));
    expect(view.getByTestId("thread-summary").textContent).toMatch(/: Who reads chapter 4\?$/);
    expect(within(view.getByTestId("thread-root")).getByText("Who reads chapter 4?")).toBeTruthy();
    expect(view.getByText("• THREAD •")).toBeTruthy();
    expect(view.getByTestId("thread-empty").textContent).toBe("No replies yet");
    expect(screen.queryByTestId("timeline")).toBeNull();

    await write("I do");
    expect(await view.findByText("I do")).toBeTruthy();
    expect(view.queryByTestId("thread-empty")).toBeNull();
    const [scopeId, group, parent, text, tags] = backend.calls("sendThreadMessage")[0] ?? [];
    expect([group, parent, text, tags]).toEqual([club, root, "I do", []]);
    expect(scopeId).toBeTruthy();
    // A thread message quotes nothing in its thread.
    expect(within(await rowOf("I do")).queryByTestId("quote")).toBeNull();

    fireEvent.click(view.getByTestId("thread-back"));
    await screen.findByTestId("timeline");
    expect(screen.queryByTestId("thread-view")).toBeNull();
    // The answer is in the thread; its root says how many there are, and has the focus.
    await waitFor(() => expect(conversation().queryByText("I do")).toBeNull());
    const chip = await screen.findByTestId("thread-replies");
    expect(chip.textContent).toBe("1 reply");
    expect(chip.dataset.root).toBe(root);
    await waitFor(() => expect(document.activeElement).toBe(chip));

    receive("Me too", { root, parent: root });
    await waitFor(() => expect(screen.getByTestId("thread-replies").textContent).toBe("2 replies"));
    fireEvent.click(screen.getByTestId("thread-replies"));
    const again = within(await screen.findByTestId("thread-view"));
    expect(again.getByText("I do")).toBeTruthy();
    expect(again.getByText("Me too")).toBeTruthy();
  });

  it("nests: an answer has a thread of its own, one level deeper, and Back leads out one level at a time", async () => {
    await show();
    const root = receive("Plans for May?");
    const answer = receive("A picnic", { root, parent: root });
    receive("Where?", { root, parent: answer });
    // Only the root is outside the thread, with its one answer counted.
    expect(conversation().queryByText("A picnic")).toBeNull();
    expect((await screen.findByTestId("thread-replies")).textContent).toBe("1 reply");

    fireEvent.click(screen.getByTestId("thread-replies"));
    const first = within(await screen.findByTestId("thread-view"));
    expect(first.getByText("A picnic")).toBeTruthy();
    // The answer's own answer is in its thread, which it counts.
    expect(first.queryByText("Where?")).toBeNull();
    const nested = first.getByTestId("thread-replies");
    expect(nested.textContent).toBe("1 reply");

    fireEvent.click(nested);
    await waitFor(() => expect(screen.getByTestId("thread-title").textContent).toBe("Thread · 2"));
    expect(within(screen.getByTestId("thread-root")).getByText("A picnic")).toBeTruthy();
    expect(within(screen.getByTestId("thread-view")).getByText("Where?")).toBeTruthy();
    await write("By the lake");
    const [, , parent] = backend.calls("sendThreadMessage")[0] ?? [];
    expect(parent).toBe(answer);

    fireEvent.click(screen.getByTestId("thread-back"));
    await waitFor(() => expect(screen.getByTestId("thread-title").textContent).toBe("Thread"));
    fireEvent.click(screen.getByTestId("thread-back"));
    await screen.findByTestId("timeline");
  });

  it("is left with Escape when its composer is empty, and not while something is written", async () => {
    await show();
    receive("Tea or coffee?");
    await replyInThread("Tea or coffee?");
    const field = screen.getByTestId("composer-text");
    fireEvent.change(field, { target: { value: "Tea" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByTestId("thread-view")).toBeTruthy();
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await screen.findByTestId("timeline");
  });

  it("offers Reply on a message outside a thread only, and Reply in thread on all but the open root", async () => {
    await show();
    const root = receive("Snacks?");
    receive("Crisps", { root, parent: root });
    let menu = await menuItems("Snacks?");
    expect(within(menu).queryByTestId("action-reply")).not.toBeNull();
    expect(within(menu).getByTestId("action-thread").textContent).toContain("Reply in thread");
    fireEvent.click(within(menu).getByTestId("action-thread"));
    await screen.findByTestId("thread-view");

    menu = await menuItems("Crisps");
    expect(within(menu).queryByTestId("action-reply")).toBeNull();
    expect(within(menu).queryByTestId("action-thread")).not.toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("action-menu")).toBeNull());

    // The root of the open thread has no menu: Reply would answer outside the thread.
    const plate = within(screen.getByTestId("thread-root"));
    expect(plate.getByText("Snacks?")).toBeTruthy();
    expect(plate.queryByTestId("action-row")).toBeNull();
  });

  it("from a client without a thread view is an inline reply when its parent is not loaded", async () => {
    await show();
    const missing = "ab".repeat(32);
    receive("An answer to something older", { root: missing, parent: missing });
    const row = await rowOf("An answer to something older");
    expect(within(row).getByTestId("quote")).toBeTruthy();
    expect(screen.queryByTestId("thread-replies")).toBeNull();
  });
});

describe("answering in a thread", () => {
  it("waits while the root is gone, says so, and keeps what was written", async () => {
    await show();
    const root = receive("Who has the key?", null, self);
    await replyInThread("Who has the key?");
    // One's own root is "You"'s in the bar.
    expect(screen.getByTestId("thread-summary").textContent).toBe("You: Who has the key?");
    expect(screen.queryByTestId("thread-placement")).toBeNull();
    const scopeId = backend.calls("openConversationWindow")[0]?.[0] ?? "";
    await act(async () => {
      await backend.commands.deleteMessage(scopeId, club, root);
    });
    const notice = await screen.findByTestId("thread-placement");
    expect(notice.textContent).toBe("Original message unavailable");
    expect(notice.getAttribute("role")).toBe("status");
    const field = screen.getByTestId("composer-text");
    fireEvent.change(field, { target: { value: "Me" } });
    expect((screen.getByTestId("composer-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(field, { key: "Enter" });
    expect((field as HTMLTextAreaElement).value).toBe("Me");
    expect(backend.calls("sendThreadMessage")).toHaveLength(0);
    expect(toasts.active()?.title).toBe("Original message unavailable");
  });

  it("gives back what was written when the send fails, says why, and logs none of it", async () => {
    const logged = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    await show();
    receive("Lunch at one?");
    await replyInThread("Lunch at one?");
    backend.fail("sendThreadMessage", { code: "Runtime", details: "relay refused" });
    await write("Yes");
    await waitFor(() => expect((screen.getByTestId("composer-text") as HTMLTextAreaElement).value).toBe("Yes"));
    expect(toasts.active()?.title).toBe("Couldn't send to the thread");

    backend.fail("sendThreadMessage", { code: "Runtime", details: "invalid app message payload: thread parent is unavailable" });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(toasts.active()?.title).toBe("Original message unavailable"));
    expect((screen.getByTestId("composer-text") as HTMLTextAreaElement).value).toBe("Yes");
    const said = logged.flatMap((spy) => spy.mock.calls.map((call) => JSON.stringify(call.map(String))));
    expect(said.filter((line) => line.includes("Yes") || line.includes("Lunch at one?"))).toEqual([]);
    for (const spy of logged) spy.mockRestore();
  });
});
