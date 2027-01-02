// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise does not offer a backup on its chat list; its export is in Settings
// (whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift). The chat list's card "Back up your profile" (#410, UI spec
// U8; board 7.9.2): after the profile's first real chat (one besides the note to self with a message in it), once more a
// week later, then only in Profile. Never once the profile is backed up, and never for a key this device does not hold.
// When is the core's (identity/backup.rs, chats/list/real_chat.rs).
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { BackupCard as Card } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import { useBackup } from "../settings/account/backup";
import { keysPageId, openSettingsPage, profilePageId } from "../settings/account/pageIds";
import type { ChatScope } from "./scope";
import "./backup.css";

/** A list that stays open asks again at least this often, so a clock that jumped is caught up with. */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether the card is due for the list of `scope`, and what its buttons do. The core says when (`backupCard`); it is
 * asked again when it tells of the profile, and when the week it waits is over.
 */
export function useBackupCard(scope: ChatScope) {
  const { navigation } = useApp();
  const { commands } = useBackend();
  const backup = useBackup(scope.accountIdHex);
  const [answer, setAnswer] = useState<{ scopeId: string; card: Card } | null>(null);
  const [asked, setAsked] = useState(0);
  // The card being shown stays until it is put away or the profile is backed up, though showing it counts as an offer.
  const counted = useRef<string | null>(null);
  const [shownIn, setShownIn] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  useBackendEvent("profileBackupChanged", ({ accountIdHex }) => {
    if (accountIdHex.toLowerCase() === scope.accountIdHex.toLowerCase()) setAsked((count) => count + 1);
  });
  useEffect(() => {
    let current = true;
    commands.backupCard(scope.scopeId).then(
      (answered) => {
        if (current && answered.status === "ok") setAnswer({ scopeId: scope.scopeId, card: answered.data });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, scope.scopeId, asked]);

  const card = answer?.scopeId === scope.scopeId ? answer.card : null;
  // A list that stays open (a computer) offers it again when the week is over.
  useEffect(() => {
    const again = card?.againAtMs ?? null;
    if (again === null) return;
    const timer = setTimeout(() => setAsked((count) => count + 1), Math.min(Math.max(again - Date.now(), 0), DAY_MS));
    return () => clearTimeout(timer);
  }, [card]);

  const stays = shownIn === scope.scopeId && backup !== null && backup.backedUp === null;
  return {
    due: !closed && (card?.due === true || stays),
    /** The card is on the screen: it counts as one of its two offers, once however often this is called. */
    shown() {
      if (counted.current === scope.scopeId) return;
      counted.current = scope.scopeId;
      setShownIn(scope.scopeId);
      commands.backupCardShown(scope.scopeId).catch(() => {});
    },
    dismiss: () => setClosed(true),
    backUp() {
      setClosed(true);
      // From the profile, where "Back up your profile" is (#410), not from Advanced's "Profile key and ID" (#415).
      openSettingsPage(navigation, keysPageId, profilePageId);
    },
  };
}

export function BackupCard({ card }: { card: ReturnType<typeof useBackupCard> }) {
  const t = useT();
  // Once, when the card comes on the screen.
  const shown = useRef(card.shown);
  useEffect(() => shown.current(), []);
  return (
    <div className="backup-card" data-testid="backup-card">
      <Icon name="shield" size={22} />
      <div className="backup-card-text">
        <p className="backup-card-title">{t("accountSettings.export-account-key")}</p>
        <p>{t("accountSettings.backup-card-text")}</p>
      </div>
      <div className="backup-card-actions">
        <Button size="compact" emphasis="text" data-testid="backup-card-dismiss" onClick={card.dismiss}>
          {t("accountSettings.backup-card-dismiss")}
        </Button>
        <Button size="compact" emphasis="secondary" data-testid="backup-card-back-up" onClick={card.backUp}>
          {t("accountSettings.backup-card-action")}
        </Button>
      </div>
    </div>
  );
}
