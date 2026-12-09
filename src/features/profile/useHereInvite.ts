// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no invite links: the inviter's side of docs/invite-protocol.md (sections 4 to 6), for the code of "Add
// someone who is here".
// The invite link that the code holds: one that is open is shown again, and a new one comes as soon as somebody joined.
import { useCallback, useEffect, useRef, useState } from "react";
import { answeredError, type Invite } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { userFacingError } from "../../i18n";
import { toasts } from "../../ui";

export type HereInvite =
  | { kind: "loading" }
  | { kind: "ready"; invite: Invite }
  /** The user turned it off: a new one only when asked. */
  | { kind: "off" }
  | { kind: "failed"; error: unknown };

/** An open invite that is nobody's in particular: "Invite one person" names whom its links are for. */
const reusable = (invite: Invite) => invite.state === "open" && invite.forName === null;

export function useHereInvite(scopeId: string, accountIdHex: string) {
  const { commands } = useBackend();
  const [state, setState] = useState<HereInvite>({ kind: "loading" });
  const shown = useRef<string | null>(null);
  /** Only the last request is answered: an older one that comes late does not replace a newer link. */
  const request = useRef(0);

  const take = useCallback(
    async (reuse: boolean) => {
      const asked = ++request.current;
      shown.current = null;
      setState({ kind: "loading" });
      try {
        const open = reuse ? (await unwrap(commands.invites(scopeId))).find(reusable) : undefined;
        const invite = open ?? (await unwrap(commands.makeInvite(scopeId, null)));
        if (asked !== request.current) return;
        shown.current = invite.token;
        setState({ kind: "ready", invite });
      } catch (error) {
        if (asked === request.current) setState({ kind: "failed", error });
      }
    },
    [commands, scopeId],
  );

  useEffect(() => {
    void take(true);
    return () => {
      request.current += 1;
    };
  }, [take]);

  // Somebody joined: if it was with this code, it is spent, and the next person needs a new one. Who joined is told by
  // the app's own toast (InviteJoinedNotices, #394), not again here.
  useBackendEvent("inviteJoined", (joined) => {
    if (joined.accountIdHex !== accountIdHex || shown.current === null) return;
    const token = shown.current;
    unwrap(commands.invites(scopeId)).then(
      (invites) => {
        const used = invites.find((invite) => invite.token === token && invite.state === "used");
        if (!used || shown.current !== token) return;
        void take(false);
      },
      () => {},
    );
  });

  const turnOff = useCallback(async () => {
    const token = shown.current;
    if (token === null) return;
    try {
      await unwrap(commands.turnOffInvite(scopeId, token));
      if (shown.current !== token) return;
      shown.current = null;
      request.current += 1;
      setState({ kind: "off" });
    } catch (error) {
      // Somebody joined meanwhile: the link is spent, and the next one is shown.
      if ((answeredError(error) as { code?: unknown } | null)?.code === "inviteSpent") void take(false);
      else toasts.error({ title: userFacingError(error) });
    }
  }, [commands, scopeId, take]);

  return {
    state,
    turnOff,
    /** A new link: after one was turned off, or could not be made. */
    renew: () => void take(false),
  };
}
