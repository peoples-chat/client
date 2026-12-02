// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/RelaysViewModel.swift (RelayEndpointPreflight),
// KeyPackagesPresentation.swift, KeyPackagesView.swift (formatting), ManageStoragePresentation.swift,
// DeviceDiagnosticsConsent.swift, NotificationPreviewModeLabels.swift, whitenoise-ios/Shared/NotificationPreviewStore.swift,
// MutedChatMentionsStore.swift and whitenoise-mac/whitenoise-mac/Core/RelayURLValidator.swift (what an address may be)
// The rules of the system settings, without a screen.
import { deviceStorage, type SessionStorage } from "../../../app/session";
import type {
  AccountKeyPackage,
  AttachmentKeepMedia,
  AttachmentMigrationState,
  AttachmentStorageUsage,
  DiagnosticsExporterStatus,
  MediaAutoDownloadLevel,
  MediaAutoDownloadLevels,
  MediaAutoDownloadType,
  RelayEndpointClassification,
  RetainedAttachmentSummary,
  UsageDiagnosticsSettings,
  UsageDiagnosticsStatus,
} from "../../../backend/backend";
import type { MessageKey, Translate } from "../../../i18n";
import { kindOf } from "../../media/rules";
import { plainLine } from "../../onboarding/setup/presentation";

// Relays

export type RelayTarget = "nip65" | "inbox";
export const relayTargets: RelayTarget[] = ["nip65", "inbox"];

/** The address as it is compared before the back end classifies it. `null` for what is no relay's address at all. */
export function normalizedRelayUrl(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "" || /\s/.test(trimmed) || !URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  // A relay's identity is its address: one with a user in it reads as another host.
  if (!["ws:", "wss:"].includes(url.protocol) || url.hostname === "" || url.username || url.password) return null;
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.protocol}//${url.host}${path}${url.search}`;
}

/** Whether the typed address can be added to a list that has these. */
export function canAddRelay(text: string, existing: readonly string[]): boolean {
  const normalized = normalizedRelayUrl(text);
  return normalized !== null && !existing.includes(normalized);
}

export type RelayRejection = { policy: "retired" | "unsafe" | "invalid" | null; relay: string | null };

/** The back end's answer for each address, checked as White Noise does: every one allowed, repeats dropped. */
export function validatedRelays(
  inputs: readonly string[],
  classifications: readonly RelayEndpointClassification[],
): { relays: string[] } | { rejection: RelayRejection } {
  if (classifications.length !== inputs.length) return { rejection: { policy: null, relay: null } };
  const seen = new Set<string>();
  const relays: string[] = [];
  for (const [index, input] of inputs.entries()) {
    const classification = classifications[index];
    if (!classification || classification.endpoint !== input) return { rejection: { policy: null, relay: null } };
    if (classification.policy !== "allowed") return { rejection: { policy: classification.policy, relay: input } };
    const normalized = classification.normalizedEndpoint ?? null;
    if (normalized === null) return { rejection: { policy: null, relay: input } };
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    relays.push(normalized);
  }
  return relays.length > 0 ? { relays } : { rejection: { policy: null, relay: null } };
}

/** What the user reads about an address that was refused. */
export function rejectionText({ policy, relay }: RelayRejection, t: Translate): string {
  const shown = relay === null ? null : shownRelay(relay);
  if (policy === null || shown === null) return t("systemSettings.relay-incomplete");
  return t(`systemSettings.relay-${policy}`, { relay: shown });
}

/** Addresses come from relays, and nobody checked them. */
export const shownRelay = (relay: string): string | null => plainLine(relay, 120);

// Key packages

export interface CurrentKeyPackage {
  identifier: string;
  publishedAt: number | null;
  bytes: number | null;
}

export interface KeyPackagesShown {
  current: CurrentKeyPackage | null;
  others: AccountKeyPackage[];
}

/** The one this device is invited with, and the others the relays have. The device decides which is current, not a time. */
export function keyPackagesShown(inventory: readonly AccountKeyPackage[]): KeyPackagesShown {
  const currentRecord = inventory.find(({ localState }) => localState === "current");
  const reference = currentRecord?.keyPackageRefHex || null;
  const eventId = currentRecord?.keyPackageEventId || null;
  const sorted = [...inventory].sort(
    (a, b) =>
      b.publishedAt - a.publishedAt ||
      (a.keyPackageEventId < b.keyPackageEventId ? -1 : a.keyPackageEventId > b.keyPackageEventId ? 1 : 0),
  );
  let current: CurrentKeyPackage | null = null;
  if (reference !== null) {
    const record = sorted.find(
      (one) => one.keyPackageRefHex === reference && (eventId === null || one.keyPackageEventId === eventId),
    );
    current = {
      identifier: eventId ?? record?.keyPackageEventId ?? reference,
      publishedAt: record?.publishedAt ?? null,
      bytes: record?.keyPackageBytes ?? null,
    };
  }
  const seen = new Set<string>();
  const others = sorted.filter((one) => {
    if (!one.relay || one.keyPackageRefHex === reference || one.keyPackageEventId === eventId) return false;
    if (seen.has(one.keyPackageEventId)) return false;
    seen.add(one.keyPackageEventId);
    return true;
  });
  return { current, others };
}

/** "0123abcd…89ef01" */
export function shortHex(hex: string): string {
  const capped = hex.slice(0, 64);
  return capped.length > 14 ? `${capped.slice(0, 8)}…${capped.slice(-6)}` : capped;
}

/** The relays a publication was found on, four at most. */
export const shownRelays = (relays: readonly string[]): string =>
  relays
    .slice(0, 4)
    .map(shownRelay)
    .filter((relay) => relay !== null)
    .join(", ");

/** A time that a relay says: anything can be published, so only what a date can be is used. */
export function relayTime(seconds: number): Date | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const date = new Date(Math.min(seconds, 8.64e12) * 1000);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "3 days ago", as a relative time named by the language. */
export function relativeText(date: Date, now: Date, locale: string): string {
  const seconds = Math.round((date.getTime() - now.getTime()) / 1000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", 7],
    ["week", 4.35],
    ["month", 12],
    ["year", Number.POSITIVE_INFINITY],
  ];
  let value = seconds;
  for (const [unit, size] of steps) {
    if (Math.abs(value) < size) return format.format(Math.round(value), unit);
    value /= size;
  }
  return format.format(Math.round(value), "year");
}

// Notifications: the device's choices, for every account on it

export type PreviewMode = "senderAndMessage" | "senderOnly" | "generic";
export const previewModes: PreviewMode[] = ["senderAndMessage", "senderOnly", "generic"];
export const previewModeKey = "notifications.previewMode";
export const mentionsKey = "notifications.mentionsBreakThroughMute";

/** Nothing is revealed until the user asks for more. */
export function previewMode(storage: Pick<SessionStorage, "getItem"> = deviceStorage()): PreviewMode {
  const stored = storage.getItem(previewModeKey);
  return previewModes.find((mode) => mode === stored) ?? "generic";
}

/** On when nothing was chosen. */
export function mentionsBreakThroughMute(storage: Pick<SessionStorage, "getItem"> = deviceStorage()): boolean {
  const stored = storage.getItem(mentionsKey);
  return stored === null ? true : stored === "true";
}

/** What a notification says in each mode, with the words the notifications use. */
export function previewExample(mode: PreviewMode, t: Translate): string {
  const sender = t("systemSettings.example-sender");
  if (mode === "senderAndMessage") {
    return t("systemSettings.example-senderAndMessage", { sender, message: t("systemSettings.example-message") });
  }
  if (mode === "senderOnly") return t("systemSettings.example-senderOnly", { sender });
  return t("systemSettings.example-generic");
}

// Data usage

export const mediaTypes: MediaAutoDownloadType[] = ["image", "audio", "video", "document"];
export const downloadLevels: MediaAutoDownloadLevel[] = ["never", "wifiOnly", "wifiAndCellular"];

/** The back end's defaults (`Matrix::default` in src-tauri/src/media/read/auto_download.rs): the reset is offered only away from them. */
export const defaultLevels: MediaAutoDownloadLevels = {
  image: "wifiAndCellular",
  audio: "wifiAndCellular",
  video: "wifiOnly",
  document: "wifiOnly",
};

export const isDefaultLevels = (levels: MediaAutoDownloadLevels) =>
  mediaTypes.every((type) => levels[type] === defaultLevels[type]);

// Storage

/** MDK accepts 1 to 256 a page. */
export const pageLimit = 50;

export type MigrationNotice =
  | { kind: "moving"; remainingBytes: number }
  | { kind: "paused"; neededBytes: number }
  | { kind: "compacting" };

export interface StorageUsage {
  attachmentBytes: number;
  attachmentCount: number;
  /** The database's live data, without its free pages or the attachments still inside it. */
  chatDataBytes: number;
  unusedDatabaseBytes: number;
  cacheBytes: number;
  migration: MigrationNotice | null;
}

const difference = (a: number, b: number) => Math.max(0, a - b);

export function storageUsage(usage: AttachmentStorageUsage): StorageUsage {
  return {
    attachmentBytes: usage.mediaBytes + usage.legacyBytes,
    attachmentCount: usage.attachmentCount,
    chatDataBytes: difference(difference(usage.databaseBytes, usage.databaseFreeBytes), usage.legacyBytes),
    unusedDatabaseBytes: usage.databaseFreeBytes,
    cacheBytes: usage.cacheBytes,
    migration: migrationNotice(usage.migration, usage.migrationBytes),
  };
}

export function migrationNotice(state: AttachmentMigrationState, bytes: number): MigrationNotice | null {
  switch (state) {
    case "running":
      return { kind: "moving", remainingBytes: bytes };
    case "paused":
      return { kind: "paused", neededBytes: bytes };
    case "compacting":
      return { kind: "compacting" };
    default:
      return null;
  }
}

/**
 * Usage has no subscription, so it is read again while it can change by itself. MDK moves a batch, or looks for room again,
 * every 15 seconds; making the database smaller ends within a second or so.
 */
export function usageRefreshDelay(notice: MigrationNotice | null): number | null {
  if (notice === null) return null;
  return notice.kind === "compacting" ? 2_000 : 15_000;
}

export type RemovalAge = "oneWeek" | "oneMonth" | "threeMonths" | "sixMonths" | "oneYear";
export const removalAges: RemovalAge[] = ["oneWeek", "oneMonth", "threeMonths", "sixMonths", "oneYear"];

/** The start of the day the question names, so that nothing received on that day goes. */
export function cutoffDate(age: RemovalAge, now: Date): Date {
  const date = new Date(now);
  if (age === "oneWeek") date.setDate(date.getDate() - 7);
  else if (age === "oneYear") date.setFullYear(date.getFullYear() - 1);
  else date.setMonth(date.getMonth() - { oneMonth: 1, threeMonths: 3, sixMonths: 6 }[age]);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** Unix seconds: MDK removes what came strictly before. */
export const receivedBefore = (date: Date) => Math.max(0, Math.floor(date.getTime() / 1000));

export const keepOptions: AttachmentKeepMedia[] = ["forever", "oneYear", "sixMonths", "thirtyDays"];
const keepDays: Record<AttachmentKeepMedia, number | null> = {
  forever: null,
  oneYear: 365,
  sixMonths: 183,
  thirtyDays: 30,
};

/** Only a shorter time removes anything, so only that asks first. */
export function keepNeedsConfirmation(current: AttachmentKeepMedia, next: AttachmentKeepMedia): boolean {
  const nextDays = keepDays[next];
  if (nextDays === null) return false;
  const currentDays = keepDays[current];
  return currentDays === null || currentDays > nextDays;
}

/** Said once MDK has removed them. A longer time says nothing unless it removed something. */
export function keepResult(removed: number, confirmed: boolean, t: Translate): string | null {
  if (removed > 0) return t("systemSettings.removed", { count: removed });
  return confirmed ? t("systemSettings.none-old-enough") : null;
}

/** The same across pages and removals: the message and the place in it. */
export const attachmentId = ({ groupIdHex, target }: RetainedAttachmentSummary) =>
  [groupIdHex, target.messageIdHex, target.sourceMessageIdHex, target.attachmentIndex].join(":");

const kindText: Record<string, MessageKey> = {
  image: "systemSettings.kind-image",
  video: "systemSettings.kind-video",
  audio: "systemSettings.kind-audio",
};

/** File names come from others: what is blank is called by its kind. */
export function attachmentTitle({ fileName, mediaType }: RetainedAttachmentSummary, t: Translate): string {
  const name = plainLine(fileName, 255);
  if (name !== null) return name;
  return t(kindText[kindOf(mediaType, fileName)] ?? "systemSettings.kind-other");
}

/** Pages, the largest first. Cursors are never kept, and every removal starts the list over. */
export interface Pages<Item, Cursor> {
  items: Item[];
  cursor: Cursor | null;
  /** Counts every page, an empty one too, so that a row asking for more can ask again. */
  pageCount: number;
}

export const emptyPages = <Item, Cursor>(): Pages<Item, Cursor> => ({ items: [], cursor: null, pageCount: 0 });
export const hasMore = ({ pageCount, cursor }: Pages<unknown, unknown>) => pageCount === 0 || cursor !== null;

export function appendPage<Item, Cursor>(
  pages: Pages<Item, Cursor>,
  page: readonly Item[],
  next: Cursor | null,
  id: (item: Item) => string,
): Pages<Item, Cursor> {
  const known = new Set(pages.items.map(id));
  const fresh = page.filter((item) => {
    const key = id(item);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  return { items: [...pages.items, ...fresh], cursor: next, pageCount: pages.pageCount + 1 };
}

// Diagnostics

const exporterKey = (status: DiagnosticsExporterStatus): MessageKey => `systemSettings.exporter-${status}`;

export const exporterSummary = (status: UsageDiagnosticsStatus, t: Translate) =>
  t("systemSettings.exporter-summary", {
    usage: t(exporterKey(status.productAnalytics)),
    diagnostics: t(exporterKey(status.telemetry)),
  });

const sharingUnavailable = (status: DiagnosticsExporterStatus) =>
  status === "unconfigured" || status === "unsupportedBuild" || status === "configurationRejected";

/** Said under the switch while it is on and this build cannot share. */
export function unavailableSharing(status: UsageDiagnosticsStatus): MessageKey | null {
  const analytics = sharingUnavailable(status.productAnalytics);
  const telemetry = sharingUnavailable(status.telemetry);
  if (analytics && telemetry) return "systemSettings.usage-unavailable";
  if (analytics) return "systemSettings.analytics-unavailable";
  if (telemetry) return "systemSettings.telemetry-unavailable";
  return null;
}

/** Why the question is asked again. */
export function consentExplanation(settings: UsageDiagnosticsSettings): MessageKey | null {
  if (settings.decision !== "acceptanceRequired") return null;
  if (settings.previouslyEnabled && settings.policyRevision === "") return "systemSettings.previously-shared";
  if (settings.policyRevision !== "") return "systemSettings.scope-changed";
  return null;
}

// Developer tools

const developerKey = (accountRef: string) => `developer.enabled.${accountRef}`;

/** For one profile on this device. */
export function developerMode(accountRef: string | null, storage: Pick<SessionStorage, "getItem"> = deviceStorage()) {
  return accountRef !== null && storage.getItem(developerKey(accountRef)) === "true";
}

export function setDeveloperMode(accountRef: string, enabled: boolean, storage: SessionStorage = deviceStorage()) {
  if (enabled) storage.setItem(developerKey(accountRef), "true");
  else storage.removeItem(developerKey(accountRef));
}
