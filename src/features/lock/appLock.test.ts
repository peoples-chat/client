// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/AppLockTests.swift; what comes after the last of its tests
// is ours.
import { describe, expect, it, vi } from "vitest";
import type { LockCapability } from "../../backend/backend";
import { createFakeBackend, fakePhone } from "../../backend/fake";
import { t } from "../../i18n";
import { appLockOf, createAppLock, enabledKey, gracePeriodKey, hideContentKey, shieldOf } from "./appLock";

function memory(values: Record<string, string> = {}) {
  const items = new Map(Object.entries(values));
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
}

interface Options {
  storage?: ReturnType<typeof memory>;
  proves?: boolean;
  available?: boolean;
}

function setUp({ storage = memory(), proves = true, available = true }: Options = {}) {
  const authenticate = vi.fn(async () => proves);
  const capability = vi.fn(async (): Promise<LockCapability | null> => ({ available, biometry: "none" }));
  const setPrivacy = vi.fn();
  const lock = createAppLock({ storage, authenticate, capability, setPrivacy });
  let now = 1_000_000_000;
  return {
    lock,
    storage,
    authenticate,
    capability,
    setPrivacy,
    shield: () => shieldOf(lock.state()),
    advance: (seconds: number) => {
      now += seconds * 1000;
    },
    active: () => lock.sceneChanged({ phase: "active", atMs: now }),
    inactive: () => lock.sceneChanged({ phase: "inactive", atMs: now }),
    background: () => lock.sceneChanged({ phase: "background", atMs: now }),
  };
}

const enabled = (more: Record<string, string> = {}) => memory({ [enabledKey]: "true", ...more });

/** Its prompt is answered by somebody else. */
async function unlocked(options: Options = {}) {
  const kit = setUp(options);
  await kit.lock.setEnabled(true);
  kit.authenticate.mockClear();
  kit.authenticate.mockResolvedValue(false);
  return kit;
}

describe("the app lock", () => {
  it("starts disabled, unlocked and hidden", () => {
    const { lock, shield } = setUp();
    expect([lock.state().enabled, lock.state().locked, shield()]).toEqual([false, false, "hidden"]);
  });

  it("is locked at a cold launch when enabled", () => {
    const { lock, shield } = setUp({ storage: enabled() });
    expect([lock.state().locked, shield()]).toEqual([true, "locked"]);
  });

  it("is enabled only by somebody who can prove to be the owner", async () => {
    const { lock, storage } = setUp({ proves: false });
    await lock.setEnabled(true);
    expect([lock.state().enabled, storage.getItem(enabledKey)]).toEqual([false, null]);
  });

  it("stays enabled after that", async () => {
    const { lock, storage } = setUp();
    await lock.setEnabled(true);
    expect([lock.state().enabled, lock.state().locked, storage.getItem(enabledKey)]).toEqual([true, false, "true"]);
  });

  it("locks at once on the return when there is no grace", async () => {
    const { inactive, background, active, shield } = await unlocked();
    inactive();
    background();
    active();
    expect(shield()).toBe("locked");
  });

  it("stays unlocked within the grace period", async () => {
    const { lock, background, advance, active, shield } = await unlocked({ storage: memory({ [gracePeriodKey]: "60" }) });
    background();
    advance(30);
    active();
    expect([lock.state().locked, shield()]).toEqual([false, "hidden"]);
  });

  it("starts the grace period afresh with each return", async () => {
    const { lock, background, advance, active } = await unlocked({ storage: memory({ [gracePeriodKey]: "60" }) });
    for (let i = 0; i < 2; i += 1) {
      background();
      advance(45);
      active();
    }
    expect(lock.state().locked).toBe(false);
  });

  it.each([60, 61])("locks after %i of 60 seconds", async (seconds) => {
    const { lock, background, advance, active } = await unlocked({ storage: memory({ [gracePeriodKey]: "60" }) });
    background();
    advance(seconds);
    active();
    expect(lock.state().locked).toBe(true);
  });

  it("counts from the earliest background, also when the app switcher is looked at", async () => {
    const { lock, background, inactive, advance, active } = await unlocked({ storage: memory({ [gracePeriodKey]: "60" }) });
    background();
    advance(30);
    inactive();
    advance(20);
    background();
    advance(20);
    active();
    expect(lock.state().locked).toBe(true);
  });

  it("covers an inactive app without locking it", async () => {
    const { lock, inactive, active, shield } = await unlocked();
    inactive();
    expect(shield()).toBe("cover");
    active();
    expect([lock.state().locked, shield()]).toEqual([false, "hidden"]);
  });

  it("covers nothing when disabled", () => {
    const { inactive, shield } = setUp();
    inactive();
    expect(shield()).toBe("hidden");
  });

  it("is unlocked by the owner, and not locked again by the return to the app", async () => {
    const { lock, active, shield } = setUp({ storage: enabled() });
    await lock.requestUnlock();
    active();
    expect([lock.state().locked, shield()]).toEqual([false, "hidden"]);
  });

  it("stays locked when the owner is not proven", async () => {
    const { lock, shield } = setUp({ storage: enabled(), proves: false });
    await lock.requestUnlock();
    expect([lock.state().locked, shield()]).toEqual([true, "locked"]);
  });

  it("opens where nobody can be proven, as the owner would be locked out for good", async () => {
    const { lock, authenticate } = setUp({ storage: enabled(), proves: false, available: false });
    await lock.requestUnlock();
    expect(lock.state().locked).toBe(false);
    expect(authenticate).not.toHaveBeenCalled();
  });

  it("is disabled with the locked state", async () => {
    const { lock, shield, storage } = setUp({ storage: enabled() });
    await lock.setEnabled(false);
    expect([lock.state().enabled, lock.state().locked, shield()]).toEqual([false, false, "hidden"]);
    expect(storage.getItem(enabledKey)).toBe("false");
  });

  it("is disabled only by the owner", async () => {
    const { lock, storage } = setUp({ storage: enabled(), proves: false });
    await lock.setEnabled(false);
    expect([lock.state().enabled, lock.state().locked, storage.getItem(enabledKey)]).toEqual([true, true, "true"]);
  });

  it("is disabled by anybody where nobody can be proven", async () => {
    const { lock } = setUp({ storage: enabled(), proves: false, available: false });
    await lock.setEnabled(false);
    expect([lock.state().enabled, lock.state().locked]).toEqual([false, false]);
  });

  it("is reset with the app's data, without asking", () => {
    const storage = enabled({ [gracePeriodKey]: "300", [hideContentKey]: "true" });
    const { lock, authenticate, shield } = setUp({ storage, proves: false });
    expect(lock.state().grace).toBe(300);
    lock.reset();
    expect(authenticate).not.toHaveBeenCalled();
    expect([lock.state().enabled, lock.state().locked, shield()]).toEqual([false, false, "hidden"]);
    // Back to the defaults: the screen is hidden in the app switcher until that is turned off.
    expect(setUp({ storage }).lock.state()).toMatchObject({ enabled: false, grace: 0, hideContent: true });
  });

  it("remembers the grace period", async () => {
    const { lock, storage } = setUp();
    await lock.setGracePeriod(300);
    expect(setUp({ storage }).lock.state().grace).toBe(300);
  });

  it("gets a longer grace period only from the owner", async () => {
    const { lock, storage } = setUp({ proves: false });
    await lock.setGracePeriod(900);
    expect(lock.state().grace).toBe(0);
    expect(setUp({ storage }).lock.state().grace).toBe(0);
  });

  it("gets a shorter one from anybody", async () => {
    const { lock, authenticate } = setUp({ storage: memory({ [gracePeriodKey]: "900" }), proves: false });
    await lock.setGracePeriod(60);
    expect(authenticate).not.toHaveBeenCalled();
    expect(lock.state().grace).toBe(60);
  });

  it("gets a longer one from anybody where nobody can be proven", async () => {
    const { lock, authenticate } = setUp({ proves: false, available: false });
    await lock.setGracePeriod(300);
    expect(authenticate).not.toHaveBeenCalled();
    expect(lock.state().grace).toBe(300);
  });

  it("takes an unknown grace period for none", () => {
    expect(setUp({ storage: memory({ [gracePeriodKey]: "42" }) }).lock.state().grace).toBe(0);
  });

  it("locks when the clock was set back while the app was away", async () => {
    const { lock, background, advance, active } = await unlocked({ storage: memory({ [gracePeriodKey]: "900" }) });
    background();
    advance(-3600);
    active();
    expect(lock.state().locked).toBe(true);
  });

  it("stays locked when the phone does not answer what it can do", async () => {
    const { lock, capability } = setUp({ storage: enabled(), proves: false });
    capability.mockResolvedValue(null);
    await lock.requestUnlock();
    capability.mockRejectedValue(new Error("refused"));
    await lock.requestUnlock();
    expect(lock.state().locked).toBe(true);
  });

  it("stays locked when the prompt cannot be shown, and can be asked again", async () => {
    const { lock, authenticate } = setUp({ storage: enabled() });
    authenticate.mockRejectedValueOnce(new Error("refused"));
    await lock.requestUnlock();
    expect(lock.state()).toMatchObject({ locked: true, authenticating: false });
    await lock.requestUnlock();
    expect(lock.state().locked).toBe(false);
  });

  it("asks one question at a time", async () => {
    const { lock, authenticate } = setUp({ storage: enabled() });
    await Promise.all([lock.requestUnlock(), lock.requestUnlock(), lock.setEnabled(false), lock.setGracePeriod(60)]);
    expect(authenticate).toHaveBeenCalledTimes(1);
    expect(lock.state()).toMatchObject({ locked: false, enabled: true, grace: 0 });
  });
});

describe("the prompt", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("comes by itself at launch and on the return, and after a cancel only when asked for", async () => {
    const { lock, authenticate, active, inactive, background } = setUp({ storage: enabled(), proves: false });
    lock.start();
    await settle();
    expect(authenticate).toHaveBeenCalledTimes(1);
    // Closing the system's own prompt makes the app active again.
    inactive();
    active();
    await settle();
    expect(authenticate).toHaveBeenCalledTimes(1);
    await lock.requestUnlock();
    expect(authenticate).toHaveBeenCalledTimes(2);
    background();
    active();
    await settle();
    expect(authenticate).toHaveBeenCalledTimes(3);
  });

  it("does not lock the app it unlocked, when it sent the app to the background", async () => {
    const { lock, authenticate, background, active } = setUp({ storage: enabled() });
    let answer: (proven: boolean) => void = () => {};
    authenticate.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const unlocking = lock.requestUnlock();
    await settle();
    background();
    answer(true);
    await unlocking;
    active();
    await settle();
    expect(lock.state().locked).toBe(false);
    expect(authenticate).toHaveBeenCalledTimes(1);
  });

  it("is not shown when the app is not locked", async () => {
    const { lock, authenticate } = setUp();
    lock.start();
    await settle();
    expect(authenticate).not.toHaveBeenCalled();
  });
});

describe("what is kept from sight", () => {
  it("is told to the system at the start and with every change", async () => {
    const { lock, setPrivacy } = setUp();
    lock.start();
    expect(setPrivacy).toHaveBeenLastCalledWith({ hideContent: true, lock: false, locked: false });
    await lock.setEnabled(true);
    expect(setPrivacy).toHaveBeenLastCalledWith({ hideContent: true, lock: true, locked: false });
    lock.setHideContent(false);
    expect(setPrivacy).toHaveBeenLastCalledWith({ hideContent: false, lock: true, locked: false });
    lock.sceneChanged({ phase: "background", atMs: 1 });
    expect(setPrivacy).toHaveBeenCalledTimes(3);
    lock.sceneChanged({ phase: "active", atMs: 2 });
    expect(setPrivacy).toHaveBeenLastCalledWith({ hideContent: false, lock: true, locked: true });
  });

  // m-privacy draws "Hide screen in the app switcher" on (UI 104; White Noise starts it off).
  it("is on at first, and remembered when turned off and on again", () => {
    const { lock, storage } = setUp();
    expect(lock.state().hideContent).toBe(true);
    lock.setHideContent(false);
    expect(storage.getItem(hideContentKey)).toBe("false");
    expect(setUp({ storage }).lock.state().hideContent).toBe(false);
    lock.setHideContent(true);
    expect(setUp({ storage }).lock.state().hideContent).toBe(true);
  });
});

describe("the app's one", () => {
  it("is over the back end, in the user's words", async () => {
    localStorage.clear();
    const phone = fakePhone();
    const backend = createFakeBackend({}, { phone });
    const lock = appLockOf(backend);
    expect(appLockOf(backend)).toBe(lock);
    await lock.setEnabled(true);
    expect(backend.calls("authenticateOwner")).toEqual([[t("lock.unlock-reason")]]);
    expect(t("lock.unlock-reason")).toBe("Unlock peoples.chat");
    expect(phone.privacy).toEqual({ hideContent: true, lock: true, locked: false });
    localStorage.clear();
  });
});

describe("a screen that hides itself while it is shown (#1019, docs/device-linking-protocol.md 6.6 item 4)", () => {
  it("keeps the content from sight until the last such screen is gone, without changing the setting", () => {
    const { lock, setPrivacy, storage } = setUp({ storage: memory({ [hideContentKey]: "false" }) });
    lock.start();
    setPrivacy.mockClear();
    const first = lock.hideWhileShown();
    expect(setPrivacy).toHaveBeenLastCalledWith({ hideContent: true, lock: false, locked: false });
    const second = lock.hideWhileShown();
    first();
    // Released twice is once.
    first();
    expect(setPrivacy).toHaveBeenCalledTimes(1);
    second();
    expect(setPrivacy).toHaveBeenLastCalledWith({ hideContent: false, lock: false, locked: false });
    expect(lock.state().hideContent).toBe(false);
    expect(storage.getItem(hideContentKey)).toBe("false");
  });

  it("tells the system nothing when the setting hides the content anyway", () => {
    const { lock, setPrivacy } = setUp({ storage: memory({ [hideContentKey]: "true" }) });
    lock.start();
    setPrivacy.mockClear();
    lock.hideWhileShown()();
    expect(setPrivacy).not.toHaveBeenCalled();
  });
});
