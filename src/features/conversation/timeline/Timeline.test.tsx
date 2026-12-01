// SPDX-License-Identifier: AGPL-3.0-only
// What the timeline shows. Where it scrolls is in tests/browser/timeline.spec.ts: jsdom has no layout.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unwrap } from "../../../backend/call";
import { BackendProvider } from "../../../backend/context";
import { createFakeBackend, type FakeBackend, fakePeople } from "../../../backend/fake";
import { seedChats } from "../../../backend/fake/chats";
import { setLanguage } from "../../../i18n";
import { translations } from "../../../i18n/language";
import { toasts } from "../../../ui";
import { Timeline, type TimelineHandle, type TimelineProps } from "./Timeline";
import { useConversationWindow } from "./useConversationWindow";

const self = fakePeople[0]?.accountIdHex ?? "";
const groupOf = (title: string) => seedChats(self).find(({ row }) => row.title === title)?.row.groupIdHex ?? "";

beforeEach(() => void vi.setSystemTime(new Date("2026-03-02T09:30:00Z")));
afterEach(() => {
  cleanup();
  toasts.dismiss();
  setLanguage("system");
  delete translations.de;
  vi.useRealTimers();
});

interface Options extends Partial<Omit<TimelineProps, "open">> {
  messageIdHex?: string;
  before?: (backend: FakeBackend) => void;
}

async function show(title: string, { messageIdHex, before, ...props }: Options = {}) {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(self));
  before?.(backend);
  function Screen() {
    const open = useConversationWindow({ scopeId, groupIdHex: groupOf(title), messageIdHex });
    return <Timeline open={open} renderMessage={({ message }) => <p>{message.timeline.plaintext}</p>} {...props} />;
  }
  const view = render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <Screen />
      </BackendProvider>
    </StrictMode>,
  );
  return { backend, group: groupOf(title), ...view };
}

describe("the messages", () => {
  it("are a list in a named region, under their days", async () => {
    await show("Weekend trip");
    expect(await screen.findAllByRole("listitem")).toHaveLength(50);
    expect(screen.getByRole("region", { name: "Messages" }).tabIndex).toBe(0);
    expect(screen.getAllByRole("heading", { level: 3 }).at(-1)?.textContent).toMatch(/Today|Yesterday/);
    expect(screen.queryByTestId("unread-divider")).toBeNull();
    expect(screen.queryByTestId("scroll-down")).toBeNull();
  });

  it("follow what comes", async () => {
    const onVisible = vi.fn();
    const { backend, group } = await show("Ana", { onVisible });
    await screen.findAllByRole("listitem");
    act(() => void backend.receiveMessage(group, "Hello there"));
    expect(screen.getByText("Hello there")).toBeTruthy();
    expect(onVisible).toHaveBeenCalled();
  });

  it("have the divider above the first unread one", async () => {
    await show("Book club");
    const divider = await screen.findByTestId("unread-divider");
    expect(divider.textContent).toBe("New messages");
    const item = divider.closest("li");
    expect([...document.querySelectorAll("li")].indexOf(item as HTMLLIElement)).toBe(5);
    expect(screen.getByRole("heading", { name: "New messages" })).toBe(divider);
  });

  it("get their place in a run, who they refer to, and the way to another message", async () => {
    const renderMessage = vi.fn(() => null);
    await show("Book club", { renderMessage });
    await screen.findAllByRole("listitem");
    expect(renderMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        cluster: { startsCluster: true, endsCluster: true },
        identities: expect.any(Map),
        showMessage: expect.any(Function),
      }),
    );
  });

  it("are closed with the screen", async () => {
    const { backend, unmount } = await show("Ana");
    await screen.findAllByRole("listitem");
    unmount();
    await waitFor(() => expect(backend.openSubscriptions()).toEqual([]));
  });
});

describe("another message", () => {
  it("is shown by the handle, or said to be gone", async () => {
    const ref = createRef<TimelineHandle>();
    const { backend } = await show("Weekend trip", { ref });
    await screen.findAllByRole("listitem");
    act(() => ref.current?.showMessage("00".repeat(32)));
    await waitFor(() => expect(toasts.active()?.title).toBe("Original message is no longer available"));
    const wanted = `${groupOf("Weekend trip")}${(0x1000 + 30).toString(16).padStart(32, "0")}`;
    act(() => ref.current?.showMessage(wanted));
    await waitFor(() => expect(document.querySelector(`[data-message-id="${wanted}"]`)).toBeTruthy());

    backend.fail("jumpConversationWindowToMessage", { code: "StorageBusy", details: "" });
    act(() => ref.current?.showMessage(`${groupOf("Weekend trip")}${(0x1000 + 200).toString(16).padStart(32, "0")}`));
    await waitFor(() => expect(toasts.active()).toMatchObject({ style: "error", title: "Couldn’t show the message" }));
    act(() => ref.current?.showLatest());
    await waitFor(() => expect(screen.getByText("Who brings the tent?")).toBeTruthy());
  });

  it("that the conversation was opened for is said to be gone once", async () => {
    const warning = vi.spyOn(toasts, "warning");
    await show("Ana", { messageIdHex: "00".repeat(32) });
    await screen.findAllByRole("listitem", {}, { timeout: 3000 });
    await waitFor(() => expect(warning).toHaveBeenCalled());
    warning.mockRestore();
  });
});

describe("without messages", () => {
  it("says it loads, connects, failed or has none", async () => {
    await show("Ana", { before: (backend) => void backend.hold("openConversationWindow") });
    expect(screen.getByRole("status").textContent).toContain("Loading…");
    cleanup();

    await show("Ana", { before: (backend) => backend.setRuntimePhase("suspended") });
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("Connecting…"));
    cleanup();

    const { backend } = await show("Ana", {
      before: (fake) => fake.fail("openConversationWindow", { code: "StorageBusy", details: "secret" }, Number.POSITIVE_INFINITY),
    });
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't load conversation");
    expect(document.body.textContent).not.toContain("secret");
    const asked = backend.calls("openConversationWindow").length;
    fireEvent.click(screen.getByTestId("retry"));
    expect(backend.calls("openConversationWindow").length).toBe(asked + 1);
    cleanup();

    await show("Choir");
    expect((await screen.findByTestId("empty-state")).textContent).toBe("No messages yet");
    cleanup();
    await show("Choir", { empty: <p>Carla invites you</p> });
    expect(await screen.findByText("Carla invites you")).toBeTruthy();
  });
});

it("is in the language in use", async () => {
  translations.de = { "timeline.new-messages": "Neue Nachrichten", "timeline.messages": "Nachrichten" };
  await show("Book club");
  await screen.findByTestId("unread-divider");
  act(() => setLanguage("de"));
  expect(screen.getByTestId("unread-divider").textContent).toBe("Neue Nachrichten");
  expect(screen.getByRole("region", { name: "Nachrichten" })).toBeTruthy();
});
