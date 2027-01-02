// SPDX-License-Identifier: AGPL-3.0-only
// The page's copy of the device's settings, over the fake's commands, which keep them as the core does
// (core/crates/domain/src/session/settings.rs has the rules and their tests).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Commands, DeviceSettings } from "./backend";
import {
  changeDeviceSettings,
  deviceSettings,
  followDeviceSettings,
  forgetDeviceSettings,
  keptInTheWebView,
} from "./deviceSettings";
import { createFakeBackend } from "./fake";

const untouched: DeviceSettings = { callsEnabled: false, defaultTimerSeconds: 0, keepMutedArchived: false, sendQuality: "standard", loadsRemoteGifs: false, wallEnabled: false, acceptedTerms: false };

function storageOf(kept: Record<string, string>) {
  const items = new Map(Object.entries(kept));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => void items.delete(key),
  };
}

beforeEach(() => forgetDeviceSettings());

describe("the device's settings in the page", () => {
  it("are every one off until the core has answered, and then the core's", async () => {
    const { commands } = createFakeBackend();
    await commands.setDeviceSettings({ callsEnabled: true, sendQuality: "high" });
    expect(deviceSettings()).toEqual(untouched);
    await followDeviceSettings(commands, storageOf({}));
    expect(deviceSettings()).toEqual({ ...untouched, callsEnabled: true, sendQuality: "high" });
  });

  it("change at once, and the core keeps the change", async () => {
    const { commands } = createFakeBackend();
    await followDeviceSettings(commands, storageOf({}));
    const changed = changeDeviceSettings({ keepMutedArchived: true });
    expect(deviceSettings().keepMutedArchived).toBe(true);
    expect(await changed).toBe(true);
    expect(await commands.deviceSettings()).toEqual({ ...untouched, keepMutedArchived: true });
  });

  it("go back to what they were when the core refuses, and only what that change set", async () => {
    const { commands } = createFakeBackend();
    await followDeviceSettings(commands, storageOf({}));
    const refused = changeDeviceSettings({ defaultTimerSeconds: 45 });
    expect(deviceSettings().defaultTimerSeconds).toBe(45);
    const other = changeDeviceSettings({ callsEnabled: true });
    expect(await refused).toBe(false);
    expect(await other).toBe(true);
    expect(deviceSettings()).toEqual({ ...untouched, callsEnabled: true });
  });

  it("go back when the core cannot be reached", async () => {
    const { commands } = createFakeBackend();
    const unreachable: Pick<Commands, "deviceSettings" | "setDeviceSettings" | "importWebStorage"> = {
      ...commands,
      setDeviceSettings: () => Promise.reject(new Error("gone")),
    };
    await followDeviceSettings(unreachable, storageOf({}));
    expect(await changeDeviceSettings({ loadsRemoteGifs: true })).toBe(false);
    expect(deviceSettings()).toEqual(untouched);
  });

  it("that were changed before the core answered are sent to it then", async () => {
    const { commands } = createFakeBackend();
    expect(await changeDeviceSettings({ callsEnabled: true })).toBe(true);
    expect(deviceSettings().callsEnabled).toBe(true);
    await followDeviceSettings(commands, storageOf({}));
    expect(deviceSettings().callsEnabled).toBe(true);
    expect((await commands.deviceSettings()).callsEnabled).toBe(true);
  });

  it("keep a change made while the core's first answer was on its way", async () => {
    const { commands } = createFakeBackend();
    const answers: ((settings: DeviceSettings) => void)[] = [];
    const slow = { ...commands, deviceSettings: () => new Promise<DeviceSettings>((resolve) => answers.push(resolve)) };
    const followed = followDeviceSettings(slow, storageOf({}));
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await changeDeviceSettings({ loadsRemoteGifs: true });
    answers[0]?.(untouched);
    await followed;
    expect(deviceSettings().loadsRemoteGifs).toBe(true);
  });

  it("stay as the page has them when the back end answers nothing", async () => {
    const silent = {
      deviceSettings: () => Promise.reject(new Error("not stubbed")),
      setDeviceSettings: () => Promise.reject(new Error("not stubbed")),
      importWebStorage: () => Promise.reject(new Error("not stubbed")),
    };
    await followDeviceSettings(silent, storageOf({ "calls.enabled": "true" }));
    expect(deviceSettings()).toEqual(untouched);
  });
});

describe("what 0.1.16 kept in the web view's storage", () => {
  it("is handed to the core once, and what the core took is deleted there", async () => {
    const { commands, signUpJournal, sessionChoice } = createFakeBackend();
    const draft = JSON.stringify({ version: 1, id: "left", revision: 1, displayName: "Ada", stage: "editing" });
    const hand = vi.spyOn(commands, "importWebStorage");
    const storage = storageOf({
      "calls.enabled": "true",
      "chats.defaultTimerSeconds": "86400",
      "chats.keepMutedArchived": "true",
      "media.sendQuality": "original",
      "media.automaticallyLoadRemoteGIFs": "true",
      "wall.enabled": "true",
      "welcome.hasAcceptedTerms": "true",
      // The app lock's, which the core's lock takes (features/lock/appLock.test.ts).
      "marmot.appLock.enabled": "false",
      "marmot.appLock.gracePeriod": "60",
      "marmot.blockScreenshots": "true",
      // That an erase of everything was begun, which the exit asks the core for (features/settings/account/exit.ts).
      "marmot.appDataErasurePending": "true",
      // The names given to others, which the page's copy of them asks the core for (features/profile/nicknames.ts).
      "contacts.nicknamesByContactKey": JSON.stringify({ "aa:bb": "Bestie" }),
      // What was deleted for oneself, which the core leaves out of what it reads (conversation/withheld.rs).
      "messages.hiddenMessageIdsByConversation": JSON.stringify({ "4:aa11:c0ffee": ["ab".repeat(32)] }),
      // A sign-up on its way, whose journal the core keeps (identity/sign_up/journal.rs).
      "onboarding.signUpDraft": draft,
      // Which account was open, which the core's root remembers (session/root/).
      "marmot.activeAccountRef": "aa",
      "marmot.chooseProfileAfterSignOut": "true",
      // What is known of a profile's backup, which the chat list's card asks the core about (identity/backup.rs).
      "profile.backup": JSON.stringify({ aa: { backedUp: { way: "code", at: 1_800_000_000_000 }, offered: [3, "x"] } }),
      // The page's own.
      "appearance.theme": "dark",
    });
    await followDeviceSettings(commands, storage);
    expect(await commands.appDataErasurePending()).toBe(true);
    expect(await commands.nicknames()).toEqual({ aa: { bb: "Bestie" } });
    expect(signUpJournal.text).toBe(draft);
    expect(sessionChoice.choice).toEqual({ activeAccountRef: "aa", chooseProfile: true });
    expect(await commands.profileBackup("aa")).toEqual({ backedUp: { way: "code", atMs: 1_800_000_000_000 } });
    expect(deviceSettings()).toEqual({
      callsEnabled: true,
      defaultTimerSeconds: 86_400,
      keepMutedArchived: true,
      sendQuality: "high",
      loadsRemoteGifs: true,
      wallEnabled: true,
      acceptedTerms: true,
    });
    expect([...storage.items.keys()]).toEqual(["appearance.theme"]);
    // The next start has nothing to hand over, and asks nothing.
    await followDeviceSettings(commands, storage);
    expect(hand).toHaveBeenCalledTimes(1);
    expect(hand.mock.calls[0]![0].map(({ key }) => key)).toEqual(keptInTheWebView);
  });

  it("stays there when the core did not take it", async () => {
    const { commands } = createFakeBackend();
    const storage = storageOf({ "calls.enabled": "true" });
    const kept = { ...commands, importWebStorage: async () => ({ status: "error" as const, error: { code: "notSaved" as const } }) };
    await followDeviceSettings(kept, storage);
    expect(storage.getItem("calls.enabled")).toBe("true");
    expect(deviceSettings().callsEnabled).toBe(false);
  });
});
