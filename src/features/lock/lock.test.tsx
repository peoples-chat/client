// SPDX-License-Identifier: AGPL-3.0-only
// The lock screen, the settings, the scanner and opened links, in the app over the fake back end. The links' cases are those
// of whitenoise-android's ui/ChatLinkRouteTest.kt.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../app/App";
import type { ChatDestination, CommandName, Commands, DesktopSystem, ScenePhase } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, fakeAccount, fakePeople, fakePhone, ok } from "../../backend/fake";
import { seedChats } from "../../backend/fake/chats";
import { toasts } from "../../ui";
import { SignUpProvider } from "../onboarding/context";
import { createFakeIdentityService } from "../onboarding/fakeService";
import { createSignUp } from "../onboarding/signUp";
import { backendAccounts } from "../settings/account/rules";

const person = fakePeople[1];
const id = (index: number) => fakePeople[index]?.accountIdHex ?? "";
const chatOf = (accountIdHex: string) => seedChats(accountIdHex)[0]?.row.groupIdHex ?? "";

/** 0.1.16 kept the lock's choices here; a launch with them there is a launch with the lock as they say. */
const enabledKey = "marmot.appLock.enabled";

function open(
  phone: ReturnType<typeof fakePhone> | null,
  overrides: Partial<Commands> = {},
  computer: DesktopSystem = "macos",
  /** Whether whoever sits at a computer confirms its prompt; a phone's owner is the phone's. */
  confirms: boolean | null = null,
) {
  const backend = createFakeBackend(overrides, { phone, computer });
  backend.owner.confirms = confirms;
  render(
    <BackendProvider backend={backend}>
      <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
        <App accounts={backendAccounts(backend)} />
      </SignUpProvider>
    </BackendProvider>,
  );
  let cover = 0;
  const scene = (phase: ScenePhase, atMs = Date.now()) =>
    act(() => backend.emit("scenePhaseChanged", { change: { phase, atMs, cover: (cover += phase === "inactive" ? 1 : 0) } }));
  return { backend, scene };
}

const shield = () => document.documentElement.dataset.shield;

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
});

afterEach(() => {
  cleanup();
  act(() => toasts.dismiss());
  localStorage.clear();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("the lock screen", () => {
  it("is there from the first moment of a launch, and goes when the owner is proven", async () => {
    localStorage.setItem(enabledKey, "true");
    const phone = fakePhone({ owner: "cancels" });
    const { backend } = open(phone);
    // Covered until the core has said how the lock is: nothing shows before.
    expect(shield()).toBe("cover");
    expect(await screen.findByTestId("lock-screen")).toBeTruthy();
    expect(shield()).toBe("locked");
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("unlock").disabled).toBe(false));
    phone.owner = "confirms";
    fireEvent.click(screen.getByTestId("unlock"));
    await waitFor(() => expect(screen.queryByTestId("lock-screen")).toBeNull());
    expect(shield()).toBeUndefined();
    expect(backend.owner.asked).toHaveLength(2);
  });

  it("stays after a cancel, and Unlock asks again", async () => {
    localStorage.setItem(enabledKey, "true");
    const phone = fakePhone({ owner: "cancels" });
    const { backend } = open(phone);
    await waitFor(() => expect(backend.owner.asked).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("unlock").disabled).toBe(false));
    expect(screen.getByText("peoples.chat is locked")).toBeTruthy();
    phone.owner = "confirms";
    fireEvent.click(screen.getByTestId("unlock"));
    await waitFor(() => expect(screen.queryByTestId("lock-screen")).toBeNull());
  });

  it("is not there without the lock, also when the app is left", async () => {
    const { scene } = open(fakePhone());
    await screen.findByTestId("shell");
    scene("inactive");
    scene("background");
    expect(shield()).toBeUndefined();
    scene("active");
    expect(shield()).toBeUndefined();
  });

  it("covers the app while it is not in use, and the system's cover goes after the page has drawn", async () => {
    localStorage.setItem(enabledKey, "true");
    localStorage.setItem("marmot.appLock.gracePeriod", "60");
    const { backend, scene } = open(fakePhone());
    await waitFor(() => expect(shield()).toBeUndefined());
    scene("inactive");
    expect(screen.getByTestId("privacy-cover")).toBeTruthy();
    expect(backend.calls("releaseCover")).toEqual([]);
    scene("active");
    expect(screen.queryByTestId("privacy-cover")).toBeNull();
    await waitFor(() => expect(backend.calls("releaseCover")).toEqual([[1]]));
  });

  it("locks on a return that was heard of late, by when things happened", async () => {
    localStorage.setItem(enabledKey, "true");
    localStorage.setItem("marmot.appLock.gracePeriod", "60");
    const phone = fakePhone();
    const { scene } = open(phone);
    await waitFor(() => expect(shield()).toBeUndefined());
    phone.owner = "cancels";
    const now = Date.now();
    scene("inactive", now - 61_000);
    scene("background", now - 61_000);
    scene("active", now);
    expect(shield()).toBe("locked");
    await waitFor(() => expect(phone.privacy).toEqual({ hideContent: true, lock: true, locked: true }));
  });

  it("keeps keys from what is behind it, and takes the focus", async () => {
    localStorage.setItem(enabledKey, "true");
    open(fakePhone({ owner: "cancels" }));
    // The cover has the focus from the first moment, and keeps it as the lock screen.
    expect(document.activeElement).toBe(screen.getByTestId("privacy-cover"));
    const lock = await screen.findByTestId("lock-screen");
    expect(document.activeElement).toBe(lock);
    const heard = vi.fn();
    document.addEventListener("keydown", heard);
    fireEvent.keyDown(lock, { key: "Escape" });
    document.removeEventListener("keydown", heard);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe("the settings", () => {
  async function openPrivacy(phone: ReturnType<typeof fakePhone>) {
    const kit = open(phone);
    fireEvent.click(await screen.findByTestId("rail-profile"));
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    await screen.findByTestId("app-lock");
    return kit;
  }
  const lockSwitch = () => screen.getByTestId<HTMLButtonElement>("app-lock");
  const isOn = (element: HTMLElement) => element.getAttribute("aria-checked") === "true";

  it("come after Blocked and Messaging on a computer too, with the message hidden instead of the screen (d-settings)", async () => {
    open(null);
    fireEvent.click(await screen.findByTestId("rail-profile"));
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    await screen.findByTestId("app-lock");
    const rows = [...screen.getByTestId("privacy").querySelectorAll<HTMLElement>("[data-testid]")]
      .map((row) => row.dataset.testid)
      .filter((testId) =>
        ["settings-blocked", "default-timer", "link-previews", "app-lock", "hide-content", "hide-message-text"].includes(
          testId ?? "",
        ),
      );
    // Link previews moved to Chats and storage (m-storage).
    expect(rows).toEqual(["settings-blocked", "default-timer", "app-lock", "hide-message-text"]);
    expect(screen.getByRole("heading", { name: "App security" })).toBeTruthy();
  });

  it("come after Blocked and Messaging on a phone, under App security (m-privacy)", async () => {
    await openPrivacy(fakePhone());
    const rows = [...screen.getByTestId("privacy").querySelectorAll<HTMLElement>("[data-testid]")]
      .map((row) => row.dataset.testid)
      .filter((testId) => ["settings-blocked", "default-timer", "app-lock", "hide-content"].includes(testId ?? ""));
    expect(rows).toEqual(["settings-blocked", "default-timer", "app-lock", "hide-content"]);
    expect(screen.getByRole("heading", { name: "Messaging" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "App security" })).toBeTruthy();
    expect(screen.queryByTestId("link-previews")).toBeNull();
  });

  // m-privacy names the row "App lock" whatever the phone has, and says under it what opening asks for.
  it.each([
    ["faceId", "Ask for Face ID or passcode to open"],
    ["touchId", "Ask for Touch ID or passcode to open"],
    ["opticId", "Ask for Optic ID or passcode to open"],
    ["none", "Ask for your passcode to open"],
  ] as const)("name the lock App lock, with what the phone has (%s)", async (biometry, line) => {
    await openPrivacy(fakePhone({ biometry }));
    expect(await screen.findByRole("switch", { name: "App lock", description: line })).toBe(lockSwitch());
    expect(screen.queryByText(/^Require /)).toBeNull();
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
  });

  it("name Android's screen lock on Android", async () => {
    await openPrivacy(fakePhone({ system: "android", biometry: "none" }));
    const lock = await screen.findByRole("switch", { name: "App lock", description: "Ask for your screen lock to open" });
    expect(lock).toBe(lockSwitch());
    const hide = screen.getByRole("switch", {
      name: "Hide screen in the app switcher",
      description: "Hides content in the app switcher and blocks screenshots and screen recording.",
    });
    expect(hide).toBe(screen.getByTestId("hide-content"));
  });

  it("ask for a passcode where there is none", async () => {
    await openPrivacy(fakePhone({ passcode: false, biometry: "none" }));
    expect(await screen.findByText("Set an iPhone passcode to lock peoples.chat.")).toBeTruthy();
    expect(lockSwitch().disabled).toBe(true);
  });

  it("turn the lock on and off, and choose when it locks", async () => {
    await openPrivacy(fakePhone());
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
    expect(screen.queryByTestId("auto-lock")).toBeNull();
    fireEvent.click(lockSwitch());
    await waitFor(() => expect(isOn(lockSwitch())).toBe(true));
    expect(screen.getByTestId("auto-lock").textContent).toContain("Immediately");
    fireEvent.click(screen.getByTestId("auto-lock"));
    const choices = await screen.findByTestId("grace-periods");
    expect([...choices.querySelectorAll("[role=radio]")].map((choice) => choice.textContent)).toEqual([
      "Immediately",
      "After 1 minute",
      "After 5 minutes",
      "After 15 minutes",
    ]);
    fireEvent.click(screen.getByRole("radio", { name: "After 5 minutes" }));
    await waitFor(() => expect(screen.getByTestId("auto-lock").textContent).toContain("After 5 minutes"));
    fireEvent.click(lockSwitch());
    await waitFor(() => expect(isOn(lockSwitch())).toBe(false));
    expect(screen.queryByTestId("auto-lock")).toBeNull();
  });

  it("leave the lock off when the owner is not proven", async () => {
    const { backend } = await openPrivacy(fakePhone({ owner: "cancels" }));
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
    fireEvent.click(lockSwitch());
    await waitFor(() => expect(backend.owner.asked).toHaveLength(1));
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
    expect(isOn(lockSwitch())).toBe(false);
  });

  it("look again at what the phone has after the user was away", async () => {
    const phone = fakePhone({ passcode: false });
    const { scene } = await openPrivacy(phone);
    await waitFor(() => expect(lockSwitch().disabled).toBe(true));
    phone.passcode = true;
    scene("active");
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
  });

  // UI 104: m-privacy draws "Hide screen in the app switcher" on; White Noise starts it off.
  it("hide the screen in the app switcher, which is on at first", async () => {
    const phone = fakePhone();
    await openPrivacy(phone);
    const hide = screen.getByRole("switch", { name: "Hide screen in the app switcher" });
    expect(hide).toBe(screen.getByTestId("hide-content"));
    expect(isOn(hide)).toBe(true);
    await waitFor(() => expect(phone.privacy).toEqual({ hideContent: true, lock: false, locked: false }));
    fireEvent.click(hide);
    await waitFor(() => expect(isOn(screen.getByTestId("hide-content"))).toBe(false));
    await waitFor(() => expect(phone.privacy).toEqual({ hideContent: false, lock: false, locked: false }));
    fireEvent.click(screen.getByTestId("hide-content"));
    await waitFor(() => expect(phone.privacy).toEqual({ hideContent: true, lock: false, locked: false }));
  });
});

// Design audit P12, d-settings (2.1.8): App security on a computer.
describe("on a computer", () => {
  async function openPrivacy(computer: DesktopSystem, overrides: Partial<Commands> = {}, confirms: boolean | null = null) {
    const kit = open(null, overrides, computer, confirms);
    fireEvent.click(await screen.findByTestId("rail-profile"));
    fireEvent.click(await screen.findByTestId("settings-privacy"));
    await screen.findByTestId("hide-message-text");
    return kit;
  }
  const lockSwitch = () => screen.getByTestId<HTMLButtonElement>("app-lock");
  const hideText = () => screen.getByTestId<HTMLButtonElement>("hide-message-text");
  const isOn = (element: HTMLElement) => element.getAttribute("aria-checked") === "true";

  it.each(["macos", "windows"] as const)(
    "%s offers the app lock, which asks for the computer password to open",
    async (computer) => {
      await openPrivacy(computer);
      const lock = await screen.findByRole("switch", {
        name: "App lock",
        description: "Ask for the computer password to open",
      });
      expect(lock).toBe(lockSwitch());
      await waitFor(() => expect(lockSwitch().disabled).toBe(false));
      // No app switcher to hide the screen from.
      expect(screen.queryByTestId("hide-content")).toBeNull();
    },
  );

  it("turns the lock on with the owner proven, without an Auto-Lock row, and locks the next launch", async () => {
    const { backend } = await openPrivacy("macos");
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
    fireEvent.click(lockSwitch());
    await waitFor(() => expect(isOn(lockSwitch())).toBe(true));
    expect(backend.owner.asked).toEqual(["Unlock peoples.chat"]);
    expect(backend.calls("setAppLockEnabled")).toEqual([[true]]);
    expect(screen.queryByTestId("auto-lock")).toBeNull();
    cleanup();

    // The core keeps the choice (core/crates/domain/src/session/lock.rs); this fake starts with what 0.1.16 kept.
    localStorage.setItem(enabledKey, "true");
    const next = open(null, {}, "macos", false);
    expect(await screen.findByTestId("lock-screen")).toBeTruthy();
    await waitFor(() => expect(next.backend.owner.asked).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("unlock").disabled).toBe(false));
    expect(shield()).toBe("locked");
  });

  it("stays off when the owner cancels the computer's prompt", async () => {
    const { backend } = await openPrivacy("windows", {}, false);
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
    fireEvent.click(lockSwitch());
    await waitFor(() => expect(backend.owner.asked).toHaveLength(1));
    await waitFor(() => expect(lockSwitch().disabled).toBe(false));
    expect(isOn(lockSwitch())).toBe(false);
  });

  it.each([
    ["windows", "Set up Windows Hello to lock peoples.chat."],
    ["macos", "Set a login password on your Mac to lock peoples.chat."],
  ] as const)("%s says what to set up when it cannot prove the owner", async (computer, line) => {
    await openPrivacy(computer, { lockCapability: async () => ({ available: false, biometry: "none" }) });
    expect(await screen.findByRole("switch", { name: "App lock", description: line })).toBe(lockSwitch());
    expect(lockSwitch().disabled).toBe(true);
  });

  it("Linux has no lock to offer, only the message text", async () => {
    await openPrivacy("linux");
    expect(screen.getByRole("heading", { name: "App security" })).toBeTruthy();
    expect(screen.queryByTestId("app-lock")).toBeNull();
    expect(hideText()).toBeTruthy();
  });

  it("locks again when the window comes back from the tray", async () => {
    localStorage.setItem(enabledKey, "true");
    const { backend, scene } = open(null);
    await waitFor(() => expect(shield()).toBeUndefined());
    // What src-tauri/src/desktop/shell.rs says when the window is closed to the tray, and shown again.
    scene("background");
    scene("active");
    expect(shield()).toBe("locked");
    await waitFor(() => expect(backend.owner.asked).toHaveLength(2));
    await waitFor(() => expect(shield()).toBeUndefined());
  });

  it("hides the message text in notifications with the preview mode", async () => {
    const { backend } = await openPrivacy("macos");
    const mode = async () => {
      const answer = await backend.commands.notificationPreferences();
      return answer.status === "ok" ? answer.data.previewMode : null;
    };
    // A device that never chose shows no text: the switch is on, as d-settings draws it.
    await waitFor(() => expect(hideText().disabled).toBe(false));
    expect(isOn(hideText())).toBe(true);
    fireEvent.click(hideText());
    await waitFor(() => expect(isOn(hideText())).toBe(false));
    expect(await mode()).toBe("senderAndMessage");
    fireEvent.click(hideText());
    await waitFor(() => expect(isOn(hideText())).toBe(true));
    expect(await mode()).toBe("senderOnly");
    expect(backend.calls("setNotificationPreviewMode")).toEqual([["senderAndMessage"], ["senderOnly"]]);
  });

  it("keeps showing what is stored when the change could not be saved, and says so", async () => {
    await openPrivacy("windows", {
      setNotificationPreviewMode: async () => ({ status: "error", error: { code: "preferencesUnwritable" } }),
    });
    await waitFor(() => expect(hideText().disabled).toBe(false));
    fireEvent.click(hideText());
    expect(await screen.findByTestId("hide-message-text-error")).toBeTruthy();
    expect(isOn(hideText())).toBe(true);
  });
});

describe("a link that opened the app", () => {
  const visit = (link: string, overrides: Partial<Commands> = {}) => open(fakePhone({ link }), overrides);
  const leads = (destination: ChatDestination): Partial<Commands> => ({ chatLinkDestination: async () => ok(destination) });

  it("to a person shows the profile", async () => {
    visit(`https://on.peoples.chat/${person?.npub}`);
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
  });

  // #460, docs/invite-links.md decision 3: Message and Add to contacts, also for somebody there is no chat with.
  describe("to a person without a chat", () => {
    const stranger = fakePeople[4];
    /** Three profiles on the device, none of them the stranger; the back end's answers to `held` wait. */
    function start(phone: ReturnType<typeof fakePhone>, held: CommandName[] = []) {
      const backend = createFakeBackend({}, { phone, computer: "macos" });
      backend.setAccounts(fakePeople.slice(0, 3).map(({ accountIdHex, npub }) => fakeAccount(accountIdHex, npub, null)));
      const gates = held.map((name) => backend.hold(name));
      render(
        <BackendProvider backend={backend}>
          <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
            <App accounts={backendAccounts(backend)} />
          </SignUpProvider>
        </BackendProvider>,
      );
      return { backend, gates };
    }
    /** The sheet, once it offers a chat and a follow. */
    async function offersAChat() {
      const sheet = await screen.findByTestId("profile-sheet");
      await waitFor(() => expect(within(sheet).getByTestId("profile-message").textContent).toBe("Message"));
      const follow = within(sheet).getByTestId<HTMLButtonElement>("follow");
      expect(follow.textContent).toContain("Add to contacts");
      await waitFor(() => expect(follow.disabled).toBe(false));
    }

    it.each([`peopleschat://${stranger?.npub}`, `https://on.peoples.chat/${stranger?.npub}`])(
      "%s from a cold start offers Message and Add to contacts",
      async (link) => {
        const { backend } = start(fakePhone({ link }));
        await offersAChat();
        // Nobody has a chat with them.
        const [scopeId = "", memberRef = ""] = backend.calls("groupsWithPerson")[0] ?? [];
        const groups = await backend.commands.groupsWithPerson(scopeId, memberRef);
        expect(groups.status === "ok" && groups.data.directChatGroupIdHex).toBeNull();
        expect(groups.status === "ok" && groups.data.shared).toEqual([]);
      },
    );

    it("while the app is still starting offers them once the account is ready", async () => {
      const link = `https://on.peoples.chat/${stranger?.npub}`;
      const { gates } = start(fakePhone({ link }), ["activateAccountScope", "getBlockedUsers", "personProfile", "isFollowing"]);
      const sheet = await screen.findByTestId("profile-sheet");
      await gates[0]?.reached;
      expect(within(sheet).queryByTestId("profile-message")).toBeNull();
      for (const gate of gates) act(() => gate.release());
      await offersAChat();
    });

    it("while the app runs offers Message and Add to contacts", async () => {
      const phone = fakePhone();
      const { backend } = start(phone);
      await screen.findByTestId("shell");
      phone.link = `peopleschat://${stranger?.npub}`;
      act(() => backend.emit("linkOpened", {}));
      await offersAChat();
    });
  });

  // docs/invite-protocol.md, section 5: an invite link starts the chat, sends its token there, and opens it.
  const token = "AbCdEfGhIjKlMnOpQrSt-_";

  it("to a person with an invite starts the chat with them, sends the token, and opens it", async () => {
    const { backend } = visit(`https://on.peoples.chat/${person?.npub}#${token}`);
    await waitFor(() => expect(backend.calls("sendInviteToken")).toHaveLength(1));
    const [[scopeId, memberRef]] = backend.calls("startDirectConversation") as [[string, string, number]];
    expect(memberRef).toBe(person?.npub);
    const started = (await backend.commands.startDirectConversation(scopeId, memberRef, 0)) as { data: string };
    expect(backend.calls("sendInviteToken")[0]).toEqual([scopeId, started.data, token]);
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).toBeTruthy());
    expect(screen.queryByTestId("profile-sheet")).toBeNull();
  });

  it("to a person with an invite shows the profile when the chat cannot be started", async () => {
    const { backend } = visit(`https://on.peoples.chat/${person?.npub}#${token}`, {
      startDirectConversation: async () => ({ status: "error", error: { code: "StorageBusy" } }) as never,
    });
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(toasts.active()?.style).toBe("error");
    expect(backend.calls("sendInviteToken")).toEqual([]);
  });

  it("to the own invite shows the own profile, and starts nothing", async () => {
    const { backend } = visit(`https://on.peoples.chat/${fakePeople[0]?.npub}#${token}`);
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(backend.calls("startDirectConversation")).toEqual([]);
  });

  it("is heard of while the app runs", async () => {
    const phone = fakePhone();
    const { backend } = open(phone);
    await screen.findByTestId("shell");
    phone.link = `nostr:${person?.npub}`;
    act(() => backend.emit("linkOpened", {}));
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(phone.link).toBeNull();
  });

  it("to a chat opens it in the active account", async () => {
    visit(`marmot://chat/${chatOf(id(0))}`);
    await screen.findByTestId("shell");
    await waitFor(() => expect(document.querySelector('[aria-current="true"]')).toBeTruthy());
    expect(screen.queryByTestId("link-accounts")).toBeNull();
  });

  it("to a chat of another account moves there", async () => {
    visit(`marmot://chat/${chatOf(id(2))}`, leads({ type: "open", accountRef: id(2) }));
    await waitFor(() => expect(localStorage.getItem("marmot.activeAccountRef")).toBe(id(2)));
    expect(screen.queryByTestId("link-accounts")).toBeNull();
  });

  it("to a chat of several others asks in which", async () => {
    visit(`marmot://chat/${chatOf(id(2))}`, leads({ type: "choose", accountRefs: [id(1), id(2)] }));
    fireEvent.click(await screen.findByTestId(`link-account-${id(2)}`));
    await waitFor(() => expect(localStorage.getItem("marmot.activeAccountRef")).toBe(id(2)));
    expect(screen.queryByTestId("link-accounts")).toBeNull();
  });

  it.each([
    [`marmot://chat/${"ab".repeat(16)}`, "You’re not in this chat on this device."],
    ["marmot://chat/nothing", "This chat link isn’t valid."],
    ["peopleschat://settings", "This link isn’t supported."],
  ])("%s says what is wrong", async (link, text) => {
    visit(link);
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it("says when it could not be looked up, instead of that the chat is not there", async () => {
    visit(`marmot://chat/${chatOf(id(0))}`, {
      chatLinkDestination: async () => ({ status: "error", error: { code: "StorageBusy", details: "secret" } }),
    });
    await waitFor(() => expect(toasts.active()).not.toBeNull());
    expect(toasts.active()?.title).not.toContain("You’re not in this chat");
    expect(toasts.active()?.title).not.toContain("secret");
  });

  it("waits while the app is locked", async () => {
    localStorage.setItem(enabledKey, "true");
    const phone = fakePhone({ owner: "cancels", link: `marmot://chat/${chatOf(id(0))}` });
    const { backend } = open(phone);
    await waitFor(() => expect(backend.calls("takeOpenedLink").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("unlock").disabled).toBe(false));
    expect(backend.calls("chatLinkDestination")).toEqual([]);
    phone.owner = "confirms";
    fireEvent.click(screen.getByTestId("unlock"));
    await waitFor(() => expect(backend.calls("chatLinkDestination")).toHaveLength(1));
  });
});

// UI spec P0, card 9 (docs/invite-protocol.md, section 5): a one-time invite link opens the chat with the inviter.
describe("an invite link that opened the app", () => {
  const token = "Ab-_0123456789abcdefgh";
  const dani = fakePeople[3];
  const inviteLink = `https://on.peoples.chat/${dani?.npub}#${token}`;

  /** The app with the first `count` of the fake's people as its profiles, so that Dani is somebody else. */
  function visit(
    link: string,
    {
      count = 3,
      overrides = {},
      owner = "confirms",
    }: { count?: number; overrides?: Partial<Commands>; owner?: "confirms" | "cancels" } = {},
  ) {
    const phone = fakePhone({ link, owner });
    const backend = createFakeBackend(overrides, { phone });
    backend.setAccounts(
      fakePeople.slice(0, count).map(({ accountIdHex, npub }) => fakeAccount(accountIdHex, npub, `Profile ${accountIdHex.slice(0, 4)}`)),
    );
    render(
      <BackendProvider backend={backend}>
        <SignUpProvider signUp={createSignUp({ service: createFakeIdentityService() })}>
          <App accounts={backendAccounts(backend)} />
        </SignUpProvider>
      </BackendProvider>,
    );
    return { backend, phone };
  }
  const sentTokens = (backend: ReturnType<typeof createFakeBackend>) =>
    backend.calls("sendInviteToken").map(([, , sent]) => sent);
  /** The chat the token was sent in. */
  const tokenChat = (backend: ReturnType<typeof createFakeBackend>) => backend.calls("sendInviteToken")[0]?.[1] ?? "";

  it("with a profile, starts the chat with the inviter, sends the token in it, and opens it", async () => {
    const { backend } = visit(inviteLink);
    await waitFor(() => expect(sentTokens(backend)).toEqual([token]));
    const [[, member]] = backend.calls("startDirectConversation") as [[string, string, number]];
    expect(member).toBe(dani?.npub);
    const groupIdHex = tokenChat(backend);
    await waitFor(() => expect(document.querySelector(`[data-testid="chat-${groupIdHex}"][aria-current="true"]`)).toBeTruthy());
    expect(screen.queryByTestId("profile-sheet")).toBeNull();
    // Its chat has the joiner's line.
    expect(await screen.findByTestId("invited-line")).toBeTruthy();
  });

  it("opens the chat though the token could not be sent: the inviter gets a request", async () => {
    const { backend } = visit(inviteLink, {
      overrides: { sendInviteToken: async () => ({ status: "error", error: { code: "runtimeUnavailable" } }) },
    });
    await waitFor(() => expect(backend.calls("sendInviteToken")).toHaveLength(1));
    const groupIdHex = tokenChat(backend);
    await waitFor(() => expect(document.querySelector(`[data-testid="chat-${groupIdHex}"][aria-current="true"]`)).toBeTruthy());
    expect(toasts.active()).toBeNull();
  });

  it("shows the inviter's profile, and says why, when the chat could not be started", async () => {
    const { backend } = visit(inviteLink, {
      overrides: { startDirectConversation: async () => ({ status: "error", error: { code: "StorageBusy", details: "x" } }) },
    });
    expect(await screen.findByTestId("profile-sheet")).toBeTruthy();
    expect(toasts.active()).not.toBeNull();
    expect(backend.calls("sendInviteToken")).toEqual([]);
  });

  it("waits while the app is locked", async () => {
    localStorage.setItem(enabledKey, "true");
    const { backend, phone } = visit(inviteLink, { owner: "cancels" });
    await waitFor(() => expect(backend.calls("takeOpenedLink").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getByTestId<HTMLButtonElement>("unlock").disabled).toBe(false));
    expect(backend.calls("startDirectConversation")).toEqual([]);
    phone.owner = "confirms";
    fireEvent.click(screen.getByTestId("unlock"));
    await waitFor(() => expect(sentTokens(backend)).toEqual([token]));
  });

  it("before there is a profile, goes into the sign-up: the inviter's welcome, and nothing sent", async () => {
    const { backend } = visit(inviteLink, { count: 0 });
    expect(await screen.findByTestId("invited-welcome")).toBeTruthy();
    expect(screen.queryByTestId("welcome")).toBeNull();
    expect(JSON.parse(localStorage.getItem("onboarding.signUpDraft") ?? "{}").invite).toEqual({ npub: dani?.npub, token });
    expect(backend.calls("startDirectConversation")).toEqual([]);
  });

  it("without a token, before there is a profile, leaves the ordinary Welcome", async () => {
    visit(`https://on.peoples.chat/${dani?.npub}`, { count: 0 });
    expect(await screen.findByTestId("welcome")).toBeTruthy();
    expect(screen.queryByTestId("invited-welcome")).toBeNull();
    expect(localStorage.getItem("onboarding.signUpDraft")).toBeNull();
  });
});

describe("the scanner", () => {
  const camera = (getUserMedia: () => Promise<MediaStream>) =>
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  const refuses = (name: string) => () => Promise.reject(new DOMException("", name));

  async function openScanner(phone: ReturnType<typeof fakePhone>) {
    window.innerWidth = 390;
    const kit = open(phone);
    fireEvent.click(await screen.findByTestId("new-chat"));
    fireEvent.click(await screen.findByTestId("new-chat-add-here"));
    fireEvent.click(await screen.findByTestId("add-here-scan"));
    await screen.findByTestId("add-here-scanner");
    return kit;
  }

  it("is not offered on a computer, however narrow its window is", async () => {
    window.innerWidth = 390;
    open(null);
    fireEvent.click(await screen.findByTestId("new-chat"));
    fireEvent.click(await screen.findByTestId("new-chat-add-here"));
    await screen.findByTestId("invite-code");
    expect(screen.queryByTestId("add-here-scan")).toBeNull();
  });

  it("says that the camera is being prepared", async () => {
    camera(() => new Promise(() => {}));
    await openScanner(fakePhone());
    expect(screen.getByText("Preparing camera")).toBeTruthy();
  });

  it.each([
    ["NotAllowedError", "denied", "denied", "Camera access denied. Enable it in Settings to scan QR codes."],
    [
      "NotAllowedError",
      "restricted",
      "restricted",
      "Camera access is restricted by device controls. It can’t be enabled from this app.",
    ],
    ["NotFoundError", "granted", "noCamera", "No camera available on this device."],
    ["NotReadableError", "granted", "cameraInUse", "Another app is using the camera. Close it, then try again."],
    ["TypeError", "granted", "configurationFailed", "Couldn't start the camera."],
  ] as const)("says why there is no camera (%s, %s)", async (name, access, failure, text) => {
    camera(refuses(name));
    await openScanner(fakePhone({ camera: access }));
    expect(await screen.findByTestId(`scanner-${failure}`)).toBeTruthy();
    expect(screen.getByText(text)).toBeTruthy();
    const recovers = failure !== "restricted" && failure !== "noCamera";
    expect(screen.queryByTestId("scanner-recover") !== null).toBe(recovers);
  });

  it("leads to the system's settings, and says when they do not open", async () => {
    camera(refuses("NotAllowedError"));
    const { backend } = await openScanner(fakePhone({ camera: "denied", settings: false }));
    fireEvent.click(await screen.findByTestId("scanner-recover"));
    expect(
      await screen.findByText("Couldn’t open Settings. Open the Settings app and allow camera access for peoples.chat."),
    ).toBeTruthy();
    expect(backend.calls("openAppSettings")).toHaveLength(1);
  });

  it("tries again when asked, and by itself when the user comes back", async () => {
    const getUserMedia = vi.fn(refuses("NotReadableError"));
    camera(getUserMedia);
    const { scene } = await openScanner(fakePhone({ camera: "granted" }));
    fireEvent.click(await screen.findByTestId("scanner-recover"));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    await screen.findByTestId("scanner-cameraInUse");
    scene("inactive");
    scene("active");
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(3));
  });

  it("gives the camera back when it is closed before the camera came", async () => {
    let answer: (stream: MediaStream) => void = () => {};
    camera(() => new Promise((resolve) => (answer = resolve)));
    await openScanner(fakePhone({ camera: "granted" }));
    await act(async () => {});
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("add-here-scanner")).toBeNull());
    const stop = vi.fn();
    answer({ getTracks: () => [{ stop }] } as unknown as MediaStream);
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  });

  it("is beside the own code too", async () => {
    camera(() => new Promise(() => {}));
    open(fakePhone());
    fireEvent.click(await screen.findByTestId("rail-profile"));
    fireEvent.click(await screen.findByTestId("open-share"));
    fireEvent.click(await screen.findByTestId("add-here-scan"));
    expect(await screen.findByTestId("add-here-scanner")).toBeTruthy();
  });
});
