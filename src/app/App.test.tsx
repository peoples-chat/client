// SPDX-License-Identifier: AGPL-3.0-only
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unwrap } from "../backend/call";
import { BackendProvider } from "../backend/context";
import { createFakeBackend, type FakeBackend, fakeAccount, fakePeople } from "../backend/fake";
import { DevicesOverlay } from "../features/devices/DevicesOverlay";
import { DetailsHeader, PaneHeader } from "../shell/headers";
import { toasts } from "../ui";
import { App } from "./App";
import { type AppContextValue, useApp } from "./context";
import { appScreens, ChatsEmptyPane, type Screens } from "./screens";
import type { Account } from "./session";

let app: AppContextValue;

const screens: Screens = {
  Onboarding: () => <p>Welcome</p>,
  ProfileSelection: () => <p>Choose a profile</p>,
  Profile: ({ npub, onClose }) => (
    <button type="button" onClick={onClose}>
      {npub}
    </button>
  ),
  sections: {
    ...appScreens.sections,
    chats: {
      List: function List({ collapsed }) {
        app = useApp();
        return (
          <button type="button" onClick={() => app.navigation.select("Astrid")}>
            {collapsed ? "A" : "Astrid"}
          </button>
        );
      },
      ListActions: () => <button type="button">New chat</button>,
      Pane: ({ id }) => (
        <PaneHeader actions={<button type="button" onClick={() => app.navigation.setDetails(true)}>Info</button>}>
          <h2>{id}</h2>
        </PaneHeader>
      ),
      Details: () => <DetailsHeader title="Chat details" />,
      EmptyPane: () => <ChatsEmptyPane hasChats />,
      collapsible: true,
    },
  },
};

const emil: Account = { accountRef: "emil", accountIdHex: "aa", displayName: "Emil Dahl", signedOut: false };
const mor: Account = { accountRef: "mor", accountIdHex: "bb", displayName: "Mor", signedOut: false };
/** One the fake back end knows. */
const avaId = fakePeople[0]?.accountIdHex ?? "";
const ava: Account = { accountRef: avaId, accountIdHex: avaId, displayName: "Ava Lind", signedOut: false };

function resize(width: number) {
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
}

/** The fake's accounts are these. */
function show(options: { backend?: FakeBackend; accounts?: Account[]; screens?: Screens } = {}) {
  const backend = options.backend ?? createFakeBackend();
  const accounts = options.accounts ?? (options.backend ? null : [ava]);
  if (accounts) {
    backend.setAccounts(
      accounts.map(({ accountRef, accountIdHex, displayName, signedOut }) => ({
        ...fakeAccount(accountIdHex, "", displayName),
        label: accountRef,
        signedOut,
      })),
    );
  }
  render(
    <StrictMode>
      <BackendProvider backend={backend}>
        <App screens={options.screens ?? screens} />
      </BackendProvider>
    </StrictMode>,
  );
}

/** The app with no screens but its own. */
const showOwn = (backend?: FakeBackend) => show({ backend, screens: appScreens });

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the root", () => {
  it("says that it starts, then shows the chats", async () => {
    const backend = createFakeBackend();
    const gate = backend.hold("openRoot");
    showOwn(backend);
    expect(screen.getByRole("status").textContent).toBe("Starting peoples.chat");
    gate.release();
    expect(await screen.findByRole("heading", { name: "Chats" })).toBeTruthy();
    expect(await screen.findByText("Weekend trip")).toBeTruthy();
  });

  it.each([
    ["runtimeOwnershipContention", "peoples.chat is still finishing another secure background operation. Please try again."],
    ["storageFull", "This device is out of storage. Free up some space and try again."],
    ["secretNotFound", "The profile key isn’t stored on this device."],
    ["keystoreUnavailable", "The profile key store is unavailable right now."],
    ["io", "Please try again."],
  ] as const)("says why it failed (%s), and tries again", async (code, message) => {
    const backend = createFakeBackend();
    backend.setRuntimePhase("failed", { code });
    showOwn(backend);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Startup failed");
    expect(alert.textContent).toContain(message);
    const gate = backend.hold("startRuntime");
    press("Retry");
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" }).getAttribute("aria-busy")).toBe("true"));
    gate.release();
    expect(await screen.findByTestId("shell")).toBeTruthy();
  });

  it("explains a command's error, never its details", async () => {
    const backend = createFakeBackend();
    backend.fail("listAccounts", { code: "StorageFull", details: "/Users/secret" });
    show({ backend });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("out of storage");
    expect(alert.textContent).not.toContain("secret");
  });

  it("is the welcome when nobody is signed in", async () => {
    show({ accounts: [] });
    expect(await screen.findByText("Welcome")).toBeTruthy();
    expect(screen.queryByTestId("shell")).toBeNull();
  });

  it("is the choice of a profile after signing out, and then the chats afresh", async () => {
    show({ accounts: [emil, mor] });
    await screen.findByTestId("shell");
    press("Astrid");
    await act(() => app.session.requestProfileSelection());
    expect(screen.getByText("Choose a profile")).toBeTruthy();
    await act(() => app.session.setActiveAccount("mor"));
    expect(screen.getByText("Select a chat")).toBeTruthy();
  });

  // whitenoise-mac/whitenoise-mac/Core/AccountExit.swift (leaveSignedOutAccount)
  describe("when another device unlinks the active account", () => {
    async function unlinkWith(...people: typeof fakePeople) {
      const backend = createFakeBackend();
      backend.setAccounts(people.map((person) => fakeAccount(person.accountIdHex, person.npub, null)));
      show({ backend, screens: { ...screens, Overlay: DevicesOverlay } });
      await screen.findByTestId("shell");
      await unwrap(backend.commands.activateAccountScope(app.session.state().activeAccountRef ?? ""));
      act(() => backend.hearUnlink(people[0]?.accountIdHex ?? ""));
      return backend;
    }

    it("leaves the chats for the choice of a profile, under the notice", async () => {
      await unlinkWith(...fakePeople.slice(0, 3));
      expect(await screen.findByText("Choose a profile")).toBeTruthy();
      expect(screen.queryByTestId("shell")).toBeNull();
      expect(screen.getByTestId("unlinked-notice")).toBeTruthy();
    });

    it("asks also when one profile is left", async () => {
      await unlinkWith(...fakePeople.slice(0, 2));
      expect(await screen.findByText("Choose a profile")).toBeTruthy();
      expect(screen.queryByTestId("shell")).toBeNull();
    });

    it("leads to the welcome when it was the only one, under the notice", async () => {
      await unlinkWith(...fakePeople.slice(0, 1));
      expect(await screen.findByText("Welcome")).toBeTruthy();
      expect(screen.queryByTestId("shell")).toBeNull();
      expect(screen.getByTestId("unlinked-notice")).toBeTruthy();
    });
  });

  it("starts the chats afresh after a failure", async () => {
    const backend = createFakeBackend();
    show({ backend, accounts: [emil] });
    await screen.findByTestId("shell");
    press("Astrid");
    act(() => backend.setRuntimePhase("failed", { code: "io" }));
    press("Retry");
    expect(await screen.findByText("Select a chat")).toBeTruthy();
  });

  it("shows toasts, also over a failure", async () => {
    const backend = createFakeBackend();
    backend.setRuntimePhase("failed", { code: "io" });
    showOwn(backend);
    await screen.findByRole("alert");
    act(() => toasts.success({ title: "Copied" }));
    expect(screen.getByTestId("toast").textContent).toBe("Copied");
  });

  it("says that it is offline when the core says so, and that it is not", async () => {
    vi.useFakeTimers();
    const backend = createFakeBackend();
    showOwn(backend);
    const after = (online: boolean, time: number) =>
      act(async () => {
        await backend.commands.networkChanged(online);
        vi.advanceTimersByTime(time);
      });
    await after(false, 2999);
    await after(true, 5000);
    expect(screen.queryByTestId("offline-band")).toBeNull();
    await after(false, 2999);
    expect(screen.queryByTestId("offline-band")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("Waiting for internet connection")).toBeTruthy();
    await after(true, 0);
    expect(screen.queryByTestId("offline-band")).toBeNull();
  });

  it("is offline from the start when the core is", async () => {
    vi.useFakeTimers();
    const backend = createFakeBackend();
    await backend.commands.networkChanged(false);
    vi.advanceTimersByTime(3000);
    showOwn(backend);
    await act(async () => {});
    expect(screen.getByTestId("offline-band")).toBeTruthy();
  });
});

describe("the shell on a desktop", () => {
  beforeEach(async () => {
    show({ accounts: [emil, mor] });
    await screen.findByTestId("shell");
  });

  it("has the rail, the list and the pane, and says once that nothing is chosen", () => {
    for (const name of ["rail", "list", "main", "list-resizer"]) expect(screen.getByTestId(name)).toBeTruthy();
    expect(screen.queryByTestId("tabs")).toBeNull();
    expect(screen.getByText("Select a chat")).toBeTruthy();
    expect(screen.getByTestId("rail-profile").querySelector(".ui-avatar")).not.toBeNull();
  });

  it("moves between the sections and marks the current one", async () => {
    fireEvent.click(screen.getByTestId("rail-calls"));
    expect(screen.getByRole("heading", { name: "Calls" })).toBeTruthy();
    // Calls are off on a device until turned on (#508): the list says so, once, and the pane is empty (CallLog.test.tsx
    // has the log, and the section with calls on).
    expect(await screen.findAllByText("Calls are off for now")).toHaveLength(1);
    expect(screen.getByTestId("rail-calls").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("rail-chats").getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByTestId("rail-profile"));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
  });

  it("opens a chat beside the list, and its details beside the chat", () => {
    screen.getByRole("button", { name: "Astrid" }).focus();
    press("Astrid");
    // The focus stays in the list, for the arrow keys.
    expect(document.activeElement?.textContent).toBe("Astrid");
    expect(screen.queryByTestId("back")).toBeNull();
    press("Info");
    expect(screen.getByRole("complementary", { name: "Details" })).toBe(document.activeElement);
    expect(screen.getByRole("heading", { name: "Astrid" })).toBeTruthy();
    press("Close");
    expect(screen.queryByTestId("details")).toBeNull();
  });

  it("puts the details in the pane's place where there is no room", () => {
    resize(1000);
    press("Astrid");
    press("Info");
    expect(screen.getByTestId("main").hidden).toBe(true);
    expect(screen.getByTestId("list").hidden).toBe(false);
    press("Back");
    expect(screen.getByTestId("main").hidden).toBe(false);
  });

  it("makes the list narrower with the keyboard and by dragging", () => {
    const handle = screen.getByRole("separator", { name: "Resize the list" });
    const list = screen.getByTestId("list");
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(list.style.flexBasis).toBe("280px");
    fireEvent.keyDown(handle, { key: "a" });
    expect(handle.getAttribute("aria-valuenow")).toBe("280");

    fireEvent.pointerDown(handle, { clientX: 348, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 150 });
    fireEvent.pointerUp(handle);
    fireEvent.pointerMove(handle, { clientX: 400 });
    expect(list.style.flexBasis).toBe("84px");
    expect(screen.getByRole("button", { name: "A" })).toBeTruthy();
    expect(screen.queryByText("New chat")).toBeNull();
    expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy();

    fireEvent.click(screen.getByTestId("rail-profile"));
    expect(list.style.flexBasis).toBe("250px");
    expect(handle.getAttribute("aria-valuemin")).toBe("250");
    expect(localStorage.getItem("layout.chatListWidth")).toBe("84");
  });

  it("hides the list, and shows it for the settings", () => {
    act(() => app.navigation.toggleList());
    expect(screen.getByTestId("list").hidden).toBe(true);
    expect(screen.queryByTestId("list-resizer")).toBeNull();
    fireEvent.click(screen.getByTestId("rail-profile"));
    expect(screen.getByTestId("list").hidden).toBe(false);
  });

  it("keeps what is open when the window becomes a phone's", () => {
    press("Astrid");
    resize(390);
    expect(screen.getByRole("heading", { name: "Astrid" })).toBeTruthy();
    expect(screen.getByTestId("list").hidden).toBe(true);
    press("Back");
    expect(screen.getByTestId("list").hidden).toBe(false);
  });
});

describe("the shell on a phone", () => {
  beforeEach(async () => {
    window.innerWidth = 390;
    show({ accounts: [emil] });
    await screen.findByTestId("shell");
  });

  it("has one column and the tab bar", async () => {
    expect(screen.queryByTestId("rail")).toBeNull();
    expect(screen.queryByTestId("main")).toBeNull();
    fireEvent.click(screen.getByTestId("tab-calls"));
    expect(screen.getByTestId("tab-calls").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("heading", { name: "Calls" })).toBeTruthy();
  });

  it("goes into a chat and its details and back, and the focus goes along", () => {
    const row = screen.getByRole("button", { name: "Astrid" });
    row.focus();
    press("Astrid");
    expect(document.activeElement).toBe(screen.getByTestId("main"));
    expect(screen.getByTestId("list").hidden).toBe(true);
    expect(screen.queryByTestId("tabs")).toBeNull();
    const info = screen.getByRole("button", { name: "Info" });
    info.focus();
    press("Info");
    expect(document.activeElement).toBe(screen.getByRole("main", { name: "Details" }));
    press("Back");
    expect(document.activeElement).toBe(info);
    press("Back");
    expect(document.activeElement).toBe(row);
    expect(screen.getByTestId("tabs")).toBeTruthy();
  });

  it("opens the settings from the avatar, under the profiles, and goes back", async () => {
    // The picture opens the profiles, and the settings are under them (#529).
    press("Emil Dahl: profiles and settings");
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    expect(await screen.findByTestId("version")).toBeTruthy();
    expect(screen.queryByTestId("tabs")).toBeNull();
    press("Back");
    expect(screen.getByRole("heading", { name: "Chats" })).toBeTruthy();
  });
});

describe("what is asked for", () => {
  it("opens in its account", async () => {
    show({ accounts: [emil, mor] });
    await screen.findByTestId("shell");
    act(() => app.presentChat({ groupIdHex: "Familien", accountRef: " mor ", messageIdHex: "m1" }));
    await waitFor(() => expect(app.session.state().activeAccountRef).toBe("mor"));
    expect(screen.getByRole("heading", { name: "Familien" })).toBeTruthy();
    expect(app.navigation.state().messageTarget).toEqual({ groupIdHex: "Familien", messageIdHex: "m1" });
  });

  it("is ignored for an account that is gone or signed out", async () => {
    show({ accounts: [emil, { ...mor, signedOut: true }] });
    await screen.findByTestId("shell");
    for (const accountRef of ["mor", "removed"]) act(() => app.presentChat({ groupIdHex: "Familien", accountRef }));
    expect(app.session.state().activeAccountRef).toBe("emil");
    expect(app.navigation.state().pendingChat).toBeNull();
  });

  it("shows a profile over the chats until it is closed", async () => {
    show({ accounts: [emil] });
    await screen.findByTestId("shell");
    act(() => app.navigation.presentProfile("npub1example"));
    press("npub1example");
    expect(screen.queryByText("npub1example")).toBeNull();
  });

  it("knows whether the window is in front", async () => {
    const backend = createFakeBackend();
    show({ backend, accounts: [emil] });
    await screen.findByTestId("shell");
    act(() => backend.emit("appFocusChanged", { focused: false }));
    expect(app.navigation.state().appActive).toBe(false);
  });
});

describe("the version in the settings", () => {
  it("is what the back end reports", async () => {
    showOwn(createFakeBackend({ appInfo: async () => ({ version: "1.2.3", mdkVersion: "4.5.6", mdkCommit: "abc" }) }));
    fireEvent.click(await screen.findByTestId("rail-profile"));
    expect((await screen.findByTestId("version")).textContent).toBe("Version 1.2.3");
  });

  it("says when it is loading or failed, and tries again", async () => {
    const backend = createFakeBackend();
    const gate = backend.hold("appInfo");
    backend.refuse("appInfo", 2);
    showOwn(backend);
    fireEvent.click(await screen.findByTestId("rail-profile"));
    expect(screen.getByTestId("version-loading").textContent).toBe("Loading…");
    gate.release();
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong. Please try again.");
    press("Retry");
    expect((await screen.findByTestId("version")).textContent).toBe("Version 0.1.0");
  });
});
