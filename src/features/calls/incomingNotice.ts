// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.7.2 and 1.8.8): on a computer, a call that rings while the window
// is not in front is told by the system's notification, unless the account turned "Notify me about calls" off. A click
// brings the window to the front (src-tauri/src/desktop/shell.rs, `notification_clicked`), where the incoming call
// screen is. The words are board 1.7.2's ("peoples.chat voice call"); the preview mode decides whether it names the
// caller, as it does for a message. The app rings in any case (sounds.ts).
import { useEffect, useRef, useState } from "react";
import type { Backend, NotificationPreviewMode, ShownNotification } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import type { Translate } from "../../i18n";
import { usableName } from "../people/identity";
import { storedNickname } from "../profile/nicknames";
import type { CallInfo } from "./machine";

/** Whose call it is: the account's reference, key and scope. */
export interface CallAccount {
  scopeId: string;
  accountRef: string;
  accountIdHex: string;
}

/**
 * The notification's id: the same as the back end gives the missed-call notification of the call
 * (core/crates/domain/src/notify/calls.rs), which replaces this one where the system can.
 */
export const incomingIdentifier = (accountRef: string, callId: string) => `call:${accountRef}:${callId}`;

/** The notice in the page's words. `name` is null when the preview mode hides who calls. */
export function wordIncoming(
  call: CallInfo,
  accountRef: string,
  previewMode: NotificationPreviewMode,
  name: string | null,
  t: Translate,
): ShownNotification {
  const identifier = incomingIdentifier(accountRef, call.callId);
  if (previewMode === "generic") return { identifier, title: t("app.name"), body: t("calls.incoming-call") };
  return {
    identifier,
    title: name ?? t("notificationText.someone"),
    body: t(call.video ? "calls.kind-video" : "calls.kind-voice"),
  };
}

/** The caller's name: the account's nickname for them, else the name this device knows, without the network. */
async function nameOf(backend: Backend, accountIdHex: string, peer: string): Promise<string | null> {
  const nickname = storedNickname(accountIdHex, peer)?.trim();
  if (nickname) return nickname;
  try {
    const [identity] = await unwrap(backend.commands.cachedIdentities([peer]));
    return usableName(identity?.resolvedName);
  } catch {
    return null;
  }
}

/** Whether the account lets the system tell of its calls. A choice that can't be read is on, as the back end reads it. */
export async function callNotificationsOn(backend: Backend, scopeId: string): Promise<boolean> {
  try {
    const answer = await backend.commands.callNotifications(scopeId);
    return answer.status === "error" || answer.data;
  } catch {
    return true;
  }
}

/** Shows the notice, unless the account turned "Notify me about calls" off. Answers whether it was shown. */
export async function showIncomingCall(backend: Backend, call: CallInfo, account: CallAccount, t: Translate): Promise<boolean> {
  if (!(await callNotificationsOn(backend, account.scopeId))) return false;
  let previewMode: NotificationPreviewMode = "generic";
  try {
    const preferences = await backend.commands.notificationPreferences();
    if (preferences.status === "ok") previewMode = preferences.data.previewMode;
  } catch {
    // What a device that never chose has: nothing about the caller.
  }
  const name = previewMode === "generic" ? null : await nameOf(backend, account.accountIdHex, call.peerAccountIdHex);
  try {
    const shown = await backend.commands.showDesktopNotification(wordIncoming(call, account.accountRef, previewMode, name, t));
    return shown.status === "ok";
  } catch {
    return false;
  }
}

const inFront = () =>
  typeof document === "undefined" || (document.visibilityState === "visible" && document.hasFocus());

/** Whether the window is in front: visible and with the focus. */
export function useWindowInFront(): boolean {
  const [front, setFront] = useState(inFront);
  useEffect(() => {
    const change = () => setFront(inFront());
    window.addEventListener("focus", change);
    window.addEventListener("blur", change);
    document.addEventListener("visibilitychange", change);
    return () => {
      window.removeEventListener("focus", change);
      window.removeEventListener("blur", change);
      document.removeEventListener("visibilitychange", change);
    };
  }, []);
  return front;
}

/**
 * On a computer (`desktop`), tells of `ringing`, the call that rings here, once, as soon as the window is not in front
 * while it rings.
 */
export function useIncomingCallNotice(
  backend: Backend,
  desktop: boolean,
  ringing: CallInfo | null,
  account: CallAccount | null,
  t: Translate,
) {
  const front = useWindowInFront();
  const told = useRef<string | null>(null);
  useEffect(() => {
    // `front` brings the effect back when the window goes behind; the window is asked again as the call starts ringing.
    if (!desktop || ringing === null || account === null || told.current === ringing.callId) return;
    if (front && inFront()) return;
    told.current = ringing.callId;
    void showIncomingCall(backend, ringing, account, t);
  }, [backend, desktop, front, ringing, account, t]);
}
