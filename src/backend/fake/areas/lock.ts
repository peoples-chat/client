// SPDX-License-Identifier: AGPL-3.0-only
// The app lock as the core runs it (core/crates/domain/src/session/lock.rs, where its rules and their tests are), by
// hand, for as long as this fake lives: on or off, the grace time, locked at the start, the owner's proof, the cover.
import type { AppLockState, SceneChange } from "../../backend";
import type { FakeArea, FakeContext } from "../context";
import { computerCapability, type ScreenPrivacy } from "./phone";

/** The lock's choices, which the device keeps: the fake's settings take them over from the web view's storage too. */
export interface FakeLockSettings {
  enabled: boolean;
  graceSeconds: number;
  hideContent: boolean;
}
export const graces = [0, 60, 300, 900];
export const fakeLockSettings = (): FakeLockSettings => ({ enabled: false, graceSeconds: 0, hideContent: true });

/** Whoever holds the device: the reasons they were asked with, and their answer when a test gives one. */
export interface FakeOwner {
  asked: string[];
  /** `null`: as the device says, a phone by its `owner`. */
  confirms: boolean | null;
}

export const lock = (({ emit, phone: own, computer, lockSettings: settings, owner, lockHears }: FakeContext) => {
  let locked = settings.enabled;
  let authenticating = false;
  let active = true;
  let backgroundedAt: number | null = null;
  let promptDue = true;
  let reason: string | null = null;
  let revision = 0;
  let nextHider = 1;
  const hiders = new Set<number>();
  let told = "";

  const state = (): AppLockState => ({
    enabled: settings.enabled,
    graceSeconds: settings.graceSeconds,
    locked,
    authenticating,
    active,
    hideContent: settings.hideContent,
    shield: locked ? "locked" : settings.enabled && !active ? "cover" : "hidden",
    revision,
  });
  function tellPrivacy(again = false) {
    const privacy: ScreenPrivacy = { hideContent: settings.hideContent || hiders.size > 0, lock: settings.enabled, locked };
    if (!again && JSON.stringify(privacy) === told) return;
    told = JSON.stringify(privacy);
    if (own) own.privacy = privacy;
  }
  function change(make: () => void) {
    const before = JSON.stringify(state());
    make();
    if (!settings.enabled) [locked, backgroundedAt] = [false, null];
    if (JSON.stringify(state()) !== before) {
      revision += 1;
      emit("appLockChanged", { state: state() });
    }
    tellPrivacy();
  }
  const canAuthenticate = () => (own ? own.passcode !== false : computerCapability[computer].available);
  async function prove(optional: boolean): Promise<boolean> {
    if (authenticating) return false;
    change(() => (authenticating = true));
    // The system's prompt takes a moment.
    await Promise.resolve();
    let proven = optional && !canAuthenticate();
    if (!proven) {
      owner.asked.push(reason ?? "");
      proven = owner.confirms ?? (own ? own.owner === "confirms" : computerCapability[computer].available);
    }
    change(() => {
      authenticating = false;
      if (proven) [locked, backgroundedAt] = [false, null];
    });
    return proven;
  }
  const said = () => ({ status: "ok" as const, data: state() });
  const requestUnlock = async () => {
    if (locked) await prove(true);
    return state();
  };
  function prompt() {
    if (!promptDue || authenticating || reason === null) return;
    promptDue = false;
    void requestUnlock();
  }

  lockHears.scene = ({ phase, atMs }: SceneChange) => {
    change(() => {
      if (phase === "background") {
        if (settings.enabled) backgroundedAt ??= atMs;
        if (!authenticating) promptDue = true;
      }
      if (phase === "active") {
        const away = backgroundedAt === null ? null : atMs - backgroundedAt;
        if (settings.enabled && away !== null && (away < 0 || away >= settings.graceSeconds * 1000)) locked = true;
        backgroundedAt = null;
      }
      active = phase === "active";
    });
    if (phase === "active") prompt();
  };
  // The choices changed under it: erased, or taken over from the web view's storage, where a lock that was on locks.
  lockHears.settings = (next: Partial<FakeLockSettings>) => {
    change(() => {
      const turnedOn = next.enabled === true && !settings.enabled;
      Object.assign(settings, next);
      if (turnedOn) [locked, promptDue] = [true, true];
    });
    if (locked) prompt();
  };

  return {
    openAppLock: async (words) => {
      reason = words;
      tellPrivacy(true);
      prompt();
      return state();
    },
    requestUnlock,
    setAppLockEnabled: async (enabled) => {
      if (enabled !== settings.enabled && (await prove(!enabled))) change(() => (settings.enabled = enabled));
      return said();
    },
    setAppLockGrace: async (seconds) => {
      if (!graces.includes(seconds)) return { status: "error" as const, error: { code: "unknownGrace" as const } };
      if (seconds === settings.graceSeconds || authenticating) return said();
      if (seconds < settings.graceSeconds || (await prove(true))) change(() => (settings.graceSeconds = seconds));
      return said();
    },
    setHideContent: async (hideContent) => {
      change(() => (settings.hideContent = hideContent));
      return said();
    },
    hideScreenWhileShown: async () => {
      hiders.add(nextHider);
      tellPrivacy();
      return nextHider++;
    },
    showScreenAgain: async (hider) => {
      hiders.delete(hider);
      tellPrivacy();
    },
  };
}) satisfies FakeArea;
