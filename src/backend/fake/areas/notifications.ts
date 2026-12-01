// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift
import type { NotificationSettings, PushError, PushErrorCode, PushStatus } from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";

/** As a build has it now: no push server. Screens for a build with one override `pushStatus` and the commands. */
export const notifications = (({ accounts }: FakeContext) => {
  const choices = new Map<string, { local: boolean; native: boolean }>();
  const refuse = (code: PushErrorCode): { status: "error"; error: PushError } => ({ status: "error", error: { code } });
  const unknown = (accountRef: string) => fail({ code: "UnknownAccount", accountRef });
  const status: PushStatus = {
    platform: "apns",
    unavailable: "notConfigured",
    permission: "granted",
    tokenReceived: false,
    tokenFailed: false,
  };

  const choose = (accountRef: string, change: Partial<{ local: boolean; native: boolean }> = {}) => {
    const account = accounts.find(accountRef);
    if (!account) return unknown(accountRef);
    const choice = { local: true, native: false, ...choices.get(account.label), ...change };
    choices.set(account.label, choice);
    const settings: NotificationSettings = {
      accountRef: account.label,
      accountIdHex: account.accountIdHex,
      localNotificationsEnabled: choice.local,
      nativePushEnabled: choice.native,
    };
    return ok(settings);
  };

  return {
    notificationSettings: async (accountRef: string) => choose(accountRef),
    setLocalNotificationsEnabled: async (accountRef: string, enabled: boolean) => choose(accountRef, { local: enabled }),
    pushStatus: async () => ok(status),
    setNativePushEnabled: async (accountRef: string, enabled: boolean) =>
      enabled ? refuse("pushNotConfigured") : choose(accountRef, { native: false }),
    pushRegistration: async (accountRef: string) => (accounts.find(accountRef) ? ok(null) : unknown(accountRef)),
    syncPushRegistration: async (accountRef: string) =>
      accounts.find(accountRef) ? refuse("pushNotConfigured") : unknown(accountRef),
    requestPushToken: async () => ok(null),
    refreshPushToken: async () => refuse("pushTokenTimedOut"),
  };
}) satisfies FakeArea;
