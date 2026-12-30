// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift (what its views read of it and ask of it)
// The page's copy of the app lock. The core runs the lock (core/crates/domain/src/session/lock.rs): it hears of the app
// coming and going from the system, decides, asks for the owner, and tells the page what to draw.
import type { AppLockState, Backend } from "../../backend/backend";
import { handedOver } from "../../backend/deviceSettings";
import { t } from "../../i18n";

/** How long the app may stay unlocked after it was left, in seconds: the choices the core takes (`GRACE_PERIODS`). */
export const gracePeriods = [0, 60, 300, 900] as const;
export type GracePeriod = (typeof gracePeriods)[number];

export type { AppLockState, Shield } from "../../backend/backend";

/**
 * Until the core has said how it is, the app is covered, and whatever waits for the owner waits: nothing of it shows
 * before the lock is known.
 */
const unknown: AppLockState = {
  enabled: false,
  graceSeconds: 0,
  locked: true,
  authenticating: false,
  active: true,
  hideContent: true,
  shield: "cover",
  revision: -1,
};

/**
 * When a lock that could not be asked about is asked about again. After the last, the next return to the app asks: a
 * window that is never left would stay covered without these.
 */
const askAgainAfterMs = [250, 1_000, 4_000, 15_000];

export function createAppLock({ commands, listen }: Pick<Backend, "commands" | "listen">) {
  let state = unknown;
  let listening: Promise<unknown> | null = null;
  let starts = 0;
  const listeners = new Set<() => void>();

  /** An answer and an event come by different ways: the older of two states is not drawn over the newer. */
  function take(next: AppLockState) {
    if (next.revision < state.revision) return;
    state = next;
    for (const listener of [...listeners]) listener();
  }
  /** What the core refuses, or cannot be asked, changes nothing here: the state says how it is. */
  const asked = (answer: Promise<{ status: "ok"; data: AppLockState } | { status: "error" }>) =>
    answer.then(
      (answered) => void (answered.status === "ok" && take(answered.data)),
      () => {},
    );

  /**
   * One try, and the next ones after a while if the core could not be asked: covered until then. A later start takes
   * over from an earlier one's tries.
   */
  async function open(mine: number, again: readonly number[]) {
    try {
      listening ??= listen("appLockChanged", (changed) => take(changed.state));
      await listening;
      await handedOver(commands);
      take(await commands.openAppLock(t("lock.unlock-reason")));
    } catch {
      listening = null;
      const [wait, ...later] = again;
      if (wait !== undefined) setTimeout(() => void (mine === starts && open(mine, later)), wait);
    }
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * The page is there: it hears of every change, the core has what 0.1.16 kept of the lock in the web view's storage,
     * and knows the words of the system's prompt in the user's language. Called again when the language changes.
     */
    start: () => open(++starts, askAgainAfterMs),

    /** Turning it on first proves that it can be turned off again. */
    setEnabled: (enabled: boolean) => asked(commands.setAppLockEnabled(enabled)),
    setGracePeriod: (seconds: GracePeriod) => asked(commands.setAppLockGrace(seconds)),
    setHideContent: (hideContent: boolean) => asked(commands.setHideContent(hideContent)),
    requestUnlock: () => commands.requestUnlock().then(take, () => {}),

    /**
     * Keeps the screen out of recordings, screenshots where the system allows, and the app switcher until the answer is
     * called (docs/device-linking-protocol.md, 6.6 item 4). The setting itself does not change.
     */
    hideWhileShown(): () => void {
      const hider = commands.hideScreenWhileShown().catch(() => null);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        void hider.then((name) => (name === null ? undefined : commands.showScreenAgain(name))).catch(() => {});
      };
    },
  };
}

export type AppLock = ReturnType<typeof createAppLock>;

const locks = new WeakMap<Backend, AppLock>();

/** The app's one. */
export function appLockOf(backend: Backend): AppLock {
  const known = locks.get(backend);
  if (known) return known;
  const lock = createAppLock(backend);
  locks.set(backend, lock);
  return lock;
}
