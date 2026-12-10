// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invite links. Making, sharing and turning off a one-time invite (docs/invite-protocol.md, #393).
import { useCallback } from "react";
import type { Invite } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { useChatScope } from "../chats/useChats";
import { sharedOrSent } from "../notifications/question";
import { useShareText } from "../share/useShareText";
import { inviteText, shareInviteText } from "./share";

/** An invite command's refusal, thrown. */
export class InviteRefused extends Error {}

export interface Invites {
  /** A new invite for one person; every call makes another. `forName`: the inviter's note of whom it is for. */
  make(forName: string | null): Promise<Invite>;
  /** Makes a new invite and hands its link, with the words of the card, to the share sheet. Whether it was handed on. */
  share(forName: string | null): Promise<boolean>;
  /** Hands the link of an invite that is out to the share sheet once more: no new invite (#396). */
  shareAgain(invite: Invite): Promise<boolean>;
  /** Turns the invite off: whoever opens it later sends a request. False, said in a toast, when it could not. */
  turnOff(token: string): Promise<boolean>;
}

const listeners = new Set<() => void>();

/** Runs `listener` whenever an invite is made or turned off here, until the answer is called. */
export function onInvitesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function invitesChanged() {
  for (const listener of [...listeners]) listener();
}

/** A shared invite is the moment a new account is asked to allow notifications (#397), on "Invite sent" (#409). */
function handedOn(shared: boolean): boolean {
  if (shared) sharedOrSent("invite");
  return shared;
}

export function useInvites(): Invites {
  const { commands } = useBackend();
  const { state } = useChatScope();
  const native = useShareText();
  const scopeId = state.status === "ready" ? (state.data?.scopeId ?? null) : null;

  const make = useCallback(
    async (forName: string | null) => {
      if (scopeId === null) throw new InviteRefused("scopeClosed");
      const answer = await commands.makeInvite(scopeId, forName?.trim() || null);
      if (answer.status === "error") throw new InviteRefused(answer.error.code);
      invitesChanged();
      return answer.data;
    },
    [commands, scopeId],
  );

  const share = useCallback(
    async (forName: string | null) => {
      let invite: Invite;
      try {
        invite = await make(forName);
      } catch {
        toasts.error({ title: t("people.invite-make-failed") });
        return false;
      }
      return handedOn(await shareInviteText(inviteText(invite.link, forName), native));
    },
    [make, native],
  );

  const shareAgain = useCallback(
    async (invite: Invite) => handedOn(await shareInviteText(inviteText(invite.link, invite.forName), native)),
    [native],
  );

  const turnOff = useCallback(
    async (token: string) => {
      const answer = scopeId === null ? null : await commands.turnOffInvite(scopeId, token);
      if (answer?.status !== "ok") {
        const spent = answer?.status === "error" && answer.error.code === "inviteSpent";
        toasts.error({ title: t(spent ? "people.invite-spent" : "people.invite-turn-off-failed") });
        return false;
      }
      invitesChanged();
      toasts.success({ title: t("people.invite-turned-off") });
      return true;
    },
    [commands, scopeId],
  );

  return { make, share, shareAgain, turnOff };
}
