// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invite links: the joiner's side of docs/invite-protocol.md (section 5, steps 2 and 3). Starting the
// chat is as whitenoise-ios/whitenoise-ios/Recipients/DirectChatStarter.swift does it.
// A link or a code with an invite starts the chat with its person and opens it; one without opens their profile.
import { useCallback } from "react";
import { useApp } from "../../app/context";
import type { Commands } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { userFacingError } from "../../i18n";
import { toasts } from "../../ui";
import { defaultTimerSeconds } from "../chats/preferences";
import { useChatScope } from "../chats/useChats";
import { profileNpub } from "../conversation/messages/bech32";
import type { PersonLink } from "../lock/links";
import { createdDespite } from "./startChat";

/**
 * Starts the chat of two with `npub`, or finds the one there is, and sends the invite's token there, once per chat (the
 * back end sends nothing the second time). Answers the chat. A token that could not be sent leaves a request on the
 * other side, which is told, and the chat is still opened.
 */
export async function joinWithInvite(commands: Commands, scopeId: string, npub: string, token: string): Promise<string> {
  let groupIdHex: string;
  try {
    groupIdHex = await unwrap(commands.startDirectConversation(scopeId, npub, defaultTimerSeconds()));
  } catch (error) {
    const created = createdDespite(error);
    if (created === null) throw error;
    groupIdHex = created;
  }
  try {
    await unwrap(commands.sendInviteToken(scopeId, groupIdHex, token));
  } catch (error) {
    toasts.warning({ title: userFacingError(error) });
  }
  return groupIdHex;
}

/** Whether a person link leads to a chat at once: it has an invite, and is not the account's own. */
export function joinsAChat(link: PersonLink, ownAccountIdHex: string | null): link is Extract<PersonLink, { type: "invite" }> {
  const own = ownAccountIdHex === null ? null : profileNpub(ownAccountIdHex);
  return link.type === "invite" && link.npub !== own;
}

/**
 * Opens what a person link leads to. `showProfile` is where the profile opens: over the chats, or over the scanner. When
 * the chat cannot be started, the profile opens with why, so that the user can still write. `showProfile` is to be stable.
 */
export function useOpenPerson(showProfile: (npub: string) => void) {
  const { commands } = useBackend();
  const { presentChat } = useApp();
  const { state } = useChatScope();
  const scope = state.status === "ready" ? state.data : null;
  const open = useCallback(
    async (link: PersonLink) => {
      if (scope === null || !joinsAChat(link, scope.accountIdHex)) {
        showProfile(link.npub);
        return;
      }
      try {
        const groupIdHex = await joinWithInvite(commands, scope.scopeId, link.npub, link.token);
        presentChat({ groupIdHex });
      } catch (error) {
        toasts.error({ title: userFacingError(error) });
        showProfile(link.npub);
      }
    },
    [commands, presentChat, scope, showProfile],
  );
  /** Whether the account's chats can be reached yet; before, an invite would only open the profile. */
  return { open, ready: state.status !== "loading" };
}
