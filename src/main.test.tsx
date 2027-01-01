// SPDX-License-Identifier: AGPL-3.0-only
// The app as main.tsx starts it, over a back end that records every command. A screen that has lost its source, or has
// one of its own, shows here: it is not there, or its commands are missing.
import { readdirSync, readFileSync } from "node:fs";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandName, Commands } from "./backend/backend";
import { createFakeBackend, fakeAccount, type FakeBackend, fakePeople } from "./backend/fake";
import { exampleNsec } from "./features/onboarding/setup/fakeSource";

// jsdom loads no pictures, so no stamp can be drawn; who signs up goes on without one. The browser tests draw them.
vi.mock("./features/onboarding/stampPhoto", () => ({
  suggestedStamp: () => ({ pattern: "weave", ink: "leaf" }),
  stampPhoto: vi.fn(async () => Promise.reject(new Error("no pictures here"))),
}));

let backend: FakeBackend;
let stop: (() => void) | undefined;

vi.mock("./backend/create", () => ({ createBackend: () => backend }));

/** A start of the app: every module is new, and what the device and the back end keep is there. */
async function start() {
  end();
  const element = document.createElement("div");
  element.id = "root";
  document.body.append(element);
  vi.resetModules();
  const { root } = await act(() => import("./main"));
  stop = () => {
    act(() => root.unmount());
    element.remove();
  };
}

function end() {
  stop?.();
  stop = undefined;
}

const press = async (id: string) => fireEvent.click(await screen.findByTestId(id));
const type = async (id: string, value: string) => fireEvent.change(await screen.findByTestId(id), { target: { value } });
const called = (name: CommandName) => backend.calls(name).length > 0;
const shown = (id: string) => screen.findByTestId(id);
const absent = (id: string) => expect(screen.queryByTestId(id)).toBeNull();

async function createProfile(name: string) {
  await press("create-account");
  expect((await screen.findByTestId<HTMLInputElement>("name")).value).toBe("");
  expect(called("randomProfilePseudonym")).toBe(false);
  await type("name", name);
  await press("continue");
}

async function signOut() {
  await press("rail-profile");
  await press("sign-out");
  await press("leave-confirm");
}

beforeEach(() => {
  localStorage.clear();
  window.innerWidth = 1280;
  backend = createFakeBackend();
  backend.setAccounts([]);
});

afterEach(() => {
  end();
  vi.restoreAllMocks();
});

describe("the app as it starts", () => {
  it("shows the welcome first, with both ways in", async () => {
    await start();
    await shown("welcome");
    await shown("create-account");
    await shown("sign-in");
    absent("shell");
    for (const name of ["runtimeState", "listAccounts", "listOnboarding"] as const) expect([name, called(name)]).toEqual([name, true]);
    expect(called("activateAccountScope")).toBe(false);
  });

  it("goes to the chats with a new profile, straight there after a restart, and back to the welcome after signing out", async () => {
    await start();
    await createProfile("Nora Vind");
    await shown("chats");
    const [profile] = backend.calls("createIdentity")[0] ?? [];
    expect(profile).toMatchObject({ name: "Nora Vind", displayName: "Nora Vind", picture: null });
    expect(called("accountSetupReadiness")).toBe(true);
    const label = localStorage.getItem("marmot.activeAccountRef");
    expect(backend.calls("activateAccountScope").at(-1)).toEqual([label]);
    expect(called("openChatListWindow")).toBe(true);

    await start();
    await shown("chats");
    absent("welcome");
    expect(backend.calls("createIdentity")).toHaveLength(1);

    await signOut();
    await shown("welcome");
    absent("shell");
    expect(backend.calls("signOut")).toEqual([[label]]);

    await start();
    await shown("welcome");
    absent("shell");

    // Whoever signed out can come back in with another profile.
    await createProfile("Nora Again");
    await shown("chats");
  });

  it("imports a key through the setup check to the chats, also over a restart", async () => {
    // The setup waits on MDK until the app starts again.
    const advancing = backend.hold("advanceOnboarding");
    await start();
    // On a computer the way back in opens the code to link it, and "Use my profile key" there the key form (#413).
    await press("sign-in");
    await shown("link-welcome");
    await press("sign-in");
    await type("key", exampleNsec);
    await press("submit-key");
    await shown("account-setup");
    expect(backend.calls("beginOnboarding")).toEqual([[exampleNsec]]);
    await act(() => advancing.reached);
    absent("shell");

    // It is not opened half made.
    await start();
    await shown("account-setup");
    absent("shell");
    await waitFor(() => expect(called("openAccountSetup")).toBe(true));
    act(() => advancing.release());
    // Devices can be linked afterwards: the notice about this device is acknowledged without a screen (#945).
    absent("check-singleDevice");
    // Nothing needs the person, so the chats open without a press (#433).
    await shown("chats");
    expect(backend.calls("advanceOnboarding").some(([, acknowledges]) => acknowledges === true)).toBe(true);
    expect(backend.calls("activateAccountScope").at(-1)).toEqual([localStorage.getItem("marmot.activeAccountRef")]);
  });

  it("has the profiles that cannot be opened behind the sign-in", async () => {
    const [ava] = fakePeople;
    if (!ava) throw new Error("The fake has no people");
    backend.setAccounts([fakeAccount(ava.accountIdHex, ava.npub, null)]);
    backend.setOnboarding(ava.accountIdHex, "recoveryRequired");
    await start();
    await press("sign-in");
    await shown("link-welcome");
    await press("sign-in");
    await shown("sign-in-other");
    expect(called("listOnboarding")).toBe(true);
  });

  it("shows the back end's accounts, unread counts and version in the settings", async () => {
    backend = createFakeBackend({
      appInfo: async () => ({ version: "1.2.3", mdkVersion: "4.5.6", mdkCommit: "abc" }),
    });
    await start();
    await press("rail-profile");
    expect((await shown("version")).textContent).toContain("1.2.3");
    expect(within(await shown("settings-home")).getByText("Ava Lind")).toBeTruthy();
    // Other profiles are on Advanced, the home's last row (#530).
    await press("settings-advanced");
    await press("other-profiles");
    expect(within(await shown("switcher")).getByText("Bo Marsh")).toBeTruthy();
    expect(called("openAccountAttention")).toBe(true);
  });

  it("adds a profile beside the one there is, and opens its chats", async () => {
    backend.setAccounts([fakeAccount(fakePeople[0]?.accountIdHex ?? "", fakePeople[0]?.npub ?? "", "Ava Lind")]);
    await start();
    await press("rail-profile");
    await press("settings-advanced");
    await press("other-profiles");
    await shown("add-profile-sheet");
    await shown("sign-in");
    await createProfile("Second");
    await waitFor(() => absent("add-profile-sheet"));
    await press("rail-chats");
    await shown("chats");
    const label = localStorage.getItem("marmot.activeAccountRef");
    expect(label).not.toBe(fakePeople[0]?.accountIdHex);
    expect(backend.calls("activateAccountScope").at(-1)).toEqual([label]);
  });

  it("activates an account once for the list and the pane: Rust answers an earlier call with scopeClosed", async () => {
    let latest = 0;
    const real = createFakeBackend();
    const activateAccountScope: Commands["activateAccountScope"] = async (accountRef) => {
      latest += 1;
      const own = latest;
      const answer = await real.commands.activateAccountScope(accountRef);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return own === latest ? answer : { status: "error", error: { code: "scopeClosed" } };
    };
    backend = { ...real, commands: { ...real.commands, activateAccountScope } };
    await start();
    expect(within(await shown("list")).queryByRole("alert")).toBeNull();
    await shown("chats");
    expect(await screen.findByText("Select a chat")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(latest).toBe(1);
  });

  it.each([
    ["dismissed", false],
    ["cancelled, then dismissed", true],
  ])("keeps the shown account's chats live after an Add Profile %s half way (#949)", async (_, cancelsSetup) => {
    const [ava] = fakePeople;
    if (!ava) throw new Error("The fake has no people");
    backend.setAccounts([fakeAccount(ava.accountIdHex, ava.npub, "Ava Lind")]);
    await start();
    await shown("chats");
    const shownAccount = [localStorage.getItem("marmot.activeAccountRef")];
    const lastActivated = () => backend.calls("activateAccountScope").at(-1);

    await press("rail-profile");
    await press("settings-advanced");
    await press("other-profiles");
    const sheet = await shown("add-profile-sheet");
    fireEvent.click(within(sheet).getByTestId("sign-in"));
    // Half way: the checks wait for the person, or the chats would open without a press (#433).
    backend.fail("advanceOnboarding", { code: "StorageBusy", details: "" });
    await type("key", exampleNsec);
    await press("submit-key");
    await shown("account-setup");
    // The setup moved the back end to the new account; the screens still show Ava.
    expect(backend.calls("beginOnboarding")).toEqual([[exampleNsec]]);
    await waitFor(() => expect(called("openAccountSetup")).toBe(true));
    expect(lastActivated()).not.toEqual(shownAccount);
    if (cancelsSetup) {
      await press("setup-close");
      await within(sheet).findByTestId("welcome");
      await waitFor(() => expect(lastActivated()).toEqual(shownAccount));
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => absent("add-profile-sheet"));
    await waitFor(() => expect(lastActivated()).toEqual(shownAccount));

    await press("rail-chats");
    const row = (await screen.findByText("See you at eight")).closest<HTMLElement>("[data-testid^='chat-']");
    if (!row) throw new Error("The chat is not in the list");
    const groupIdHex = row.dataset.testid?.slice("chat-".length) ?? "";
    fireEvent.click(row);
    const conversation = await shown("conversation");
    await within(conversation).findByText("See you at eight");
    act(() => void backend.receiveMessage(groupIdHex, "Still here after the sheet"));
    expect(await within(conversation).findByText("Still here after the sheet")).toBeTruthy();
    expect(within(conversation).queryByRole("alert")).toBeNull();
  });

  it("opens a tapped chat with the row the list drew, and one scope serves list, pane and details (#949)", async () => {
    backend = createFakeBackend();
    await start();
    const row = (await screen.findByText("The next one is on Friday")).closest<HTMLElement>("[data-testid^='chat-']");
    if (!row) throw new Error("The chat is not in the list");
    // Nothing more is read for its row: the conversation opens while the list's windows wait.
    const held = backend.hold("openChatListWindow");
    fireEvent.click(row);
    await shown("conversation");
    expect(backend.calls("openConversationWindow").length).toBeGreaterThan(0);
    held.release();
    await press("open-group-details");
    await shown("details");
    expect(backend.calls("activateAccountScope")).toHaveLength(1);
  });

  it("tells of a push registration that failed", async () => {
    backend = createFakeBackend();
    await start();
    await shown("shell");
    act(() => backend.emit("pushRegistrationFailed", {}));
    expect((await shown("toast")).textContent).toContain("Push registration failed");
  });
});

describe("the sources", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path));
  const imports = (path: string) =>
    [...readFileSync(`src/${path}`, "utf8").matchAll(/(?:from|import\(?)\s*"([^"]+)"/g)].map(([, name = ""]) => name);
  const isSample = (path: string) => /(^|\/)(fake|fixtures)|\/fake\w*(\/|$)/i.test(path);

  it("of the app are never sample data, but for the plain browser's back end", () => {
    const found = files
      .filter((path) => !isSample(path))
      .flatMap((path) => imports(path).filter(isSample).map((name) => `${path}: ${name}`));
    expect(found).toEqual(["backend/create.ts: ./fake/fromUrl"]);
  });

  it("come from Tauri in one place", () => {
    const found = files.filter((path) => imports(path).some((name) => name.startsWith("@tauri-apps/")));
    expect(found.filter((path) => !path.startsWith("backend/"))).toEqual([]);
  });

  it("of the accounts are connected in one place", () => {
    const users = (name: string) => files.filter((path) => readFileSync(`src/${path}`, "utf8").includes(`${name}(`));
    for (const name of ["createSignUp", "createSignIn", "createIdentityService"]) {
      expect(users(name).filter((path) => path.endsWith(".tsx"))).toEqual(["app/ConnectedApp.tsx"]);
    }
  });
});
