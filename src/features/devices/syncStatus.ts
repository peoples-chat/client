// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Devices/DeviceLinkPresentation.swift (the post-link
// chat sync progress), ClosedChatsViewModel.swift (the buckets of closed chats) and GroupAccountDevicesViewModel.swift
// (GroupAccountDevicesPresentation.statusLabel)
// The words of a link's summary and of Sync status (#424, UI spec U35). Only what the back end reports: MDK says how many of
// the account's devices are in a chat, never which, nor why one is missing (docs/devices.md).
import type { AccountDevicesActivation, ClosedChatReason, LinkChatProgress, LinkedDeviceChats } from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";
import { type DeviceLinksState, thisDevice } from "./store";

/** MDK's count of this new device's chats after a link: its own entry, on the new device. */
export function newDeviceProgress(state: DeviceLinksState): LinkChatProgress | null {
  const progress = state.snapshot?.chatProgress ?? [];
  const me = thisDevice(state);
  return (
    progress.find(({ slotIdHex, onNewDevice }) => onNewDevice && slotIdHex === me?.slotIdHex) ??
    progress.find(({ onNewDevice }) => onNewDevice) ??
    null
  );
}

export type LinkSummary =
  /** 7.3.4: chats still come. */
  | { type: "bringing"; done: number; total: number; closed: number }
  /** 7.3.8: every chat that could come came. */
  | { type: "cameOver"; came: number; closed: number }
  /** MDK reported no count: the approving device sent none. */
  | { type: "unknown" };

/** As syncedChatCount and newDeviceProgressSummary: what has come, of how many, and how many cannot come yet. */
export function linkSummary(progress: LinkChatProgress | null): LinkSummary {
  if (!progress) return { type: "unknown" };
  const { total, remaining, closed } = progress;
  const done = total >= remaining ? total - remaining : 0;
  if (remaining > 0) return { type: "bringing", done, total, closed };
  return { type: "cameOver", came: done, closed };
}

/** The line under Linked devices' "Sync status" row. Nothing before the first read, and on a device that is not linked. */
export function syncRowSubtitle(chats: LinkedDeviceChats | null, t: Translate): string | null {
  if (chats === null || chats.devices === 0) return null;
  const parts: string[] = [];
  if (chats.waiting > 0) parts.push(t("devices.sync-waiting-short", { count: chats.waiting }));
  if (chats.closed > 0) parts.push(t("devices.sync-closed-short", { count: chats.closed }));
  return parts.length > 0 ? parts.join(" · ") : t("devices.sync-all-here");
}

/** ClosedChatsViewModel's buckets, in the order Devices settings shows them. */
export type ClosedBucket = "turningOn" | "waitingForUpdates" | "deviceLimitReached" | "missingRelays" | "legacy";

export const closedBuckets: readonly ClosedBucket[] = [
  "turningOn",
  "waitingForUpdates",
  "deviceLimitReached",
  "missingRelays",
  "legacy",
];

export function closedBucket(reason: ClosedChatReason, activation: AccountDevicesActivation): ClosedBucket {
  if (reason === "chatRelays") return "missingRelays";
  if (reason === "deviceLimitReached") return "deviceLimitReached";
  switch (activation) {
    case "eligible":
    case "notAdmin":
      return "turningOn";
    case "legacyGroup":
      return "legacy";
    // `alreadyEnabled` comes with the other reasons only; MDK lists the chat as closed, so it waits as the others do.
    case "alreadyEnabled":
    case "membersNeedUpdate":
    case "devicesNeedReplacement":
    case "deviceLimitExceeded":
      return "waitingForUpdates";
  }
}

/** What one closed chat waits for: statusLabel for a chat whose linked devices are off, else the reason itself. */
export function closedLabel(reason: ClosedChatReason, activation: AccountDevicesActivation, t: Translate): string {
  if (reason === "chatRelays") return t("devices.sync-no-relays");
  if (reason === "deviceLimitReached") return t("devices.sync-limit-reached");
  const keys: Record<AccountDevicesActivation, MessageKey> = {
    eligible: "devices.sync-turning-on",
    notAdmin: "devices.sync-turning-on",
    membersNeedUpdate: "devices.sync-members-update",
    devicesNeedReplacement: "devices.sync-device-rejoin",
    deviceLimitExceeded: "devices.sync-device-limit",
    legacyGroup: "devices.sync-legacy",
    alreadyEnabled: "devices.sync-members-update",
  };
  return t(keys[activation]);
}
