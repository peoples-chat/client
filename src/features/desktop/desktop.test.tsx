// SPDX-License-Identifier: AGPL-3.0-only
// The computer's integration in the app over the fake back end: notifications in the user's words, a click that opens its
// chat on its account, the menu bar's commands and keys, and the Desktop settings. The rules on the Rust side are tested
// there (core/crates/domain/src/api/desktop.rs).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../../app/App";
import type { Commands, NotificationPresentation, NotificationRoute } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakePeople, fakePhone } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp as makeSignUp } from "../onboarding/signUp";
import { followNicknames } from "../profile/nicknames";
import { backendAccounts } from "../settings/account/rules";
import { desktopLabels, menuState } from "./menu";
import { wordNotification } from "./words";

const id = (index: number) => fakePeople[index]?.accountIdHex ?? "";
const chatOf = (accountIdHex: string) => seedChats(accountIdHex)[0]?.row.groupIdHex ?? "";
const alice = "a".repeat(64);

function open(overrides: Partial<Commands> = {}, phone: ReturnType<typeof fakePhone> | null = null) {
  const backend = createFakeBackend(overrides, { phone });
  render(
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={createSignUp()}>
        <App accounts={backendAccounts(backend)} />
      </SignUpProvider>
    </BackendProvider>,
  );
  return backend;
}

const createSignUp = () => makeSignUp({ service: createFakeIdentityService() });

const presentation = (changes: Partial<NotificationPresentation> = {}): NotificationPresentation => ({
  identifier: "foreground-chat:2:me:g1",
  threadIdentifier: "conv-g1",
  title: { key: "groupName", name: "Climbers" },
  body: { key: "senderSaid", sender: { kind: "name", text: "Alice" }, preview: { kind: "text", text: "see you at the wall" } },
  route: { accountRef: "me", groupIdHex: "g1", notificationKey: "foreground-chat:2:me:g1", messageIdHex: "m1" },
  timestamp: 1,
  isMention: false,
  accountIdHex: id(0),
  category: "message",
  senderName: { kind: "name", text: "Alice" },
  senderAccountIdHex: alice,
  senderPictureUrl: null,
  isGroupConversation: true,
  ...changes,
});

/** What the core gives the page of it when it is due: its id and its two texts. */
const due = () => {
  const { identifier, title, body } = presentation();
  return { identifier, title, body };
};

const shell = () => screen.getByTestId("shell");

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  localStorage.clear();
});

describe("a notification's words", () => {
  // The names in it are chosen by the core, the receiving account's nickname for the sender first
  // (core/crates/domain/src/notify/desktop.rs): the page words it and puts no name of its own in.
  it("are the language's, with the names the core chose", async () => {
    expect(wordNotification(presentation(), t)).toEqual({
      identifier: "foreground-chat:2:me:g1",
      title: "Climbers",
      body: "Alice: see you at the wall",
    });
    const backend = createFakeBackend();
    await backend.commands.setNickname(id(0), alice, "Rope buddy");
    await followNicknames(backend.commands);
    expect(wordNotification(presentation(), t).body).toBe("Alice: see you at the wall");
  });

  it("of a generic notification name nobody", () => {
    const generic = presentation({
      title: { key: "appName" },
      body: { key: "newEncryptedMessage" },
      senderName: null,
      senderAccountIdHex: null,
    });
    expect(wordNotification(generic, t)).toMatchObject({ title: "peoples.chat", body: t("notificationText.new-encrypted-message") });
  });
});

describe("notifications on a computer", () => {
  it("are shown in the page's words when the back end says one is due", async () => {
    const backend = open();
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("setDesktopLabels").length).toBeGreaterThan(0));
    act(() => backend.emit("desktopNotificationDue", due()));
    await waitFor(() => expect(backend.calls("showDesktopNotification")).toHaveLength(1));
    const [shown] = backend.calls("showDesktopNotification")[0] ?? [];
    expect(shown).toMatchObject({ identifier: "foreground-chat:2:me:g1", title: "Climbers" });
  });

  it("say when the system did not show one", async () => {
    const backend = open({
      showDesktopNotification: async () => ({ status: "error", error: { code: "notificationFailed" } }),
    });
    await screen.findByTestId("shell");
    act(() => backend.emit("desktopNotificationDue", due()));
    expect(await screen.findByText(t("desktop.notification-failed"))).toBeTruthy();
  });

  it("are not the page's business on a phone", async () => {
    const backend = open({}, fakePhone());
    await screen.findByTestId("shell");
    act(() => backend.emit("desktopNotificationDue", due()));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(backend.calls("showDesktopNotification")).toHaveLength(0);
    expect(backend.calls("setDesktopLabels")).toHaveLength(0);
  });

  it("are told which chat is on screen", async () => {
    const backend = open();
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("setDesktopNotificationFocus").at(-1)).toEqual([null]));
  });
});

describe("a click on a notification", () => {
  const route = (accountRef: string, groupIdHex: string): NotificationRoute => ({
    accountRef,
    groupIdHex,
    notificationKey: "key",
    messageIdHex: null,
  });

  it("opens its chat on its account, also when it came before the chats were there", async () => {
    let waiting: NotificationRoute | null = route(id(2), chatOf(id(2)));
    open({
      takeOpenedNotification: async () => {
        const taken = waiting;
        waiting = null;
        return taken;
      },
    });
    await waitFor(() => expect(localStorage.getItem("marmot.activeAccountRef")).toBe(id(2)));
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).toBeTruthy());
  });

  it("while the app runs opens the chat", async () => {
    let waiting: NotificationRoute | null = null;
    const backend = open({
      takeOpenedNotification: async () => {
        const taken = waiting;
        waiting = null;
        return taken;
      },
    });
    await screen.findByTestId("shell");
    waiting = route(id(0), chatOf(id(0)));
    act(() => backend.emit("desktopNotificationOpened", {}));
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).toBeTruthy());
  });

  it("of an account no longer here opens the chat when the active account has it", async () => {
    let waiting: NotificationRoute | null = route("gone", chatOf(id(0)));
    const backend = open({
      takeOpenedNotification: async () => {
        const taken = waiting;
        waiting = null;
        return taken;
      },
      chatLinkDestination: async () => ({ status: "ok", data: { type: "open", accountRef: id(0) } }),
    });
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).toBeTruthy());
    expect(backend.calls("chatLinkDestination")).toEqual([[chatOf(id(0)), id(0)]]);
    expect(screen.queryByText(t("desktop.notification-unavailable"))).toBeNull();
  });

  it("of an account no longer here says so", async () => {
    let waiting: NotificationRoute | null = route("gone", "abcd");
    open({
      takeOpenedNotification: async () => {
        const taken = waiting;
        waiting = null;
        return taken;
      },
    });
    expect(await screen.findByText(t("desktop.notification-unavailable"))).toBeTruthy();
  });
});

describe("the menu bar", () => {
  it("has the language's words, and offers what the screen allows", async () => {
    const backend = open();
    await screen.findByTestId("shell");
    await waitFor(() => expect(backend.calls("setDesktopLabels")[0]?.[0]).toEqual(desktopLabels(t)));
    expect(desktopLabels(t)).toMatchObject({ newChat: "New chat…", settings: "Settings…", trayUnread: "{app} · {count} unread" });
    await waitFor(() =>
      expect(backend.calls("setMenuState").at(-1)?.[0]).toEqual({ messenger: true, newChatOpen: false, chatOpen: false, infoOpen: false }),
    );
    expect(
      menuState({ section: "chats", items: { chats: "g1", calls: null, settings: null }, details: { chats: true, calls: false, settings: false } }, { signedIn: true, newChatOpen: false }),
    ).toEqual({ messenger: true, newChatOpen: false, chatOpen: true, infoOpen: true });
    expect(
      menuState({ section: "settings", items: { chats: "g1", calls: null, settings: null }, details: { chats: true, calls: false, settings: false } }, { signedIn: true, newChatOpen: false }),
    ).toMatchObject({ chatOpen: false, infoOpen: false });
  });

  it("opens Settings, New Chat, the sidebar and the chat's info", async () => {
    const backend = open();
    await screen.findByTestId("shell");
    act(() => backend.emit("menuCommandChosen", { command: "settings" }));
    await waitFor(() => expect(shell().dataset.section).toBe("settings"));

    act(() => backend.emit("menuCommandChosen", { command: "newChat" }));
    expect(await screen.findByTestId("new-chat-sheet")).toBeTruthy();
    expect(shell().dataset.section).toBe("chats");
    // As on the Mac, New Chat is off while its sheet is open.
    await waitFor(() => expect(backend.calls("setMenuState").at(-1)?.[0]).toMatchObject({ newChatOpen: true }));
    fireEvent.keyDown(screen.getByTestId("new-chat-sheet"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("new-chat-sheet")).toBeNull());
    await waitFor(() => expect(backend.calls("setMenuState").at(-1)?.[0]).toMatchObject({ newChatOpen: false }));

    // Also when the list's own button opened it.
    fireEvent.click(screen.getByTestId("new-chat"));
    expect(await screen.findByTestId("new-chat-sheet")).toBeTruthy();
    await waitFor(() => expect(backend.calls("setMenuState").at(-1)?.[0]).toMatchObject({ newChatOpen: true }));
    fireEvent.keyDown(screen.getByTestId("new-chat-sheet"), { key: "Escape" });
    await waitFor(() => expect(backend.calls("setMenuState").at(-1)?.[0]).toMatchObject({ newChatOpen: false }));

    act(() => backend.emit("menuCommandChosen", { command: "toggleSidebar" }));
    await waitFor(() => expect(screen.getByTestId("list").hidden).toBe(true));
    act(() => backend.emit("menuCommandChosen", { command: "toggleSidebar" }));
    await waitFor(() => expect(screen.getByTestId("list").hidden).toBe(false));

    // Info needs an open chat.
    act(() => backend.emit("menuCommandChosen", { command: "toggleInfo" }));
    expect(screen.queryByTestId("details")).toBeNull();
    const [row] = within(screen.getByTestId("list")).getAllByRole("button").filter((button) => button.closest(".chat-row"));
    if (row) fireEvent.click(row);
    await waitFor(() => expect(backend.calls("setMenuState").at(-1)?.[0]).toMatchObject({ chatOpen: true }));
    act(() => backend.emit("menuCommandChosen", { command: "toggleInfo" }));
    expect(await screen.findByTestId("details")).toBeTruthy();
    await waitFor(() => expect(backend.calls("setMenuState").at(-1)?.[0]).toMatchObject({ infoOpen: true }));
  });

  it("is Ctrl on Windows and Linux, and the menu's own on a Mac", async () => {
    open({ desktopSystem: async () => "linux" });
    await screen.findByTestId("shell");
    await new Promise((resolve) => setTimeout(resolve, 10));
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    await waitFor(() => expect(shell().dataset.section).toBe("settings"));
    fireEvent.keyDown(window, { key: "n", ctrlKey: true });
    expect(await screen.findByTestId("new-chat-sheet")).toBeTruthy();
    cleanup();

    open();
    await screen.findByTestId("shell");
    await new Promise((resolve) => setTimeout(resolve, 10));
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(shell().dataset.section).toBe("chats");
  });
});

describe("the Desktop settings", () => {
  async function page(overrides: Partial<Commands> = {}, phone: ReturnType<typeof fakePhone> | null = null) {
    const backend = open(overrides, phone);
    await screen.findByTestId("shell");
    act(() => backend.emit("menuCommandChosen", { command: "settings" }));
    return backend;
  }

  it("is a page of the settings on a computer only", async () => {
    await page();
    expect(await screen.findByTestId("settings-desktop")).toBeTruthy();
    cleanup();
    const phone = open({}, fakePhone());
    await screen.findByTestId("shell");
    fireEvent.click(await screen.findByTestId("rail-profile"));
    expect(await screen.findByTestId("settings-home")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByTestId("settings-desktop")).toBeNull();
    expect(phone.calls("desktopPreferences")).toHaveLength(0);
  });

  it("starts with everything off and Downloads, and keeps what is changed", async () => {
    const backend = await page();
    fireEvent.click(await screen.findByTestId("settings-desktop"));
    const settings = await screen.findByTestId("desktop-settings");
    const toggle = (testId: string) => within(settings).getByTestId<HTMLButtonElement>(testId);
    await waitFor(() => expect(toggle("close-to-tray").disabled).toBe(false));
    for (const testId of ["launch-at-login", "close-to-tray", "start-in-tray", "always-ask"]) {
      expect(toggle(testId).getAttribute("aria-checked")).toBe("false");
    }
    expect(within(settings).getByTestId("save-folder").textContent).toContain("/Users/you/Downloads");

    fireEvent.click(toggle("close-to-tray"));
    await waitFor(() => expect(toggle("close-to-tray").getAttribute("aria-checked")).toBe("true"));
    expect(backend.calls("setCloseToTray")).toEqual([[true]]);
    fireEvent.click(toggle("start-in-tray"));
    await waitFor(() => expect(toggle("start-in-tray").getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle("always-ask"));
    await waitFor(() => expect(toggle("always-ask").getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(toggle("launch-at-login"));
    await waitFor(() => expect(toggle("launch-at-login").getAttribute("aria-checked")).toBe("true"));
    expect(backend.calls("setLaunchAtLogin")).toEqual([[true]]);

    fireEvent.click(within(settings).getByTestId("save-folder"));
    await waitFor(() => expect(within(settings).getByTestId("save-folder").textContent).toContain("/Users/you/Documents/Chats"));
    expect(backend.calls("chooseSaveFolder")).toEqual([[t("desktop.save-folder-change")]]);
  });

  it("says when a choice was not kept, and shows what the system has", async () => {
    await page({
      setCloseToTray: async () => ({ status: "error", error: { code: "preferencesUnwritable" } }),
      setLaunchAtLogin: async () => ({ status: "ok", data: { enabled: false, failed: true } }),
    });
    fireEvent.click(await screen.findByTestId("settings-desktop"));
    const settings = await screen.findByTestId("desktop-settings");
    const toggle = (testId: string) => within(settings).getByTestId<HTMLButtonElement>(testId);
    await waitFor(() => expect(toggle("close-to-tray").disabled).toBe(false));
    fireEvent.click(toggle("close-to-tray"));
    expect(await screen.findByText(t("desktop.preferences-failed"))).toBeTruthy();
    expect(toggle("close-to-tray").getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(toggle("launch-at-login").disabled).toBe(false));
    fireEvent.click(toggle("launch-at-login"));
    expect(await screen.findByText(t("desktop.launch-at-login-failed"))).toBeTruthy();
    expect(toggle("launch-at-login").getAttribute("aria-checked")).toBe("false");
  });
});
