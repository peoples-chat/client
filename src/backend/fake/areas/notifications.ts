// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift; the notification
// choices as core/crates/domain/src/notify/state.rs and preferences.rs answer them.
import type {
  Commands,
  ChatNotifyMode,
  ChatNotifyState,
  NotificationPreferences,
  NotificationPreviewMode,
  NotificationSettings,
  NotifyError,
  PushError,
  PushErrorCode,
  PushPlatform,
  PushRegistration,
  PushStatus,
  PushUnavailable,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";

const refused = (error: NotifyError): { status: "error"; error: NotifyError } => ({ status: "error", error });

/**
 * Push as a build without the feature `push` (core/crates/domain/src/notify/push/off.rs), unless the phone is given a
 * build with it (`fakePhone({ push: fakePush() })`), which answers as core/crates/domain/src/notify/push/flow.rs. On a
 * phone the system's permission is the phone's (`fakePhone({ notificationPermission })`), and turning notifications or
 * push on asks it first; a computer asks nothing.
 */
export const notifications = (({ accounts, subscriptions, runtime, phone, emit }: FakeContext) => {
  const choices = new Map<string, { local: boolean; native: boolean }>();
  const pushError = (code: PushErrorCode): { status: "error"; error: PushError } => ({ status: "error", error: { code } });
  const unknown = (accountRef: string) => fail({ code: "UnknownAccount", accountRef });
  const build = phone?.push ?? null;
  const platform: PushPlatform = phone?.system === "android" ? "fcm" : "apns";
  // The device's token, and the accounts registered with it, by label.
  const token = { received: false, failed: false };
  const registrations = new Map<string, PushRegistration>();
  const unavailableNow = (): PushUnavailable | null => {
    if (!phone) return "unsupported";
    if (!build) return "notConfigured";
    // The first that is missing, as flow.rs `unavailable`.
    if (platform === "fcm" && !build.playServices) return "googlePlayServices";
    return platform === "fcm" && !build.firebase ? "firebase" : null;
  };
  const status = (): PushStatus => ({
    platform,
    unavailable: unavailableNow(),
    permission: phone?.notificationPermission ?? "notDetermined",
    tokenReceived: token.received,
    tokenFailed: token.failed,
  });

  /** The system asks once; afterwards the answer stands. */
  const allowed = () => {
    if (!phone) return true;
    if (phone.notificationPermission === "notDetermined") phone.notificationPermission = phone.notificationAnswer;
    return phone.notificationPermission === "granted";
  };
  /** Asks the system for a token, which comes, or does not, as the build says. */
  const register = () => {
    token.failed = false;
    if (build?.token === "gives") token.received = true;
    if (build?.token === "fails") token.failed = true;
    emit("pushStatusChanged", {});
  };
  const upsert = (label: string, accountIdHex: string): PushRegistration => {
    const now = Date.now();
    const registration: PushRegistration = {
      accountRef: label,
      accountIdHex,
      platform,
      tokenFingerprint: platform === "fcm" ? "fcm:4f1c9a0b7e2d" : "apns:9d3e51c07ab2",
      serverPubkeyHex: "7e".repeat(32),
      relayHint: "wss://relay.peoples.chat",
      createdAtMs: registrations.get(label)?.createdAtMs ?? now,
      updatedAtMs: now,
      lastSharedAtMs: null,
    };
    registrations.set(label, registration);
    return registration;
  };
  /** The registration of an account whose push is on: none without a token. */
  const syncAccount = (label: string, accountIdHex: string) => {
    if (!token.received) return pushError("missingPushToken");
    return ok(upsert(label, accountIdHex));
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

  // The device's choices: what a device that never chose has, as in Rust.
  const preferences: NotificationPreferences = { previewMode: "generic", mentionsBreakThroughMute: true };
  // A chat's own mode ("all" is not kept) and its mute, by `account:group`. Rust keeps the mute in MDK, where
  // `setChatMuted` writes it too; this fake keeps the two apart.
  const modes = new Map<string, ChatNotifyMode>();
  const mutes = new Set<string>();
  // The accounts that turned "Notify me about calls" off.
  const callsOff = new Set<string>();

  function inChat(
    scopeId: string,
    groupIdHex: string,
    userAction: boolean,
    work: (key: string) => ChatNotifyState,
  ): { status: "ok"; data: ChatNotifyState } | { status: "error"; error: NotifyError } {
    const group = groupIdHex.trim().toLowerCase();
    if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
    const { phase } = runtime.state();
    if (!(phase === "running" || (userAction && phase === "suspended"))) {
      return refused({ code: "runtimeUnavailable" });
    }
    const accountIdHex = subscriptions.accountOf(scopeId);
    if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
    return ok(work(`${accountIdHex.toLowerCase()}:${group}`));
  }

  const state = (key: string): ChatNotifyState => {
    const afterMute = modes.get(key) ?? "all";
    return { mode: mutes.has(key) ? "nothing" : afterMute, mutedUntilMs: null, afterMute };
  };

  return {
    notificationSettings: async (accountRef: string) => choose(accountRef),
    setLocalNotificationsEnabled: async (accountRef: string, enabled: boolean) => {
      if (enabled && !allowed()) return pushError("permissionDenied");
      return choose(accountRef, { local: enabled });
    },
    // off.rs and flow.rs `enable_by_default`: on a phone it asks, and the account's notifications follow the answer; with
    // push, push too. A computer asks nothing and changes nothing. Never an error.
    askToNotify: async (accountRef: string) => {
      const account = accounts.find(accountRef);
      if (!phone || !account) return ok(null);
      const granted = allowed();
      choose(accountRef, { local: granted });
      if (granted && build && unavailableNow() === null) {
        register();
        if (token.received) upsert(account.label, account.accountIdHex);
        choose(accountRef, { native: true });
      }
      return ok(null);
    },
    pushStatus: async () => ok(status()),
    // flow.rs `set_native`: on, it asks for the permission and a token first. APNs brings its token when it likes, so
    // push is on without one; FCM's must come, or push stays off. Off takes the registration back.
    setNativePushEnabled: async (accountRef: string, enabled: boolean) => {
      if (!build) return pushError("pushUnavailable");
      const account = accounts.find(accountRef);
      if (!account) return unknown(accountRef);
      if (!enabled) {
        registrations.delete(account.label);
        return choose(accountRef, { native: false });
      }
      if (unavailableNow() !== null) return pushError("pushUnavailable");
      if (!allowed()) return pushError("permissionDenied");
      register();
      if (platform === "fcm" && !token.received) return pushError(token.failed ? "pushTokenFailed" : "pushTokenTimedOut");
      if (token.received) upsert(account.label, account.accountIdHex);
      return choose(accountRef, { native: true });
    },
    pushRegistration: async (accountRef: string) => {
      if (!build) return pushError("pushUnavailable");
      const account = accounts.find(accountRef);
      if (!account) return unknown(accountRef);
      return ok(registrations.get(account.label) ?? null);
    },
    syncPushRegistration: async (accountRef: string) => {
      if (!build) return pushError("pushUnavailable");
      const account = accounts.find(accountRef);
      if (!account) return unknown(accountRef);
      return syncAccount(account.label, account.accountIdHex);
    },
    requestPushToken: async () => {
      if (!build) return pushError("pushUnavailable");
      if (!allowed()) return pushError("permissionDenied");
      register();
      return ok(null);
    },
    // flow.rs `refresh_token`: forgets the token and waits for a new one.
    refreshPushToken: async () => {
      if (!build) return pushError("pushUnavailable");
      if (phone?.notificationPermission !== "granted") return pushError("permissionDenied");
      token.received = false;
      register();
      if (token.received) return ok(null);
      return pushError(token.failed ? "pushTokenFailed" : "pushTokenTimedOut");
    },

    chatNotifyMode: async (scopeId: string, groupIdHex: string) => inChat(scopeId, groupIdHex, false, state),
    setChatNotifyMode: async (scopeId: string, groupIdHex: string, mode: ChatNotifyMode) =>
      inChat(scopeId, groupIdHex, true, (key) => {
        if (mode === "mentionsOnly") modes.set(key, mode);
        else modes.delete(key);
        if (mode === "nothing") mutes.add(key);
        else mutes.delete(key);
        return state(key);
      }),
    notificationPreferences: async () => ok({ ...preferences }),
    setNotificationPreviewMode: async (mode: NotificationPreviewMode) => {
      preferences.previewMode = mode;
      return ok({ ...preferences });
    },
    setMentionsBreakThroughMute: async (enabled: boolean) => {
      preferences.mentionsBreakThroughMute = enabled;
      return ok({ ...preferences });
    },
    // "Notify me about calls", per account and on until turned off, as core/crates/domain/src/notify/preferences.rs keeps it.
    callNotifications: async (scopeId: string) => {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      return ok(!callsOff.has(accountIdHex.toLowerCase()));
    },
    setCallNotifications: async (scopeId: string, enabled: boolean) => {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      if (enabled) callsOff.delete(accountIdHex.toLowerCase());
      else callsOff.add(accountIdHex.toLowerCase());
      return ok(enabled);
    },
  };
}) satisfies FakeArea;

type MuteCommands = Pick<
  Commands,
  "chatNotifyMode" | "setChatNotifyMode" | "chatNotificationSettings" | "setChatMuted" | "clearChatMuted"
>;

/**
 * For a chat the chats area knows, its mute is that area's, as Rust reads MDK's mute first (`state::read_state`) and
 * writes "nothing" as MDK's mute (`state::write_mode`): the list's bell and the chat's mode agree.
 */
export function withChatMutes(commands: MuteCommands): Pick<Commands, "chatNotifyMode" | "setChatNotifyMode"> {
  const known = async (scopeId: string, groupIdHex: string) => {
    const settings = await commands.chatNotificationSettings(scopeId, groupIdHex);
    return settings.status === "ok" ? settings.data : null;
  };
  const read = async (scopeId: string, groupIdHex: string) => {
    const own = await commands.chatNotifyMode(scopeId, groupIdHex);
    if (own.status !== "ok") return own;
    const mute = await known(scopeId, groupIdHex);
    if (mute === null) return own;
    const until = mute.mutedUntilMs === null ? null : Number(mute.mutedUntilMs);
    const active = mute.muted && (until === null || until > Date.now());
    const afterMute = own.data.afterMute;
    return ok<ChatNotifyState>(
      active ? { mode: "nothing", mutedUntilMs: until, afterMute } : { mode: afterMute, mutedUntilMs: null, afterMute },
    );
  };
  return {
    chatNotifyMode: read,
    async setChatNotifyMode(scopeId: string, groupIdHex: string, mode: ChatNotifyMode) {
      const own = await commands.setChatNotifyMode(scopeId, groupIdHex, mode);
      if (own.status !== "ok" || (await known(scopeId, groupIdHex)) === null) return own;
      if (mode === "nothing") await commands.setChatMuted(scopeId, groupIdHex, "indefinitely");
      else await commands.clearChatMuted(scopeId, groupIdHex);
      return read(scopeId, groupIdHex);
    },
  };
}
