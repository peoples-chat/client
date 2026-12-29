// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/RelaysViewModel.swift (RelayEndpointPreflight),
// KeyPackagesPresentation.swift, KeyPackagesView.swift (formatting), ManageStoragePresentation.swift,
// DeviceDiagnosticsConsent.swift, NotificationPreviewModeLabels.swift, whitenoise-ios/Shared/NotificationPreviewStore.swift,
// MutedChatMentionsStore.swift, whitenoise-ios/whitenoise-iosTests/RelaySettingsTests.swift and
// whitenoise-ios/Shared/AppContainerConfig.swift (RelayURL: what an address may be)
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
  MediaServer,
  RelayEndpointClassification,
  RelayLiveness,
  RetainedAttachmentSummary,
  UsageDiagnosticsStatus,
} from "../../../backend/backend";
import type { MessageKey, Translate } from "../../../i18n";
import { kindOf } from "../../media/rules";
import { enteredRelay } from "../../onboarding/relays/address";
import { plainLine } from "../../onboarding/setup/presentation";

// Relays

export type RelayTarget = "nip65" | "inbox";
export const relayTargets: RelayTarget[] = ["nip65", "inbox"];

/**
 * The address as it is compared before the back end classifies it, as iOS's `RelaySettings.normalizedRelayURL` has it
 * (RelaySettingsTests.swift): `wss` only, a public host, no user, at most 2,048 bytes, without its fragment. `null` for
 * anything else, which the back end would refuse in any case.
 */
export const normalizedRelayUrl = (text: string): string | null => enteredRelay(text);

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

/**
 * A relay as s-m-relays names it: its host, and its path if it has one. Only `wss://` goes, which every relay the app
 * adds has; any other scheme stays, so that an unusual address does not pass for an ordinary one.
 */
export function relayName(relay: string): string {
  const shown = shownRelay(relay) ?? "";
  return /^wss:\/\/./i.test(shown) ? shown.slice("wss://".length).replace(/\/+$/, "") : shown;
}

/** A server of "Other servers" (m-relays) by its host, as the board writes "media.peoples.chat". */
export function serverHost(url: string): string {
  const shown = shownRelay(url) ?? "";
  return URL.canParse(shown) ? new URL(shown).host : shown;
}

/** What a media server is for, in the order of the deployment's fields. */
export function mediaUses(server: MediaServer): MessageKey[] {
  const uses: MessageKey[] = [];
  if (server.chatMedia) uses.push("systemSettings.media-chat-files");
  if (server.groupPictures) uses.push("systemSettings.media-group-pictures");
  if (server.profilePictures) uses.push("systemSettings.media-profile-pictures");
  return uses;
}

/** What s-m-relays says of a relay's connection. Nothing before the app has tried it in this run. */
export type RelayState = "connected" | "unreachable" | "connecting" | null;

/** As MDK spells a relay's address in its liveness rows (relay_liveness.rs): trimmed, lower case, no trailing slash. */
const livenessKey = (relay: string) => relay.trim().replace(/\/+$/, "").toLowerCase();

export function relayState(relay: string, liveness: readonly RelayLiveness[]): RelayState {
  const key = livenessKey(relay);
  const row = liveness.find((one) => livenessKey(one.url) === key);
  switch (row?.status) {
    case "connected":
      return "connected";
    case "offline":
      return "unreachable";
    case "connecting":
      return "connecting";
    default:
      return null;
  }
}

/** The card of s-m-relays-warning: which lists the account has not published, or nothing when both are. */
export function unpublishedCard(missing: readonly RelayTarget[]): RelayTarget | "both" | null {
  const nip65 = missing.includes("nip65");
  const inbox = missing.includes("inbox");
  if (nip65 && inbox) return "both";
  return nip65 ? "nip65" : inbox ? "inbox" : null;
}

/**
 * What "Publish again" publishes for a list: what the account has in it, or the app's recommended relays for it when it
 * has none, as sign-in proposes them (`defaultRelayLists`).
 */
export const republished = (relays: readonly string[], recommended: readonly string[]): string[] =>
  relays.length > 0 ? [...relays] : [...recommended];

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
// The choices themselves are the back end's (`notificationPreferences`), in the file the notifications read.

/** What a notification says in each mode, with the words the notifications use. */
export function previewExample(mode: PreviewMode, t: Translate): string {
  const sender = t("systemSettings.example-sender");
  if (mode === "senderAndMessage") {
    return t("systemSettings.example-senderAndMessage", { sender, message: t("systemSettings.example-message") });
  }
  if (mode === "senderOnly") return t("systemSettings.example-senderOnly", { sender });
  return t("systemSettings.example-generic");
}

/**
 * d-settings (2.1.8): "Hide message text in notifications" is the preview mode seen as one switch, on unless notifications
 * show the message. Turning it on keeps the sender's name ("Name only"); "No name or message" also counts as on, and is
 * chosen on the Notifications page.
 */
export const hidesMessageText = (mode: PreviewMode) => mode !== "senderAndMessage";
export const previewModeFor = (hide: boolean): PreviewMode => (hide ? "senderOnly" : "senderAndMessage");

// Data usage

export const mediaTypes: MediaAutoDownloadType[] = ["image", "audio", "video", "document"];
export const downloadLevels: MediaAutoDownloadLevel[] = ["never", "wifiOnly", "wifiAndCellular"];

/** The back end's defaults (`Matrix::default` in core/crates/domain/src/media/read/auto_download.rs): the reset is offered only away from them. */
export const defaultLevels: MediaAutoDownloadLevels = {
  image: "wifiAndCellular",
  audio: "wifiAndCellular",
  video: "wifiOnly",
  document: "wifiOnly",
};

export const isDefaultLevels = (levels: MediaAutoDownloadLevels) =>
  mediaTypes.every((type) => levels[type] === defaultLevels[type]);

/**
 * The one chooser of s-m-download-media (5.4.q) over White Noise's per-type levels: Automatic is the defaults, the others
 * set every type alike. A computer has no mobile data to tell from Wi-Fi, so it is not offered On Wi-Fi.
 */
export type DownloadPreset = "automatic" | "wifi" | "always" | "never";
export const downloadPresets: DownloadPreset[] = ["automatic", "wifi", "always", "never"];
export const computerPresets: DownloadPreset[] = ["automatic", "always", "never"];

const everyType = (level: MediaAutoDownloadLevel): MediaAutoDownloadLevels => ({
  image: level,
  audio: level,
  video: level,
  document: level,
});

export const presetLevels: Record<DownloadPreset, MediaAutoDownloadLevels> = {
  automatic: defaultLevels,
  wifi: everyType("wifiOnly"),
  always: everyType("wifiAndCellular"),
  never: everyType("never"),
};

/** The choice the levels are, or `null` when they were chosen by type. */
export function presetOf(levels: MediaAutoDownloadLevels): DownloadPreset | null {
  return downloadPresets.find((preset) => mediaTypes.every((type) => levels[type] === presetLevels[preset][type])) ?? null;
}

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
