// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invitation links. UI spec P0 card 5 (board 7.1.9): "Mor joined from your invite", as a toast and a
// notification. The notification follows the rules White Noise's have (docs/notifications.md): none while the account's
// notifications are off, and no name while previews are generic (whitenoise-ios/Shared/LocalNotificationProjection.swift).
// Tells that somebody joined by one of an account's invite links, and keeps which chats they joined (joined.ts).
import { useEffect, useLayoutEffect, useRef } from "react";
import { useSession } from "../../app/context";
import type { Backend, InviteJoined, ShownNotification } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { t as translate, type Translate } from "../../i18n";
import { toasts } from "../../ui";
import { useChatScope } from "../chats/useChats";
import { usableName } from "../people/identity";
import { storedNickname } from "../profile/nicknames";
import { joinedChats, joinerName } from "./joined";

/** Shown again for the same chat, it replaces the one before. */
export const joinedIdentifier = ({ accountIdHex, groupIdHex }: InviteJoined) =>
  `invite-joined:${accountIdHex.toLowerCase()}:${groupIdHex.toLowerCase()}`;

/** The joiner's name, without the network: the nickname, whom the invite was for, then their profile on this device. */
export async function joinedName(backend: Backend, joined: InviteJoined): Promise<string | null> {
  const known = joinerName({
    nickname: storedNickname(joined.accountIdHex, joined.joinerAccountIdHex),
    forName: joined.forName,
  });
  if (known) return known;
  try {
    const [identity] = await unwrap(backend.commands.cachedIdentities([joined.joinerAccountIdHex]));
    return joinerName({ profileName: usableName(identity?.resolvedName) });
  } catch {
    return null;
  }
}

/** The notification's words. Generic previews name nobody, as a message's notification then does. */
export function wordJoined(joined: InviteJoined, name: string | null, generic: boolean, t: Translate): ShownNotification {
  return {
    identifier: joinedIdentifier(joined),
    title: t("invites.joined-toast", { name: (!generic && name) || t("invites.someone") }),
    body: t("invites.joined-body"),
  };
}

/** Shows the notification where the page can: on a computer. Not while the account's notifications are off. */
export async function showJoined(backend: Backend, joined: InviteJoined, accountRef: string, name: string | null, t: Translate) {
  try {
    const settings = await backend.commands.notificationSettings(accountRef);
    if (settings.status === "ok" && !settings.data.localNotificationsEnabled) return false;
  } catch {
    // A switch that can't be read is on: it is about attention (docs/notifications.md).
  }
  let generic = true;
  try {
    const preferences = await backend.commands.notificationPreferences();
    if (preferences.status === "ok") generic = preferences.data.previewMode === "generic";
  } catch {
    // Preferences that can't be read are generic: it is about privacy.
  }
  const shown = await backend.commands.showDesktopNotification(wordJoined(joined, name, generic, t));
  return shown.status === "ok";
}

export function InviteJoinedNotices() {
  const backend = useBackend();
  const { accounts } = useSession();
  const { state } = useChatScope();
  const scope = state.status === "ready" ? state.data : null;

  const accountRefOf = useRef<(accountIdHex: string) => string | null>(() => null);
  useLayoutEffect(() => {
    accountRefOf.current = (id) =>
      accounts.find((account) => account.accountIdHex.toLowerCase() === id.toLowerCase() && !account.signedOut)
        ?.accountRef ?? null;
  }, [accounts]);

  useBackendEvent("inviteJoined", (joined) => {
    joinedChats.join(joined);
    const accountRef = accountRefOf.current(joined.accountIdHex);
    if (accountRef === null) return;
    void joinedName(backend, joined).then((name) => {
      toasts.success({ title: translate("invites.joined-toast", { name: name ?? translate("invites.someone") }) });
      return showJoined(backend, joined, accountRef, name, translate);
    }).catch(() => {});
  });

  // The chats joined while the page did not listen: the back end keeps the used invites.
  const scopeId = scope?.scopeId ?? null;
  const accountIdHex = scope?.accountIdHex ?? null;
  useEffect(() => {
    if (scopeId === null || accountIdHex === null) return;
    let live = true;
    backend.commands.invites(scopeId).then(
      (answer) => live && answer.status === "ok" && joinedChats.learn(accountIdHex, answer.data),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [backend, scopeId, accountIdHex]);

  return null;
}
