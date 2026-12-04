// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppLock.swift and whitenoise_iosApp.swift
// (handleScenePhase), with AppState.swift (blockScreenshots)
// The app lock's preferences and whether the app is locked or covered. It only hides the screens: the runtime suspends
// and resumes on its own.
import { deviceStorage, type SessionStorage } from "../../app/session";
import type { Backend, LockCapability, SceneChange, ScreenPrivacy } from "../../backend/backend";
import { t } from "../../i18n";

/** How long the app may stay unlocked after it was left, in seconds. */
export const gracePeriods = [0, 60, 300, 900] as const;
export type GracePeriod = (typeof gracePeriods)[number];

/** Anything unknown is the shortest. */
export const resolveGracePeriod = (stored: string | null): GracePeriod =>
  gracePeriods.find((period) => String(period) === stored) ?? 0;

/** Only time that is known to be short enough leaves the app unlocked; a clock that was set back says nothing. */
export function shouldLockOnForeground(is: {
  enabled: boolean;
  backgroundedAt: number | null;
  grace: GracePeriod;
  now: number;
}): boolean {
  if (!is.enabled || is.backgroundedAt === null) return false;
  const away = is.now - is.backgroundedAt;
  return away < 0 || away >= is.grace * 1000;
}

/** `cover` hides the screens while the app is not in use; `locked` asks for the owner too. */
export type Shield = "hidden" | "cover" | "locked";

export interface AppLockState {
  enabled: boolean;
  grace: GracePeriod;
  locked: boolean;
  authenticating: boolean;
  active: boolean;
  hideContent: boolean;
}

export function shieldOf({ locked, enabled, active }: Pick<AppLockState, "locked" | "enabled" | "active">): Shield {
  if (locked) return "locked";
  return enabled && !active ? "cover" : "hidden";
}

export const enabledKey = "marmot.appLock.enabled";
export const gracePeriodKey = "marmot.appLock.gracePeriod";
export const hideContentKey = "marmot.blockScreenshots";

export interface AppLockOptions {
  storage?: SessionStorage;
  authenticate(): Promise<boolean>;
  /** `null`: the phone did not say. */
  capability(): Promise<LockCapability | null>;
  setPrivacy(privacy: ScreenPrivacy): void;
}

export function createAppLock({ storage = deviceStorage(), authenticate, capability, setPrivacy }: AppLockOptions) {
  const on = (key: string) => storage.getItem(key) === "true";
  let state: AppLockState = {
    enabled: on(enabledKey),
    grace: resolveGracePeriod(storage.getItem(gracePeriodKey)),
    // Not remembered when the app was left: a launch always starts locked.
    locked: on(enabledKey),
    authenticating: false,
    active: true,
    // On until turned off, as m-privacy draws it (Brian, 2026-12-02: the design's defaults). White Noise starts it off.
    hideContent: storage.getItem(hideContentKey) !== "false",
  };
  /** When the app last went to the background, until it is active again. */
  let backgroundedAt: number | null = null;
  /** The prompt comes by itself once for a launch or a return. After a cancel the user asks for it. */
  let promptDue = true;
  const listeners = new Set<() => void>();

  /** Screens that keep themselves out of recordings and the app switcher whatever the setting says, such as a code to link. */
  let hiders = 0;
  const privacy = (): ScreenPrivacy => ({
    hideContent: state.hideContent || hiders > 0,
    lock: state.enabled,
    locked: state.locked,
  });

  function set(change: Partial<AppLockState>) {
    const before = JSON.stringify(privacy());
    state = { ...state, ...change };
    if (JSON.stringify(privacy()) !== before) setPrivacy(privacy());
    for (const listener of [...listeners]) listener();
  }

  /** A phone that does not answer is not taken for one that cannot: the lock must not open for that. */
  async function canAuthenticate(): Promise<boolean> {
    const answer = await capability().catch(() => null);
    return answer?.available ?? true;
  }

  /** One at a time. Whoever is proven to be the owner may see the app. */
  async function prove(optional: boolean): Promise<boolean> {
    if (state.authenticating) return false;
    set({ authenticating: true });
    let proven = false;
    try {
      // Without a passcode nobody could ever be proven; that must not lock the owner out for good.
      const skipped = optional && !(await canAuthenticate());
      proven = skipped || (await authenticate());
    } catch {
      // Not proven.
    }
    if (proven) backgroundedAt = null;
    set({ authenticating: false, ...(proven && { locked: false }) });
    return proven;
  }

  function apply(enabled: boolean) {
    storage.setItem(enabledKey, String(enabled));
    if (!enabled) backgroundedAt = null;
    set({ enabled, ...(!enabled && { locked: false }) });
  }

  function setGrace(grace: GracePeriod) {
    storage.setItem(gracePeriodKey, String(grace));
    set({ grace });
  }

  function setHideContent(hideContent: boolean) {
    storage.setItem(hideContentKey, String(hideContent));
    set({ hideContent });
  }

  async function requestUnlock() {
    if (state.locked) await prove(true);
  }

  return {
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Tells the system what to keep from sight, and asks for the owner if the app starts locked. */
    start() {
      setPrivacy(privacy());
      if (promptDue) {
        promptDue = false;
        void requestUnlock();
      }
    },

    /** Turning it on first proves that it can be turned off again. */
    async setEnabled(enabled: boolean) {
      if (enabled === state.enabled) return;
      if (await prove(!enabled)) apply(enabled);
    },

    async setGracePeriod(grace: GracePeriod) {
      if (grace === state.grace || state.authenticating) return;
      if (grace < state.grace || (await prove(true))) setGrace(grace);
    },

    setHideContent,
    requestUnlock,

    /**
     * Keeps the screen out of recordings, screenshots where the system allows, and the app switcher until the answer is
     * called (docs/device-linking-protocol.md, 6.6 item 4). The setting itself does not change.
     */
    hideWhileShown(): () => void {
      const before = JSON.stringify(privacy());
      hiders += 1;
      if (JSON.stringify(privacy()) !== before) setPrivacy(privacy());
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const shown = JSON.stringify(privacy());
        hiders -= 1;
        if (JSON.stringify(privacy()) !== shown) setPrivacy(privacy());
      };
    },

    /** With the app's data the preferences go. */
    reset() {
      apply(false);
      setGrace(0);
      // Back to the default (m-privacy).
      setHideContent(true);
    },

    sceneChanged({ phase, atMs }: Pick<SceneChange, "phase" | "atMs">) {
      if (phase === "inactive") {
        set({ active: false });
        return;
      }
      if (phase === "background") {
        // The earliest counts, also when the app switcher is looked at in between.
        if (state.enabled) backgroundedAt ??= atMs;
        // The system's own prompt can send the app to the background.
        if (!state.authenticating) promptDue = true;
        set({ active: false });
        return;
      }
      const locks = shouldLockOnForeground({ enabled: state.enabled, backgroundedAt, grace: state.grace, now: atMs });
      backgroundedAt = null;
      // Locked and active at once: what is behind the cover is not shown in between.
      set({ active: true, ...(locks && { locked: true }) });
      if (promptDue && !state.authenticating) {
        promptDue = false;
        void requestUnlock();
      }
    },
  };
}

export type AppLock = ReturnType<typeof createAppLock>;

const locks = new WeakMap<Backend, AppLock>();

/** The app's one. */
export function appLockOf(backend: Backend): AppLock {
  const known = locks.get(backend);
  if (known) return known;
  const { commands } = backend;
  const lock = createAppLock({
    authenticate: () => commands.authenticateOwner(t("lock.unlock-reason")),
    capability: () => commands.lockCapability(),
    // There is nothing to do about a failure: the lock itself is the page's.
    setPrivacy: (privacy) => void commands.setScreenPrivacy(privacy).catch(() => {}),
  });
  locks.set(backend, lock);
  return lock;
}
