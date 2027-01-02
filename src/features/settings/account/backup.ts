// SPDX-License-Identifier: AGPL-3.0-only
// White Noise keeps no record of a backup: its export (whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift,
// EncryptedNsecExportSheet.swift) forgets what it did. What this device knows of a profile's backup (#410, UI spec U8)
// is the core's (identity/backup.rs): the page shows it, and tells the core when the protected copy was saved or shown.
import { useEffect, useState } from "react";
import type { BackupWay, Commands, ProfileBackup } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import type { Translate } from "../../../i18n";

/** The protected copy was saved as a file or shown as a code. Nothing to say when the core could not keep it. */
export function markBackedUp(commands: Pick<Commands, "markProfileBackedUp">, accountIdHex: string, way: BackupWay) {
  commands.markProfileBackedUp(accountIdHex, way).catch(() => {});
}

/** What the row and the page say of the backup: none yet, or when and how it was made. */
export function backupText({ backedUp }: ProfileBackup, t: Translate, locale: string): string {
  if (backedUp === null) return t("accountSettings.backup-none");
  const day = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }).format(backedUp.atMs);
  return t(backedUp.way === "file" ? "accountSettings.backup-file" : "accountSettings.backup-code", { day });
}

/** The profile's backup, asked again whenever the core says it changed; `null` until the core answered. */
export function useBackup(accountIdHex: string | null): ProfileBackup | null {
  const { commands } = useBackend();
  const [known, setKnown] = useState<{ accountIdHex: string; backup: ProfileBackup } | null>(null);
  const [asked, setAsked] = useState(0);
  useBackendEvent("profileBackupChanged", (changed) => {
    if (changed.accountIdHex.toLowerCase() === accountIdHex?.toLowerCase()) setAsked((count) => count + 1);
  });
  useEffect(() => {
    if (accountIdHex === null) return;
    let current = true;
    commands.profileBackup(accountIdHex).then(
      (backup) => {
        if (current) setKnown({ accountIdHex, backup });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, accountIdHex, asked]);
  return known !== null && known.accountIdHex === accountIdHex ? known.backup : null;
}
