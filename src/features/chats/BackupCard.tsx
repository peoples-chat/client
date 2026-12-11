// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise does not offer a backup on its chat list; its export is in Settings
// (whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift). The chat list's card "Back up your profile" (#410, UI spec
// U8; board 7.9.2): after the profile's first real chat (one besides the note to self with a message in it), once more a
// week later, then only in Profile. Never once the profile is backed up, and never for a key this device does not hold.
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { followChatList } from "../../backend/chatList";
import { unfilteredQuery } from "../../backend/chatListQuery";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import {
  backupCardDue,
  markOffered,
  markRealChat,
  OFFER_AGAIN_AFTER_MS,
  useBackup,
} from "../settings/account/backup";
import { keysPageId, openSettingsPage, profilePageId } from "../settings/account/pageIds";
import type { ChatScope } from "./scope";
import { useNotesToSelfKnown } from "./useNoteToSelf";
import "./backup.css";

/** The newest chats are where a first message is: enough rows to look past a note and a few empty invitations. */
const LOOKED_AT = 12;
const DAY_MS = 24 * 60 * 60 * 1000;
const lookedAtViews = (["chats", "archived"] as const).map((view) => unfilteredQuery(view));

/** Records the profile's first real chat once it is seen. Follows the list only while it is not recorded yet. */
function useFirstRealChat(scope: ChatScope, known: boolean) {
  const backend = useBackend();
  const [rows, setRows] = useState<{ scopeId: string; rows: PresentedChatRow[] } | null>(null);

  useEffect(() => {
    if (known) return;
    let seen: readonly PresentedChatRow[][] = lookedAtViews.map(() => []);
    const windows = lookedAtViews.map((query, index) =>
      followChatList(
        backend,
        scope.scopeId,
        query,
        {
          onChange({ rows: now }) {
            seen = seen.map((before, place) => (place === index ? now : before));
            setRows({ scopeId: scope.scopeId, rows: seen.flat() });
          },
        },
        LOOKED_AT,
      ),
    );
    return () => {
      for (const window of windows) window.stop();
    };
  }, [backend, scope.scopeId, known]);

  const current = !known && rows?.scopeId === scope.scopeId ? rows.rows : [];
  const withMessages = current.filter(({ row }) => row.lastMessage !== null);
  const { notes, settled } = useNotesToSelfKnown(withMessages);
  const real = settled && withMessages.some(({ row }) => !notes.has(row.groupIdHex));

  useEffect(() => {
    if (real) markRealChat(scope.accountIdHex);
  }, [real, scope.accountIdHex]);
}

/**
 * Whether this device holds the profile's key, so that it can be backed up here. Asked only once the card would
 * otherwise be due: the list does not read the accounts for nothing.
 */
function useHoldsKey(accountIdHex: string, ask: boolean): boolean {
  const { commands } = useBackend();
  const [holds, setHolds] = useState<{ accountIdHex: string; holds: boolean } | null>(null);
  const known = holds?.accountIdHex === accountIdHex;
  useEffect(() => {
    if (!ask || known) return;
    let current = true;
    commands.listAccounts().then(
      (answer) => {
        if (!current || answer.status !== "ok") return;
        const account = answer.data.accounts.find((it) => it.accountIdHex === accountIdHex);
        setHolds({ accountIdHex, holds: account?.localSigning === true });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, accountIdHex, ask, known]);
  return known && holds.holds;
}

/** Whether the card is due for the list of `scope`, and what its buttons do. */
export function useBackupCard(scope: ChatScope) {
  const { navigation } = useApp();
  const record = useBackup(scope.accountIdHex);
  useFirstRealChat(scope, record.realChatAt !== undefined || record.backedUp !== undefined);
  const [now, setNow] = useState(() => Date.now());
  // The card being shown stays until it is put away, though showing it counts as an offer.
  const counted = useRef(false);
  const [shownAt, setShownAt] = useState<number | null>(null);
  const [closed, setClosed] = useState(false);
  const offers = (record.offered ?? []).filter((at) => at !== shownAt);
  const wanted = !closed && backupCardDue({ ...record, offered: offers }, now);
  const due = useHoldsKey(scope.accountIdHex, wanted) && wanted;
  // A list that stays open (a computer) offers it again when the week is over.
  const again = offers.length === 1 && offers[0] !== undefined ? offers[0] + OFFER_AGAIN_AFTER_MS : null;
  useEffect(() => {
    if (again === null || again <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(again - now, DAY_MS));
    return () => clearTimeout(timer);
  }, [again, now]);
  return {
    due,
    /** The card is on the screen: it counts as one of its two offers, once however often this is called. */
    shown() {
      if (counted.current) return;
      counted.current = true;
      const at = Date.now();
      setShownAt(at);
      markOffered(scope.accountIdHex, at);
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
