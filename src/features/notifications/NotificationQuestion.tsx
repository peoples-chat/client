// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/NotificationCoordinator.swift (enableNotificationsByDefault),
// asked at another moment: see ./question.ts.
import { useEffect } from "react";
import { useSession } from "../../app/context";
import { useBackend } from "../../backend/context";
import { onSharedOrSent, settleNotificationQuestion } from "./question";

/**
 * Asks for the active account when it shares an invite or sends a message for the first time, if it is new here: the
 * system's question on a phone through the notify plugin, or the push plugin in a build with push (`askToNotify`). The
 * settings keep their own switch. Draws nothing.
 */
export function NotificationQuestion() {
  const { commands } = useBackend();
  const { accounts, activeAccountRef } = useSession();
  const active = accounts.find(
    ({ accountRef, accountIdHex }) => accountRef === activeAccountRef || accountIdHex === activeAccountRef,
  );
  const accountRef = active?.accountRef ?? null;
  const accountIdHex = active?.accountIdHex ?? null;
  useEffect(() => {
    if (accountRef === null || accountIdHex === null) return;
    return onSharedOrSent(() => {
      if (settleNotificationQuestion(accountIdHex)) commands.askToNotify(accountRef).catch(() => {});
    });
  }, [commands, accountRef, accountIdHex]);
  return null;
}
