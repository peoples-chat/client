// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkPresentation.swift (DeviceLinkEndPresentation,
// NewDeviceLinkStep, DeviceLinkPromptPresentation, DeviceLinkPromptPolicy, DeviceLabelInput, LinkedDevicePresentation,
// UnrecognizedSignInPresentation, CompromiseWarningPresentation, DeviceTimePresentation, DeviceAttentionBanner,
// DeviceGroupMovePresentation, UnlinkedProfileReminder, NewDeviceLinkOffer), and whitenoise-mac/whitenoise-mac/Features/Devices/
// DeviceUnlinkMonitor.swift (DeviceUnlinkPresentation)
// What the device screens say, from what MDK says. MDK decides everything; these only word it.
import type {
  AccountItem,
  CompromiseWarningItem,
  DeviceGroupMoveSibling,
  DeviceGroupMoveState,
  DeviceGroupMoveView,
  DeviceLinkEmoji,
  DeviceLinkEndReason,
  DeviceLinkPrompt,
  DeviceLinkPromptState,
  LinkChatProgress,
  LinkedDevice,
  NewDeviceLinkState,
  UnrecognizedSignIn,
} from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";

/** Unix seconds as the language says them relative to `now`: "3 days ago", "in 5 minutes". */
export function relativeTime(unixSeconds: number, now: Date, locale: string): string {
  const seconds = Math.round(unixSeconds - now.getTime() / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["year", 365 * 86_400],
    ["month", 30 * 86_400],
    ["week", 7 * 86_400],
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ];
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "long" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
  }
  return format.format(seconds, "second");
}

const endKeys: Record<DeviceLinkEndReason, MessageKey> = {
  cancelled: "devices.end-cancelled",
  cancelledElsewhere: "devices.end-cancelled-elsewhere",
  codesDiffer: "devices.end-codes-differ",
  verificationFailed: "devices.end-verification-failed",
  timedOut: "devices.end-timed-out",
  answeredElsewhere: "devices.end-answered-elsewhere",
  cannotLink: "devices.end-cannot-link",
  rejected: "devices.end-rejected",
  linkFailed: "devices.end-link-failed",
};

/** Why a link ended, worded for either side. */
export const endMessage = (reason: DeviceLinkEndReason, t: Translate) => t(endKeys[reason]);

/** The new device's side of a link. `null`: nothing started yet, or the user starts over after a finished link. */
export type NewDeviceStep = NewDeviceLinkState | { type: "intro" };

export const newDeviceStep = (state: NewDeviceLinkState | null): NewDeviceStep => state ?? { type: "intro" };

/** A link MDK is still running, which Cancel ends. */
export const isInProgress = ({ type }: NewDeviceStep) =>
  type === "waitingForAnswer" || type === "comparing" || type === "waitingForOtherDevice" || type === "joining";

/** The step a flow shows when it opens: a finished link of an earlier attempt is history, so it opens on the intro. */
export function openingStep(state: NewDeviceLinkState | null): NewDeviceStep {
  const step = newDeviceStep(state);
  return step.type === "linked" || step.type === "ended" ? { type: "intro" } : step;
}

/** Whether a request still waits on this device, so it may present itself; one MDK cannot link yet too, saying why. */
export function needsAttention({ type }: DeviceLinkPromptState): boolean {
  return type !== "linked" && type !== "addedElsewhere" && type !== "ended";
}

/** Not Now is offered while the request still waits on this device's answer. */
export function canDecline(state: DeviceLinkPromptState): boolean {
  return needsAttention(state) && state.type !== "linking";
}

/** What a request says, in the list and while it links. */
export function promptSummary(state: DeviceLinkPromptState, t: Translate, now: Date, locale: string): string {
  switch (state.type) {
    case "preparing":
      return t("devices.prompt-preparing");
    case "comparing":
      return t("devices.prompt-comparing");
    case "competingRequests":
      return t("devices.prompt-competing");
    case "rateLimited":
      return t("devices.prompt-rate-limited", { when: relativeTime(state.retryAt, now, locale) });
    case "cannotLink":
      return t("devices.prompt-cannot-link");
    case "tooManyDevices":
      return t("devices.prompt-too-many");
    case "linking":
      return t("devices.prompt-linking");
    case "linked":
      return t("devices.prompt-linked");
    case "addedElsewhere":
      return t("devices.prompt-added-elsewhere", {
        device: labelName(state.deviceLabel, t),
        by: labelName(state.addedByLabel, t),
      });
    case "ended":
      return endMessage(state.reason, t);
  }
}

/**
 * Which request presents itself on the device that is signed in: the one already on screen while MDK still lists it,
 * through its finished states so the user sees the outcome; otherwise the newest that needs attention and that the user
 * did not put away.
 */
export function promptToPresent(
  prompts: readonly DeviceLinkPrompt[],
  presentedId: string | null,
  dismissedIds: ReadonlySet<string>,
): string | null {
  if (presentedId !== null && prompts.some(({ promptId }) => promptId === presentedId)) return presentedId;
  const waiting = prompts.filter(({ promptId, state }) => !dismissedIds.has(promptId) && needsAttention(state));
  return waiting.at(-1)?.promptId ?? null;
}

/** The requests still waiting here, newest first, for the Devices screen and the chat list. */
export const pendingPrompts = (prompts: readonly DeviceLinkPrompt[]) =>
  prompts.filter(({ state }) => needsAttention(state)).reverse();

/** MDK's limit for a device's name, in UTF-8 bytes. */
export const maxLabelBytes = 64;

const bytes = (text: string) => new TextEncoder().encode(text).length;

/** The name to send, or null while it is blank or too long. */
export function validLabel(text: string): string | null {
  const trimmed = text.trim();
  return trimmed !== "" && bytes(trimmed) <= maxLabelBytes ? trimmed : null;
}

export const isLabelTooLong = (text: string) => bytes(text.trim()) > maxLabelBytes;

export function labelName(label: string, t: Translate): string {
  const trimmed = label.trim();
  return trimmed === "" ? t("devices.unnamed-device") : trimmed;
}

/** "iOS · peoples.chat", or null before the device said either. */
export function clientLine({ platform, client }: Pick<LinkedDevice, "platform" | "client">): string | null {
  const parts = [platform, client].map((part) => part.trim()).filter((part) => part !== "");
  return parts.length === 0 ? null : parts.join(" · ");
}

/** A device nobody named reads as what it runs. */
export function deviceName(device: LinkedDevice, t: Translate): string {
  const trimmed = device.label.trim();
  if (trimmed !== "") return trimmed;
  if (device.isThisDevice) return t("devices.this-device");
  return clientLine(device) ?? t("devices.unnamed-device");
}

/** The list's detail line: what it runs, unless that is already its name. */
export function detailClientLine(device: LinkedDevice): string | null {
  return device.label.trim() !== "" || device.isThisDevice ? clientLine(device) : null;
}

/** The kind of device, for its icon. */
export function deviceIcon({ platform, isThisDevice }: LinkedDevice): "smartphone" | "computer" | "link" {
  switch (platform.toLowerCase()) {
    case "ios":
    case "ipados":
    case "android":
      return "smartphone";
    case "macos":
    case "linux":
    case "windows":
      return "computer";
    default:
      return isThisDevice ? "smartphone" : "link";
  }
}

/** A short status for the list, or null for an ordinary active device. */
export function deviceStatus(device: LinkedDevice, t: Translate): string | null {
  if (device.removalPending) return t("devices.removing");
  switch (device.status) {
    case "leaving":
      return t("devices.signing-out");
    case "moved":
      return t("devices.moved");
    case "inactive":
      return t("devices.inactive");
    case "active":
      break;
  }
  return device.inactive ? t("devices.not-seen") : null;
}

export function lastActive(device: LinkedDevice, t: Translate, now: Date, locale: string): string | null {
  if (device.isThisDevice) return t("devices.active-now");
  if (device.lastActiveAt === null) return null;
  return t("devices.last-active", { when: relativeTime(device.lastActiveAt, now, locale) });
}

/** "2 March", with the year when it is not this year's. */
export function shortDate(unixSeconds: number, now: Date, locale: string): string {
  const date = new Date(unixSeconds * 1000);
  const year = date.getFullYear() === now.getFullYear() ? undefined : "numeric";
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year }).format(date);
}

const dayNumber = (date: Date) => Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);

/** "today", "yesterday", "3 days ago" by calendar day for the last week; before that as relativeTime says it. */
export function dayAgo(unixSeconds: number, now: Date, locale: string): string {
  const days = dayNumber(now) - dayNumber(new Date(unixSeconds * 1000));
  if (days < 0) return relativeTime(unixSeconds, now, locale);
  if (days < 7) return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-days, "day");
  return relativeTime(unixSeconds, now, locale);
}

/**
 * The row's line in m-devices: "Linked 3 November, active today"; this device is "Active now". White Noise shows the
 * client and "Last active …" instead.
 */
export function linkedLine(device: LinkedDevice, t: Translate, now: Date, locale: string): string {
  if (device.isThisDevice) return t("devices.active-now");
  const date = shortDate(device.linkedAt, now, locale);
  if (device.lastActiveAt === null) return t("devices.linked-on", { date });
  return t("devices.linked-active", { date, when: dayAgo(device.lastActiveAt, now, locale) });
}

/**
 * A sign-in that asks "Was this you?" as the yellow card of m-devices: one that appeared after this device and is still
 * waiting for an answer. The others (earlier ones, put off with Not now, answered elsewhere) are listed under Advanced.
 */
export const isNewSignIn = (signIn: UnrecognizedSignIn) => signIn.state === "prompt" && !signIn.beforeThisDevice;

/**
 * How far a newly linked device is through its chats, while some remain: on the device that approved, chats it added the
 * new one to; on the new device, chats it joined. Nothing once MDK reports nothing.
 */
export function chatProgress(device: LinkedDevice, progress: readonly LinkChatProgress[], t: Translate): string | null {
  const entry = progress.find(({ slotIdHex }) => slotIdHex === device.slotIdHex);
  if (!entry || entry.remaining <= 0 || entry.total < entry.remaining) return null;
  const values = { done: entry.total - entry.remaining, total: entry.total };
  return t(entry.onNewDevice ? "devices.joining-chats" : "devices.adding-to-chats", values);
}

/** MDK's own "Inactive" mark without Keep: offer Keep and Remove. */
export const offersInactiveChoice = (device: LinkedDevice) =>
  !device.isThisDevice && device.status === "inactive" && !device.keepWhileInactive && !device.removalPending;

export const canRemove = (device: LinkedDevice) =>
  !device.isThisDevice && !device.removalPending && device.status !== "leaving";

export function chatCounts(closedToLinkedDevices: number, leftoverChats: number, t: Translate): string[] {
  const lines: string[] = [];
  if (closedToLinkedDevices > 0) lines.push(t("devices.closed-chats", { count: closedToLinkedDevices }));
  if (leftoverChats > 0) lines.push(t("devices.leftover-chats", { count: leftoverChats }));
  return lines;
}

export function signInTitle(signIn: UnrecognizedSignIn, t: Translate): string {
  if (signIn.state === "linkedElsewhere") return t("devices.linked-elsewhere");
  if (signIn.state === "rejectedElsewhere") return t("devices.rejected-elsewhere");
  return t(signIn.beforeThisDevice ? "devices.before-this-device" : "devices.new-sign-in");
}

export function signInDetail(signIn: UnrecognizedSignIn, t: Translate, now: Date, locale: string): string {
  const parts: string[] = [];
  const client = signIn.client.trim();
  if (client !== "") parts.push(client);
  parts.push(
    signIn.beforeThisDevice
      ? t("devices.last-seen", { when: relativeTime(signIn.lastSeenAt, now, locale) })
      : t("devices.appeared", { when: relativeTime(signIn.appearedAt, now, locale) }),
  );
  if (!signIn.signedIn) parts.push(t("devices.signed-out"));
  return parts.join(" · ");
}

/** Dismiss only ends a sign-in another device already answered. */
export const answeredElsewhere = ({ state }: UnrecognizedSignIn) =>
  state === "linkedElsewhere" || state === "rejectedElsewhere";

/** "No, start fresh" applies before this device trusts a device group, to sign-ins its first check found. */
export function offersStartFresh(
  signIns: readonly UnrecognizedSignIn[],
  hasDeviceGroup: boolean,
  startedFresh: boolean,
): boolean {
  return !hasDeviceGroup && !startedFresh && signIns.some((signIn) => signIn.beforeThisDevice && signIn.state === "prompt");
}

/**
 * "Signed in on another device?" after setup: offered only on the device that just finished setup in this launch, so it is
 * the new one. An established device's first sign-in check sees every other installation as earlier, and would otherwise be
 * pointed at the wrong side of the link.
 */
export function shouldOfferNewDeviceLink({
  finishedSetupThisLaunch,
  dismissed,
  signIns,
  hasDeviceGroup,
  startedFresh,
  newDeviceState,
}: {
  finishedSetupThisLaunch: boolean;
  dismissed: boolean;
  signIns: readonly UnrecognizedSignIn[];
  hasDeviceGroup: boolean;
  startedFresh: boolean;
  newDeviceState: NewDeviceLinkState | null;
}): boolean {
  return (
    finishedSetupThisLaunch &&
    !dismissed &&
    newDeviceState === null &&
    offersStartFresh(signIns, hasDeviceGroup, startedFresh)
  );
}

export function compromiseDetail(item: CompromiseWarningItem, t: Translate, now: Date, locale: string): string {
  const when = relativeTime(item.occurredAt, now, locale);
  return t(item.reason === "rejectedSignIn" ? "devices.compromise-rejected" : "devices.compromise-foreign-key", { when });
}

const moveKeys: Record<DeviceGroupMoveState, MessageKey> = {
  waitingForWelcome: "devices.move-waiting",
  joining: "devices.move-joining",
  made: "devices.move-made",
  failed: "devices.move-failed",
};

export const moveTitle = (state: DeviceGroupMoveState, t: Translate) => t(moveKeys[state]);

/** The devices left in the old list that MDK recognizes. Each links from its own side: only a new device starts a link. */
export const moveSiblings = (move: DeviceGroupMoveView): DeviceGroupMoveSibling[] =>
  move.oldSiblings.filter(({ questionSuppressed }) => questionSuppressed);

export const siblingMessage = (sibling: DeviceGroupMoveSibling, t: Translate) =>
  t("devices.move-sibling", { name: labelName(sibling.label, t) });

/** Moving while a link this device approved still joins can end that link, so MDK advises finishing it first. */
export const warnsAboutPendingLink = (hasDeviceGroup: boolean, prompts: readonly DeviceLinkPrompt[]) =>
  hasDeviceGroup && prompts.some(({ state }) => state.type === "linking");

/** A request that waits for another of the signed-in profiles. */
export interface OtherProfileRequest {
  accountIdHex: string;
  promptId: string;
}

/** The one device item the chat list shows above the chats, the most urgent first. */
export type AttentionBanner =
  | { type: "compromiseWarning" }
  | { type: "linkRequest"; promptId: string }
  | { type: "linkingThisDevice" }
  | { type: "otherProfileLinkRequest"; request: OtherProfileRequest };

export function attentionBanner({
  compromiseWarningCount,
  pendingPromptIds,
  presentedPromptId,
  step,
  newDeviceFlowVisible,
  otherProfileRequest,
}: {
  compromiseWarningCount: number;
  pendingPromptIds: readonly string[];
  presentedPromptId: string | null;
  step: NewDeviceStep;
  newDeviceFlowVisible: boolean;
  otherProfileRequest: OtherProfileRequest | null;
}): AttentionBanner | null {
  if (compromiseWarningCount > 0) return { type: "compromiseWarning" };
  const promptId = pendingPromptIds.find((id) => id !== presentedPromptId);
  if (promptId !== undefined) return { type: "linkRequest", promptId };
  if (isInProgress(step) && !newDeviceFlowVisible) return { type: "linkingThisDevice" };
  if (otherProfileRequest) return { type: "otherProfileLinkRequest", request: otherProfileRequest };
  return null;
}

/** The profiles another device unlinked this one from, which are still here: reminded of once each launch. */
export const unlinkedAccounts = (accounts: readonly Pick<AccountItem, "accountIdHex" | "unlinked">[]) =>
  accounts.filter(({ unlinked }) => unlinked).map(({ accountIdHex }) => accountIdHex.toLowerCase());

export function unlinkedMessage(accountName: string | null, t: Translate): string {
  const name = accountName?.trim() ?? "";
  return name === "" ? t("devices.unlinked-message") : t("devices.unlinked-message-named", { name });
}

/** The spoken label of one emoji of the code. MDK's English description; users compare the pictures. */
export const emojiLabel = (emoji: DeviceLinkEmoji, position: number, count: number, t: Translate) =>
  t("devices.emoji-position", { description: emoji.description, position, count });
