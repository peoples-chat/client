// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Safety/HistoryNoticesViewModel.swift,
// Views/HistoryNoticeViews.swift (AccountHistoryNoticesView) and whitenoise-ios/whitenoise-ios/Core/HistoryNotices.swift
// (HistoryNoticeStore, HistoryNoticeBanner)
// "History may be incomplete", about the account as a whole, under the chat list's header. MDK keeps them: until the user
// dismisses one, the account's place on the relays does not move on. Nothing here dismisses one for the user, and no id is
// kept: it changes whenever MDK tries again.
import { useEffect, useState } from "react";
import { useApp } from "../../app/context";
import type { AccountRecoveryStatus, HistoryNotice } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";
import { presentError, t as translate, useT } from "../../i18n";
import { Button, Icon, toasts } from "../../ui";
import { openSettingsPage, syncStatusPageId } from "../settings/account/pageIds";
import { accountNotices, historyMessage } from "./rules";
import "./safety.css";

/** The account's notices, as MDK says them. When a read fails the last ones stay: that is no sign they went. */
export function useHistoryNotices(scopeId: string) {
  const backend = useBackend();
  const { commands } = backend;
  const [notices, setNotices] = useState<readonly HistoryNotice[]>([]);
  const [dismissing, setDismissing] = useState<ReadonlySet<string>>(new Set());

  useEffect(
    () =>
      followSubscription<AccountRecoveryStatus>(backend, (channel) => commands.openRecoveryStatus(scopeId, channel), {
        onSnapshot: ({ notices: now }) => setNotices(now),
        onUpdate: ({ notices: now }) => setNotices(now),
      }),
    [backend, commands, scopeId],
  );

  /** False when an id was no longer current: what is current is read again. */
  const dismiss = async (noticeId: string): Promise<boolean> => {
    if (dismissing.has(noticeId)) return false;
    setDismissing((before) => new Set(before).add(noticeId));
    let dismissed = false;
    try {
      dismissed = await unwrap(commands.dismissHistoryNotice(scopeId, noticeId));
    } catch (error) {
      toasts.error(presentError(translate("safety.history-dismiss-failed"), error));
    }
    try {
      setNotices(await unwrap(commands.historyNotices(scopeId)));
    } catch {
      // The subscription says it.
    }
    setDismissing((before) => {
      const after = new Set(before);
      after.delete(noticeId);
      return after;
    });
    return dismissed;
  };

  return { notices, dismissing, dismiss };
}

/** One notice with its Dismiss; `count`, when there are more, how many there are with it. */
export function HistoryNoticeBanner({
  message,
  dismissing,
  onDismiss,
  count = 1,
  onOpen,
}: {
  message: string;
  dismissing: boolean;
  onDismiss: () => void;
  count?: number;
  /** The card opens the page about it (#424: Sync status). */
  onOpen?: () => void;
}) {
  const t = useT();
  const text = (
    <>
      <p className="history-notice-title">
        {t("safety.history-title")}
        {count > 1 && (
          <span className="history-notice-count" data-testid="history-count">
            {t("safety.history-count", { count })}
          </span>
        )}
      </p>
      <p>{message}</p>
    </>
  );
  return (
    <div className="history-notice" data-testid="history-notice">
      <Icon name="message" size={22} />
      {onOpen ? (
        <button type="button" className="history-notice-text history-notice-open" data-testid="history-open" onClick={onOpen}>
          {text}
        </button>
      ) : (
        <div className="history-notice-text">{text}</div>
      )}
      <Button size="compact" emphasis="text" disabled={dismissing} data-testid="history-dismiss" onClick={onDismiss}>
        {t("safety.dismiss")}
      </Button>
    </div>
  );
}

/**
 * The notices about the account as a whole, as one card (#409): the first, with how many there are. Dismiss dismisses that
 * one, as White Noise dismisses each, and the next takes its place; the card itself opens Sync status, which lists them all
 * (#424, UI spec U35). Those of a group belong to it. Nothing when there are none.
 */
export function AccountHistoryNotices({ history }: { history: ReturnType<typeof useHistoryNotices> }) {
  const t = useT();
  const { navigation } = useApp();
  const { notices, dismissing, dismiss } = history;
  const shown = accountNotices(notices);
  const [first] = shown;
  if (!first) return null;
  return (
    <section className="history-notices" aria-label={t("safety.history-notices")} data-testid="history-notices">
      <HistoryNoticeBanner
        key={first.noticeId}
        message={historyMessage(first.cause, t)}
        count={shown.length}
        dismissing={dismissing.has(first.noticeId)}
        onDismiss={() => void dismiss(first.noticeId)}
        onOpen={() => openSettingsPage(navigation, syncStatusPageId)}
      />
    </section>
  );
}
