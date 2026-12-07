// SPDX-License-Identifier: AGPL-3.0-only
// Android's delivery choice (#1089), as whitenoise-android's NotificationDeliveryControllerModeSelection.kt makes it: the
// new way is confirmed before the old one stops, and a failure leaves what was there.
import { describe, expect, it } from "vitest";
import type {
  BackgroundConnection,
  BackgroundErrorCode,
  NotificationSettings,
  PushErrorCode,
  PushStatus,
} from "../../backend/backend";
import { deliveryMode, selectDelivery } from "./delivery";

type Answer<Data, Code> = Promise<{ status: "ok"; data: Data } | { status: "error"; error: { code: Code } }>;

/** Two accounts and the background connection, with a log of every write in its order. */
function device({
  permission = "granted" as "granted" | "denied",
  local = { a: true, b: false } as Record<string, boolean>,
  native = { a: false, b: false } as Record<string, boolean>,
  connected = true,
  failNative = null as string | null,
  failConnection = false,
  failStop = false,
} = {}) {
  const log: string[] = [];
  const state = { local: { ...local }, native: { ...native }, connected };
  const settings = (account: string): NotificationSettings => ({
    accountRef: account,
    accountIdHex: account,
    localNotificationsEnabled: state.local[account] ?? false,
    nativePushEnabled: state.native[account] ?? false,
  });
  const connection = (): BackgroundConnection => ({ available: true, enabled: state.connected, notificationsAllowed: true });
  const commands = {
    notificationPermission: async () => permission,
    notificationSettings: async (account: string) => ({ status: "ok" as const, data: settings(account) }),
    setLocalNotificationsEnabled: async (account: string, enabled: boolean) => {
      log.push(`local ${account} ${enabled}`);
      state.local[account] = enabled;
      return { status: "ok" as const, data: settings(account) };
    },
    setNativePushEnabled: async (account: string, enabled: boolean): Answer<NotificationSettings, PushErrorCode> => {
      log.push(`native ${account} ${enabled}`);
      if (enabled && failNative === account) return { status: "error", error: { code: "pushTokenFailed" } };
      state.native[account] = enabled;
      return { status: "ok", data: settings(account) };
    },
    backgroundConnection: async () => ({ status: "ok" as const, data: connection() }),
    setBackgroundConnectionEnabled: async (
      _account: string | null,
      enabled: boolean,
    ): Answer<BackgroundConnection, BackgroundErrorCode> => {
      log.push(`connection ${enabled}`);
      if (enabled && failConnection) return { status: "error", error: { code: "foregroundServiceBlocked" } };
      if (!enabled && failStop) return { status: "error", error: { code: "noActiveAccount" } };
      state.connected = enabled;
      return { status: "ok", data: connection() };
    },
  };
  return { commands, log, state };
}

const usable: PushStatus = { platform: "fcm", unavailable: null, permission: "granted", tokenReceived: true, tokenFailed: false };
const settingsWith = (nativePushEnabled: boolean): NotificationSettings => ({
  accountRef: "a",
  accountIdHex: "a",
  localNotificationsEnabled: true,
  nativePushEnabled,
});
const connection = (enabled: boolean): BackgroundConnection => ({ available: true, enabled, notificationsAllowed: true });

describe("the mode shown", () => {
  it("is Push only while push can be used, the account has it and the connection is off", () => {
    expect(deliveryMode(settingsWith(true), connection(false), usable)).toBe("fcm");
    expect(deliveryMode(settingsWith(true), connection(true), usable)).toBe("local");
    expect(deliveryMode(settingsWith(false), connection(false), usable)).toBe("local");
    expect(deliveryMode(settingsWith(true), connection(false), { ...usable, unavailable: "googlePlayServices" })).toBe("local");
    expect(deliveryMode(null, null, null)).toBe("local");
  });
});

describe("choosing Push", () => {
  it("gives every account push as its notifications are, and stops the connection only after", async () => {
    const { commands, log, state } = device();
    expect(await selectDelivery(commands, "fcm", "a", ["b", "a"])).toBeNull();
    // The active account first; b has notifications off, so it needs no push and is not written.
    expect(log).toEqual(["native a true", "connection false"]);
    expect(state).toEqual({ local: { a: true, b: false }, native: { a: true, b: false }, connected: false });
  });

  it("turns the account's notifications on first", async () => {
    const { commands, log } = device({ local: { a: false, b: true } });
    expect(await selectDelivery(commands, "fcm", "a", ["a", "b"])).toBeNull();
    expect(log).toEqual(["local a true", "native a true", "native b true", "connection false"]);
  });

  it("gives everything back when an account cannot be registered, and the connection stays", async () => {
    const { commands, log, state } = device({ local: { a: true, b: true }, failNative: "b" });
    const failure = await selectDelivery(commands, "fcm", "a", ["a", "b"]);
    expect(failure).toEqual({ kind: "failed", error: { code: "pushTokenFailed" } });
    // The connection was never stopped, so nothing restarts it.
    expect(log).toEqual(["native a true", "native b true", "native a false", "native b false"]);
    expect(state.native).toEqual({ a: false, b: false });
    expect(state.connected).toBe(true);
  });

  it("gives every account back, and keeps the connection, when the connection could not be stopped", async () => {
    const { commands, log, state } = device({ failStop: true });
    expect(await selectDelivery(commands, "fcm", "a", ["a", "b"])).toEqual({
      kind: "failed",
      error: { code: "noActiveAccount" },
    });
    expect(log).toEqual(["native a true", "connection false", "native a false", "native b false", "connection true"]);
    expect(state).toEqual({ local: { a: true, b: false }, native: { a: false, b: false }, connected: true });
  });

  it("needs the permission, and changes nothing without it", async () => {
    const { commands, log } = device({ permission: "denied" });
    expect(await selectDelivery(commands, "fcm", "a", ["a"])).toEqual({ kind: "permissionNeeded" });
    expect(log).toEqual([]);
  });
});

describe("choosing Local", () => {
  it("starts the connection first, and only then takes every account off push", async () => {
    const { commands, log, state } = device({ native: { a: true, b: false }, connected: false });
    expect(await selectDelivery(commands, "local", "a", ["a", "b"])).toBeNull();
    expect(log).toEqual(["connection true", "native a false", "native b false"]);
    expect(state).toEqual({ local: { a: true, b: false }, native: { a: false, b: false }, connected: true });
  });

  it("leaves push as it was when Android refuses the connection", async () => {
    const { commands, log, state } = device({ native: { a: true, b: false }, connected: false, failConnection: true });
    const failure = await selectDelivery(commands, "local", "a", ["a", "b"]);
    expect(failure).toEqual({ kind: "failed", error: { code: "foregroundServiceBlocked" } });
    expect(log).toEqual(["connection true"]);
    expect(state.native).toEqual({ a: true, b: false });
  });
});
