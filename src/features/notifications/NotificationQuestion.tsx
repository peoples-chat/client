// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (enableNotificationsByDefault),
// asked at another moment: see ./question.ts.
import { useEffect, useState } from "react";
import { useApp, useSession } from "../../app/context";
import { useBackend } from "../../backend/context";
import { InviteSent } from "./InviteSent";
import {
  notificationQuestionOwed,
  onSharedOrSent,
  settleInviteSent,
  settleNotificationQuestion,
} from "./question";

/**
 * Asks for the active account when it shares an invite or sends a message for the first time, if it is new here: the
 * system's question on a phone through the notify plugin, or the push plugin in a build with push (`askToNotify`). The
 * settings keep their own switch. A new account's first shared invite ends on "Invite sent" (#409), which says why before
 * "Go to my chats" asks; a first message asks at once.
 */
export function NotificationQuestion() {
  const { commands } = useBackend();
  const { navigation } = useApp();
  const { accounts, activeAccountRef } = useSession();
  const active = accounts.find(
    ({ accountRef, accountIdHex }) => accountRef === activeAccountRef || accountIdHex === activeAccountRef,
  );
  const accountRef = active?.accountRef ?? null;
  const accountIdHex = active?.accountIdHex ?? null;
  /** "Invite sent" is shown for this account; `asks`: the question comes after it. */
  const [sent, setSent] = useState<{ accountIdHex: string; asks: boolean } | null>(null);

  useEffect(() => {
    if (accountRef === null || accountIdHex === null) return;
    return onSharedOrSent((what) => {
      if (what === "invite" && settleInviteSent(accountIdHex)) {
        setSent({ accountIdHex, asks: notificationQuestionOwed(accountIdHex) });
        return;
      }
      if (settleNotificationQuestion(accountIdHex)) commands.askToNotify(accountRef).catch(() => {});
    });
  }, [commands, accountRef, accountIdHex]);

  if (sent === null || sent.accountIdHex !== accountIdHex || accountRef === null) return null;
  return (
    <InviteSent
      asks={sent.asks}
      onDone={() => {
        setSent(null);
        navigation.showSection("chats");
        if (settleNotificationQuestion(sent.accountIdHex)) commands.askToNotify(accountRef).catch(() => {});
      }}
    />
  );
}
