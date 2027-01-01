// SPDX-License-Identifier: AGPL-3.0-only
// White Noise keeps no record of a backup: its export (whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift,
// EncryptedNsecExportSheet.swift) forgets what it did. What this device knows of a profile's backup (#410, UI spec U8): when
// the protected copy was last saved as a file or shown as a code, when the profile's first real chat was seen, and when
// the chat list offered the backup. Kept per profile (`accountIdHex`), on this device only, over a restart.
import { useSyncExternalStore } from "react";
import { deviceStorage, type SessionStorage } from "../../../app/deviceStorage";
import type { Translate } from "../../../i18n";

export const backupKey = "profile.backup";

export type BackupWay = "file" | "code";

export interface BackupRecord {
  /** The last backup: how, and when (milliseconds). */
  backedUp?: { way: BackupWay; at: number };
  /** When a chat other than the note to self first had a message in it. */
  realChatAt?: number;
  /** When the chat list showed the card, in order. */
  offered?: number[];
}

/** The card is offered again this long after it was first shown. */
export const OFFER_AGAIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** After that, only the row in Profile offers it. */
const OFFERS = 2;

const listeners = new Set<() => void>();
/** Changes with every write, so that a row shows a backup made on another page. */
let version = 0;

function all(storage: SessionStorage): Record<string, BackupRecord> {
  try {
    const value: unknown = JSON.parse(storage.getItem(backupKey) ?? "{}");
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, BackupRecord>)
      : {};
  } catch {
    return {};
  }
}

const asTime = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** What is known of the profile's backup; anything that does not read as a record is left out. */
export function backupOf(accountIdHex: string, storage: SessionStorage = deviceStorage()): BackupRecord {
  const stored: unknown = all(storage)[accountIdHex];
  if (stored === null || typeof stored !== "object") return {};
  const { backedUp, realChatAt, offered } = stored as Record<string, unknown>;
  const record: BackupRecord = {};
  if (backedUp !== null && typeof backedUp === "object") {
    const { way, at } = backedUp as Record<string, unknown>;
    const time = asTime(at);
    if ((way === "file" || way === "code") && time !== undefined) record.backedUp = { way, at: time };
  }
  const real = asTime(realChatAt);
  if (real !== undefined) record.realChatAt = real;
  if (Array.isArray(offered)) record.offered = offered.flatMap((at) => asTime(at) ?? []);
  return record;
}

function update(accountIdHex: string, change: (record: BackupRecord) => BackupRecord, storage: SessionStorage) {
  const records = all(storage);
  records[accountIdHex] = change(backupOf(accountIdHex, storage));
  storage.setItem(backupKey, JSON.stringify(records));
  version += 1;
  for (const listener of listeners) listener();
}

/** The protected copy was saved as a file or shown as a code. */
export function markBackedUp(accountIdHex: string, way: BackupWay, at = Date.now(), storage = deviceStorage()) {
  update(accountIdHex, (record) => ({ ...record, backedUp: { way, at } }), storage);
}

/** The profile's first real chat was seen; a later one changes nothing. */
export function markRealChat(accountIdHex: string, at = Date.now(), storage = deviceStorage()) {
  if (backupOf(accountIdHex, storage).realChatAt !== undefined) return;
  update(accountIdHex, (record) => ({ ...record, realChatAt: at }), storage);
}

/** The chat list showed the card. */
export function markOffered(accountIdHex: string, at = Date.now(), storage = deviceStorage()) {
  update(accountIdHex, (record) => ({ ...record, offered: [...(record.offered ?? []), at] }), storage);
}

/** The profile left this device: nothing of its backup stays. */
export function forgetBackup(accountIdHex: string, storage: SessionStorage = deviceStorage()) {
  const records = all(storage);
  if (!(accountIdHex in records)) return;
  delete records[accountIdHex];
  storage.setItem(backupKey, JSON.stringify(records));
  version += 1;
  for (const listener of listeners) listener();
}

/**
 * Whether the chat list offers the backup at `now`: never once there is one, nor before the first real chat; then once,
 * and once more a week after that; after that only the row in Profile does.
 */
export function backupCardDue(record: BackupRecord, now: number): boolean {
  if (record.backedUp !== undefined || record.realChatAt === undefined) return false;
  const offered = record.offered ?? [];
  if (offered.length >= OFFERS) return false;
  const first = offered[0];
  return first === undefined || now - first >= OFFER_AGAIN_AFTER_MS;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** What the row and the page say of the backup: none yet, or when and how it was made. */
export function backupText(record: BackupRecord, t: Translate, locale: string): string {
  const { backedUp } = record;
  if (backedUp === undefined) return t("accountSettings.backup-none");
  const day = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }).format(backedUp.at);
  return t(backedUp.way === "file" ? "accountSettings.backup-file" : "accountSettings.backup-code", { day });
}

/** The profile's backup, read again whenever this device records something of it. */
export function useBackup(accountIdHex: string | null): BackupRecord {
  useSyncExternalStore(subscribe, () => version);
  return accountIdHex === null ? {} : backupOf(accountIdHex);
}
