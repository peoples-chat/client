// SPDX-License-Identifier: AGPL-3.0-only
// The page's copy of the app lock, over the fake's lock, which runs the core's rules by hand
// (core/crates/domain/src/session/lock.rs has the rules and their tests, translated from White Noise's AppLockTests.swift).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppLockState } from "../../backend/backend";
import { forgetDeviceSettings } from "../../backend/deviceSettings";
import { createFakeBackend, fakePhone } from "../../backend/fake";
import { t } from "../../i18n";
import { appLockOf, createAppLock } from "./appLock";

afterEach(() => {
  localStorage.clear();
  forgetDeviceSettings();
});

const scene = (backend: ReturnType<typeof createFakeBackend>, phase: "active" | "inactive" | "background", atMs = 0) =>
  backend.emit("scenePhaseChanged", { change: { phase, atMs, cover: 0 } });

describe("the page's copy of the app lock", () => {
  it("covers the app, and keeps what waits for the owner waiting, until the core has said how the lock is", async () => {
    const lock = createAppLock(createFakeBackend());
    expect(lock.state()).toMatchObject({ shield: "cover", locked: true, enabled: false });
    await lock.start();
    expect(lock.state()).toMatchObject({ shield: "hidden", locked: false, enabled: false, hideContent: true });
  });

  it("hands what 0.1.16 kept of the lock to the core before it asks, so a lock that was on is locked", async () => {
    localStorage.setItem("marmot.appLock.enabled", "true");
    localStorage.setItem("marmot.appLock.gracePeriod", "300");
    localStorage.setItem("marmot.blockScreenshots", "false");
    const phone = fakePhone({ owner: "cancels" });
    const backend = createFakeBackend({}, { phone });
    const lock = createAppLock(backend);
    await lock.start();
    await vi.waitFor(() => expect(lock.state().authenticating).toBe(false));
    expect(lock.state()).toMatchObject({ shield: "locked", enabled: true, graceSeconds: 300, hideContent: false });
    // The core has them, and the web view nothing.
    expect(Object.keys(localStorage)).toEqual([]);
    expect(backend.calls("importWebStorage")).toHaveLength(1);
    // The owner was asked for in the user's words.
    expect(backend.owner.asked).toEqual([t("lock.unlock-reason")]);
    expect(phone.privacy).toEqual({ hideContent: false, lock: true, locked: true });
  });

  it("draws what the core tells, and asks the core for what the user asks", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone() });
    const lock = createAppLock(backend);
    const drawn = vi.fn();
    lock.subscribe(drawn);
    await lock.start();
    await lock.setEnabled(true);
    expect(lock.state()).toMatchObject({ enabled: true, locked: false });
    await lock.setGracePeriod(60);
    expect(lock.state().graceSeconds).toBe(60);
    await lock.setHideContent(false);
    expect(lock.state().hideContent).toBe(false);
    // The system tells the core of the scene, and the page hears of the lock.
    backend.owner.confirms = false;
    scene(backend, "background", 0);
    expect(lock.state().shield).toBe("cover");
    scene(backend, "active", 60_000);
    expect(lock.state().shield).toBe("locked");
    await vi.waitFor(() => expect(lock.state().authenticating).toBe(false));
    backend.owner.confirms = true;
    await lock.requestUnlock();
    expect(lock.state().shield).toBe("hidden");
    expect(drawn.mock.calls.length).toBeGreaterThan(5);
  });

  it("leaves everything as it is when the core refuses or the owner is not proven", async () => {
    const backend = createFakeBackend({}, { phone: fakePhone({ owner: "cancels" }) });
    const lock = createAppLock(backend);
    await lock.start();
    await lock.setEnabled(true);
    expect(lock.state().enabled).toBe(false);
    await lock.setGracePeriod(45 as 60);
    expect(lock.state().graceSeconds).toBe(0);
  });

  it("does not draw an older state over a newer one, as an answer and an event come by different ways", async () => {
    const backend = createFakeBackend();
    const { openAppLock } = backend.commands;
    let late: AppLockState | null = null;
    // The answer to the page's first question arrives after the lock has changed twice.
    backend.commands.openAppLock = async (reason) => {
      late = await openAppLock(reason);
      await backend.commands.setHideContent(false);
      await backend.commands.setHideContent(true);
      return late;
    };
    const lock = createAppLock(backend);
    await lock.start();
    expect(late).not.toBeNull();
    expect(lock.state().revision).toBe((late as unknown as AppLockState).revision + 2);
  });

  it("stays covered when the core cannot be asked, and asks again", async () => {
    const backend = createFakeBackend();
    const { openAppLock } = backend.commands;
    backend.commands.openAppLock = () => Promise.reject(new Error("no answer"));
    const lock = createAppLock(backend);
    await lock.start();
    expect(lock.state().shield).toBe("cover");
    backend.commands.openAppLock = openAppLock;
    await lock.start();
    expect(lock.state().shield).toBe("hidden");
  });

  it("asks again by itself after a while, as a window that is never left has no return to ask at", async () => {
    vi.useFakeTimers();
    try {
      const backend = createFakeBackend();
      const { openAppLock } = backend.commands;
      let refused = 0;
      backend.commands.openAppLock = (reason) => {
        refused += 1;
        return refused > 2 ? openAppLock(reason) : Promise.reject(new Error("no answer"));
      };
      const lock = createAppLock(backend);
      await lock.start();
      await vi.advanceTimersByTimeAsync(250);
      expect(lock.state().shield).toBe("cover");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(lock.state().shield).toBe("hidden");
      expect(refused).toBe(3);
      // And no more once it is known.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refused).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a screen that hides itself from sight until its answer is called, once", async () => {
    localStorage.setItem("marmot.blockScreenshots", "false");
    const phone = fakePhone();
    const backend = createFakeBackend({}, { phone });
    const lock = createAppLock(backend);
    await lock.start();
    expect(phone.privacy?.hideContent).toBe(false);
    const shown = lock.hideWhileShown();
    await vi.waitFor(() => expect(phone.privacy?.hideContent).toBe(true));
    shown();
    shown();
    await vi.waitFor(() => expect(phone.privacy?.hideContent).toBe(false));
    expect(backend.calls("showScreenAgain")).toHaveLength(1);
    // The setting itself did not change.
    expect(lock.state().hideContent).toBe(false);
  });
});

describe("the app's one", () => {
  it("is one for a back end", () => {
    const backend = createFakeBackend();
    expect(appLockOf(backend)).toBe(appLockOf(backend));
    expect(appLockOf(createFakeBackend())).not.toBe(appLockOf(backend));
  });
});
