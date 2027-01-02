// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise keeps no record of a backup (whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift).
// What the fake's core knows of each profile's backup, as the core's `identity/backup.rs` keeps it in `backups.json`.
import type { BackupCard, BackupWay, ProfileBackup } from "../backend";

/** One profile's record, in the shape of the core's file. */
export interface FakeBackupRecord {
  backedUp: { way: BackupWay; atMs: number } | null;
  realChatAt: number | null;
  offered: number[];
}

/** Where the records are: in memory at first; the browser build keeps them in the web view's storage. */
export interface FakeBackupFile {
  book: Record<string, FakeBackupRecord>;
}

/** The card is offered again this long after it was first shown (the core's `OFFER_AGAIN_AFTER_MS`). */
export const OFFER_AGAIN_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** After that many offers, only the row in Profile offers it. */
const OFFERS = 2;

const none = (): FakeBackupRecord => ({ backedUp: null, realChatAt: null, offered: [] });

export function memoryBackups(): FakeBackupFile {
  return { book: {} };
}

export const storedBackupsKey = "fake.profileBackups";

/** The records in the web view's storage: they last over a reload, as the core's file does over a restart. */
export function storedBackups(storage: Storage): FakeBackupFile {
  return {
    get book() {
      try {
        const kept: unknown = JSON.parse(storage.getItem(storedBackupsKey) ?? "{}");
        if (typeof kept === "object" && kept !== null && !Array.isArray(kept)) return kept as FakeBackupFile["book"];
      } catch {
        // What cannot be read is nothing.
      }
      return {};
    },
    set book(book: FakeBackupFile["book"]) {
      if (Object.keys(book).length === 0) storage.removeItem(storedBackupsKey);
      else storage.setItem(storedBackupsKey, JSON.stringify(book));
    },
  };
}

const key = (accountIdHex: string) => accountIdHex.trim().toLowerCase();

export function recordOf(file: FakeBackupFile, accountIdHex: string): FakeBackupRecord {
  return { ...none(), ...file.book[key(accountIdHex)] };
}

/** Changes the profile's record; answers whether it changed. */
export function changeRecord(
  file: FakeBackupFile,
  accountIdHex: string,
  change: (record: FakeBackupRecord) => FakeBackupRecord,
): boolean {
  const before = recordOf(file, accountIdHex);
  const after = change(before);
  if (JSON.stringify(after) === JSON.stringify(before)) return false;
  file.book = { ...file.book, [key(accountIdHex)]: after };
  return true;
}

export function forgetRecord(file: FakeBackupFile, accountIdHex: string) {
  const { [key(accountIdHex)]: _gone, ...rest } = file.book;
  file.book = rest;
}

export const backupOf = ({ backedUp }: FakeBackupRecord): ProfileBackup => ({ backedUp });

/** As the core's `BackupRecord::card`. */
export function cardOf(record: FakeBackupRecord, holdsKey: boolean, now: number): BackupCard {
  const nothing: BackupCard = { due: false, againAtMs: null };
  const done = record.offered.length >= OFFERS;
  if (!holdsKey || done || record.backedUp !== null || record.realChatAt === null) return nothing;
  const [first] = record.offered;
  if (first === undefined) return { due: true, againAtMs: null };
  const again = first + OFFER_AGAIN_AFTER_MS;
  return { due: now >= again, againAtMs: now < again ? again : null };
}

const time = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;

/**
 * As the core's `Backups::import`: what 0.1.16 kept in the web view's storage, `{ accountIdHex: { backedUp: { way,
 * at }, realChatAt, offered } }`, for the profiles that have no record yet. What does not read as one is left out.
 */
export function importRecords(file: FakeBackupFile, kept: string) {
  let records: unknown;
  try {
    records = JSON.parse(kept);
  } catch {
    return;
  }
  if (records === null || typeof records !== "object" || Array.isArray(records)) return;
  const book = { ...file.book };
  for (const [account, value] of Object.entries(records)) {
    if (account.trim() === "" || key(account) in book) continue;
    const stored = (value ?? {}) as Record<string, unknown>;
    const backedUp = (stored.backedUp ?? {}) as Record<string, unknown>;
    const way = backedUp.way === "file" || backedUp.way === "code" ? backedUp.way : null;
    const at = time(backedUp.at);
    book[key(account)] = {
      backedUp: way !== null && at !== null ? { way, atMs: at } : null,
      realChatAt: time(stored.realChatAt),
      offered: Array.isArray(stored.offered) ? stored.offered.flatMap((one) => time(one) ?? []) : [],
    };
  }
  file.book = book;
}
