// SPDX-License-Identifier: AGPL-3.0-only
// The device's settings as the core keeps them (core/crates/domain/src/session/settings.rs), for as long as this fake
// lives: the same defaults, the same refusal, and the same keys taken over from the web view's storage.
import type { DeviceSettings } from "../../backend";
import { importRecords } from "../backups";
import type { FakeArea } from "../context";
import { nameGiven } from "./people";
import { type FakeLockSettings, fakeLockSettings, graces } from "./lock";
import { hide } from "../withheld";

const timers = [0, 30, 5 * 60, 3600, 8 * 3600, 86_400, 7 * 86_400, 30 * 86_400];
const imported: Record<string, (value: string) => Partial<DeviceSettings>> = {
  "calls.enabled": (value) => ({ callsEnabled: value === "true" }),
  "chats.defaultTimerSeconds": (value) => ({ defaultTimerSeconds: timers.includes(Number(value)) ? Number(value) : 0 }),
  "chats.keepMutedArchived": (value) => ({ keepMutedArchived: value === "true" }),
  "media.sendQuality": (value) => ({ sendQuality: value === "high" || value === "original" ? "high" : "standard" }),
  "media.automaticallyLoadRemoteGIFs": (value) => ({ loadsRemoteGifs: value === "true" }),
  "wall.enabled": (value) => ({ wallEnabled: value === "true" }),
  "welcome.hasAcceptedTerms": () => ({ acceptedTerms: true }),
};
const importedLock: Record<string, (value: string) => Partial<FakeLockSettings>> = {
  "marmot.appLock.enabled": (value) => ({ enabled: value === "true" }),
  "marmot.appLock.gracePeriod": (value) => ({ graceSeconds: graces.includes(Number(value)) ? Number(value) : 0 }),
  "marmot.blockScreenshots": (value) => ({ hideContent: value !== "false" }),
};
const erasureKey = "marmot.appDataErasurePending";
/** What cannot be read is nothing. */
function read(text = "{}"): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? { ...value } : {};
  } catch {
    return {};
  }
}

export const untouched: DeviceSettings = { callsEnabled: false, defaultTimerSeconds: 0, keepMutedArchived: false, sendQuality: "standard", loadsRemoteGifs: false, wallEnabled: false, acceptedTerms: false };

export const settings = ((context) => {
  const { erased, lockHears, kept: core } = context;
  /** As the core's `SettingsChanges`: what follows the settings reads them again. */
  const keep = (next: DeviceSettings) => {
    core.settings = next;
    for (const told of core.settingsChanged) told();
  };
  erased.push(() => keep(untouched), () => lockHears.settings?.(fakeLockSettings()));
  return {
    deviceSettings: async () => core.settings,
    voiceBitsPerSecond: async () => (core.settings.sendQuality === "high" ? 96_000 : 64_000),
    setDeviceSettings: async (change) => {
      if (!timers.includes(change.defaultTimerSeconds ?? 0)) return { status: "error", error: { code: "unknownTimer" } };
      const given = Object.entries(change).filter(([, value]) => value !== null && value !== undefined);
      keep({ ...core.settings, ...Object.fromEntries(given) });
      return { status: "ok", data: core.settings };
    },
    importWebStorage: async (entries) => {
      const taken = entries.filter(({ key }) => key in imported || key in importedLock || key === erasureKey);
      if (taken.some(({ key }) => key === erasureKey)) core.erasing = true;
      // The names given to others, which a pair that has one here keeps (chats/people/nicknames.rs).
      const names = entries.find(({ key }) => key === "contacts.nicknamesByContactKey");
      for (const [pair, name] of Object.entries(read(names?.value))) {
        const [owner, contact, more] = pair.toLowerCase().split(":");
        if (owner && contact && more === undefined && typeof name === "string" && !core.names.get(owner)?.has(contact)) nameGiven(core.names, owner, contact, name);
      }
      // What was deleted for oneself, added to what is here (conversation/hidden.rs): `<length>:<account>:<chat>`.
      const hidden = entries.find(({ key }) => key === "messages.hiddenMessageIdsByConversation");
      for (const [key, ids] of Object.entries(read(hidden?.value))) {
        const length = /^(\d+):/.exec(key);
        const end = Number(length?.[1]);
        const rest = length ? key.slice(length[0].length) : "";
        const owner = rest.slice(0, end).trim();
        const group = rest.slice(end + 1).trim().toLowerCase();
        if (!length || rest[end] !== ":" || owner === "" || !/^([0-9a-f]{2})+$/.test(group)) continue;
        for (const id of Array.isArray(ids) ? ids : []) {
          if (typeof id === "string" && /^[0-9a-f]{64}$/i.test(id.trim())) hide(core.hidden, owner, group, id.trim());
        }
      }
      // What is known of each profile's backup, which a profile that has a record here keeps (identity/backup.rs).
      const backups = entries.find(({ key }) => key === "profile.backup");
      if (backups) importRecords(core.backups, backups.value);
      keep(taken.reduce((settings, { key, value }) => ({ ...settings, ...imported[key]?.(value) }), core.settings));
      const lock = taken.filter(({ key }) => key in importedLock);
      if (lock.length > 0) lockHears.settings?.(Object.assign({}, ...lock.map(({ key, value }) => importedLock[key]!(value))));
      // A sign-up on its way (W-15), whose journal the core keeps now (identity/sign_up/journal.rs).
      const journal = entries.find(({ key }) => key === "onboarding.signUpDraft");
      const signedUp = journal && context.signUp.import(journal.value) ? [journal] : [];
      // Which account was open, and that the user is to choose (session/root/).
      const remembered = entries.find(({ key }) => key === "marmot.activeAccountRef");
      const choosing = entries.find(({ key }) => key === "marmot.chooseProfileAfterSignOut");
      if (remembered) context.root.imported({ activeAccountRef: remembered.value });
      if (choosing) context.root.imported({ chooseProfile: true });
      const chosen = [remembered, choosing].flatMap((entry) => (entry ? [entry] : []));
      const others = [names, hidden, backups].flatMap((entry) => (entry ? [entry] : [])).concat(signedUp, chosen);
      return { status: "ok", data: [...taken, ...others].map(({ key }) => key) };
    },
  };
}) satisfies FakeArea;
