// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no first-day card and no invite links. What the chat list of a new profile shows
// (#396, boards 7.1.7, 7.2.4 and 7.1.12): one card about people until it has three chats besides its note to self, and
// "Get set up" while the note is its only chat.
import { useCallback, useEffect, useState } from "react";
import type { Invite, PresentedChatRow } from "../../backend/backend";
import { followChatList } from "../../backend/chatList";
import { unfilteredQuery } from "../../backend/chatListQuery";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { onInvitesChanged } from "../profile/useInvites";
import { useNotesToSelfKnown } from "./useNoteToSelf";

/** The card about people ends when the profile has this many chats besides its note to self. */
export const PEOPLE_CARD_UNTIL = 3;

/** One more than the card needs: the note to self may be among the first rows. */
const COUNTED_ROWS = PEOPLE_CARD_UNTIL + 1;
const countedViews = (["chats", "archived"] as const).map((view) => unfilteredQuery(view));

/**
 * How many chats the profile has besides its note to self, in All and Archived, counted up to `PEOPLE_CARD_UNTIL`. `null`
 * while it is not known, also which of them is the note.
 */
export function useOtherChats(scopeId: string): number | null {
  const backend = useBackend();
  const [known, setKnown] = useState<{ scopeId: string; rows: readonly (PresentedChatRow[] | null)[] }>();

  useEffect(() => {
    let rows: readonly (PresentedChatRow[] | null)[] = countedViews.map(() => null);
    const windows = countedViews.map((query, index) =>
      followChatList(
        backend,
        scopeId,
        query,
        {
          onChange({ rows: now }) {
            rows = rows.map((before, place) => (place === index ? now : before));
            setKnown({ scopeId, rows });
          },
        },
        COUNTED_ROWS,
      ),
    );
    return () => {
      for (const window of windows) window.stop();
    };
  }, [backend, scopeId]);

  const current = known?.scopeId === scopeId ? known.rows : [];
  const all = current.flatMap((rows) => rows ?? []);
  const { notes, settled } = useNotesToSelfKnown(all);
  if (current.length === 0 || current.includes(null) || !settled) return null;
  const others = all.filter(({ row }) => !notes.has(row.groupIdHex)).length;
  return Math.min(others, PEOPLE_CARD_UNTIL);
}

/** What the card about people says (#396). */
export type PeopleCard =
  /** No invite is out: "Bring your people", and Invite makes a link. */
  | { type: "bring" }
  /** The newest invite is out and unused: "Your invite is out", and Share again hands on its link. */
  | { type: "out"; invite: Invite; daysLeft: number }
  /** Somebody joined with one: "Bring more of your people", and Invite makes a new link. */
  | { type: "more" };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The card for the account's invites, the newest first as `invites` answers them; `now` in milliseconds. */
export function peopleCardOf(invites: readonly Invite[], now: number): PeopleCard {
  const newest = invites[0];
  if (newest?.state === "open" && newest.expiresAtMs > now) {
    return { type: "out", invite: newest, daysLeft: Math.max(1, Math.ceil((newest.expiresAtMs - now) / DAY_MS)) };
  }
  return invites.some(({ state }) => state === "used") ? { type: "more" } : { type: "bring" };
}

/**
 * The card for the account's invites, read again when one is made or turned off here and when somebody joins with one.
 * "Bring your people" when they cannot be read: it is never wrong to offer a new link.
 */
export function usePeopleCard(scopeId: string): PeopleCard | null {
  const { commands } = useBackend();
  const [read, setRead] = useState<{ scopeId: string; invites: readonly Invite[]; at: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const again = useCallback(() => setAttempt((count) => count + 1), []);

  useEffect(() => onInvitesChanged(again), [again]);
  useBackendEvent("inviteJoined", again);

  useEffect(() => {
    let current = true;
    commands.invites(scopeId).then(
      (answer) => current && setRead({ scopeId, invites: answer.status === "ok" ? answer.data : [], at: Date.now() }),
      () => current && setRead({ scopeId, invites: [], at: Date.now() }),
    );
    return () => {
      current = false;
    };
  }, [commands, scopeId, attempt]);

  // An open invite runs out while the list is shown: "7 days left" counts down, and the card changes when it ends.
  const [now, setNow] = useState(() => Date.now());
  const at = Math.max(now, read?.at ?? 0);
  const card = read?.scopeId === scopeId ? peopleCardOf(read.invites, at) : null;
  const next = card?.type === "out" ? Math.min(card.invite.expiresAtMs, at + DAY_MS / 24) : null;
  // A timer may fire a little before the clock reaches its time (#489): each tick sets the next one, also for the same
  // moment, so the card still changes once the invite has run out.
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1000, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, now]);
  return card;
}
