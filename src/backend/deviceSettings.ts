// SPDX-License-Identifier: AGPL-3.0-only
// The device's settings that change what the app does: calls, the time new chats start with, muted chats, how much is
// compressed, GIPHY, the wall, the terms. The core keeps them (core/crates/domain/src/session/settings.rs); this is the page's copy of
// them, which every screen reads at once and which changes when the core says it has the change.
//
// 0.1.16 kept them in the web view's storage. The first start after it hands those keys to the core and deletes the
// ones the core says it has (docs/core-split/README.md, C9).
import { useSyncExternalStore } from "react";
import type { Commands, DeviceSettings, DeviceSettingsChange } from "./backend";

/** What every setting is until the user chooses otherwise, and what the page shows until the core has answered. */
const untouched: DeviceSettings = {
  callsEnabled: false,
  defaultTimerSeconds: 0,
  keepMutedArchived: false,
  sendQuality: "standard",
  loadsRemoteGifs: false,
  wallEnabled: false,
  acceptedTerms: false,
};

/** The keys 0.1.16 kept these settings under, offered to the core once. */
export const keptInTheWebView = [
  "calls.enabled",
  "chats.defaultTimerSeconds",
  "chats.keepMutedArchived",
  "media.sendQuality",
  "media.automaticallyLoadRemoteGIFs",
  "wall.enabled",
  "welcome.hasAcceptedTerms",
  // The app lock's, which the lock waits for before it says how it is (features/lock/appLock.ts).
  "marmot.appLock.enabled",
  "marmot.appLock.gracePeriod",
  "marmot.blockScreenshots",
  // That an erase of everything was begun, which the exit waits for (features/settings/account/exit.ts).
  "marmot.appDataErasurePending",
  // The names given to others, which their copy on the page waits for (features/profile/nicknames.ts).
  "contacts.nicknamesByContactKey",
  // What was deleted for oneself: an open window leaves it out once the core has it (conversation/withheld.rs).
  "messages.hiddenMessageIdsByConversation",
  // A sign-up on its way, whose journal the core reads when the accounts are first loaded (identity/sign_up/).
  "onboarding.signUpDraft",
  // Which account was open, and that the user is to choose after signing out (session/root/).
  "marmot.activeAccountRef",
  "marmot.chooseProfileAfterSignOut",
  // What is known of each profile's backup, before the chat list asks whether to offer it (identity/backup.rs).
  "profile.backup",
];

type Importer = Pick<Commands, "importWebStorage">;
type Source = Importer & Pick<Commands, "deviceSettings" | "setDeviceSettings">;
type KeptStorage = Pick<Storage, "getItem" | "removeItem">;

let current = untouched;
let source: Source | null = null;
/**
 * What this page changed. A back end the page comes to follow is sent it: so a change made before the core answered
 * the first time is not lost.
 */
let chosen: DeviceSettingsChange = {};
/** How many changes this page has made: an answer asked for before the last one is older than what is shown. */
let changes = 0;
const listeners = new Set<() => void>();

function show(settings: DeviceSettings) {
  current = settings;
  for (const listener of [...listeners]) listener();
}

function webStorage(): KeptStorage | null {
  try {
    return window.localStorage;
  } catch {
    // A window that refuses its storage kept nothing there.
    return null;
  }
}

/** The last hand-over: one page start hands the keys over once, whoever asks for it first. */
let handing: { commands: Importer; storage: KeptStorage | null; done: Promise<void> } | null = null;

/**
 * What the web view kept is the core's, as far as the core took it. Never fails: a core that cannot be asked has what
 * it has.
 */
export function handedOver(commands: Importer, storage: KeptStorage | null = webStorage()): Promise<void> {
  if (handing?.commands !== commands || handing.storage !== storage) {
    const done = storage ? handOver(commands, storage).catch(() => {}) : Promise.resolve();
    handing = { commands, storage, done };
  }
  return handing.done;
}

/** Hands what the web view kept to the core, and deletes what the core took. What it did not take stays. */
async function handOver(commands: Importer, storage: KeptStorage) {
  const entries = keptInTheWebView.flatMap((key) => {
    const value = storage.getItem(key);
    return value === null ? [] : [{ key, value }];
  });
  if (entries.length === 0) return;
  const taken = await commands.importWebStorage(entries);
  if (taken.status === "ok") for (const key of taken.data) storage.removeItem(key);
}

/**
 * Reads the settings from this back end, which then is the one changes go to. A back end that does not answer leaves
 * the page with what it has.
 */
export async function followDeviceSettings(commands: Source, storage: KeptStorage | null = webStorage()) {
  source = commands;
  const asked = changes;
  try {
    await handedOver(commands, storage);
    if (Object.keys(chosen).length > 0) {
      const changed = await commands.setDeviceSettings(chosen);
      if (changed.status === "ok" && source === commands) return show(changed.data);
    }
    const settings = await commands.deviceSettings();
    if (source === commands && asked === changes) show(settings);
  } catch {
    // Nothing to tell: every setting is as the page has it.
  }
}

/** After everything on the device was erased: what this page chose went with it, and the core says what is so now. */
export async function rereadDeviceSettings() {
  chosen = {};
  if (source) await followDeviceSettings(source);
  else show(untouched);
}

export const deviceSettings = (): DeviceSettings => current;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `deviceSettings`, kept current. */
export const useDeviceSettings = (): DeviceSettings => useSyncExternalStore(subscribe, deviceSettings);

/**
 * Changes settings: shown at once, and taken back when the core refuses or cannot save. True when the core has it.
 */
export async function changeDeviceSettings(change: Partial<DeviceSettings>): Promise<boolean> {
  const before = current;
  show({ ...current, ...change });
  const kept = chosen;
  chosen = { ...chosen, ...change };
  changes += 1;
  if (!source) return true;
  const answered = await source.setDeviceSettings(change).catch(() => null);
  if (answered?.status === "ok") {
    show(answered.data);
    return true;
  }
  // Only what this change set: another change may have come meanwhile.
  const names = Object.keys(change) as (keyof DeviceSettings)[];
  show({ ...current, ...Object.fromEntries(names.map((name) => [name, before[name]])) });
  chosen = { ...chosen, ...Object.fromEntries(names.map((name) => [name, kept[name]])) };
  return false;
}

/** For a test: as a page that was just loaded. */
export function forgetDeviceSettings() {
  source = null;
  handing = null;
  chosen = {};
  changes = 0;
  show(untouched);
}
