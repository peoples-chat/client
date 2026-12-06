// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift; the notification
// choices as src-tauri/src/notify/state.rs and preferences.rs answer them.
import type {
  Commands,
  ChatNotifyMode,
  ChatNotifyState,
  NotificationPreferences,
  NotificationPreviewMode,
  NotificationSettings,
  NotifyError,
  PushError,
  PushStatus,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";

const refused = (error: NotifyError): { status: "error"; error: NotifyError } => ({ status: "error", error });

/**
 * Push as a build without the feature `push`. Screens for a build with it override `pushStatus` and the commands. On a
 * phone the system's permission is the phone's (`fakePhone({ notificationPermission })`), and turning local
 * notifications on asks it first, as src-tauri/src/push/off.rs; a computer asks nothing.
 */
export const notifications = (({ accounts, subscriptions, runtime, phone }: FakeContext) => {
  const choices = new Map<string, { local: boolean; native: boolean }>();
  const unavailable: { status: "error"; error: PushError } = { status: "error", error: { code: "pushUnavailable" } };
  const unknown = (accountRef: string) => fail({ code: "UnknownAccount", accountRef });
  const status = (): PushStatus => ({
    platform: "apns",
    unavailable: "notConfigured",
    permission: phone?.notificationPermission ?? "notDetermined",
    tokenReceived: false,
    tokenFailed: false,
  });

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
      if (enabled && phone) {
        // The system asks once; afterwards the answer stands.
        if (phone.notificationPermission === "notDetermined") phone.notificationPermission = phone.notificationAnswer;
        if (phone.notificationPermission !== "granted") {
          return { status: "error" as const, error: { code: "permissionDenied" } satisfies PushError };
        }
      }
      return choose(accountRef, { local: enabled });
    },
    pushStatus: async () => ok(status()),
    setNativePushEnabled: async () => unavailable,
    pushRegistration: async () => unavailable,
    syncPushRegistration: async () => unavailable,
    requestPushToken: async () => unavailable,
    refreshPushToken: async () => unavailable,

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
    // "Notify me about calls", per account and on until turned off, as src-tauri/src/notify/preferences.rs keeps it.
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
      if (mode === "nothing") await commands.setChatMuted(scopeId, groupIdHex, null);
      else await commands.clearChatMuted(scopeId, groupIdHex);
      return read(scopeId, groupIdHex);
    },
  };
}
