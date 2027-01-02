// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no first-day card and no invite links. The card about people as the core's
// core/crates/domain/src/chats/list/first_days.rs says it.
import type { Invite, PeopleCard } from "../backend";

/** The card about people ends when the profile has this many chats besides its note to self. */
export const PEOPLE_CARD_UNTIL = 3;
/** One more than the card needs: the note to self may be among the first rows. */
export const COUNTED_ROWS = PEOPLE_CARD_UNTIL + 1;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** As the core's `people_card`: the card for the invites, the newest first, at `now`, and when it changes by itself. */
export function peopleCard(invites: readonly Invite[], now: number): { card: PeopleCard; next: number | null } {
  const newest = invites[0];
  if (newest?.state === "open" && newest.expiresAtMs > now) {
    const daysLeft = Math.max(1, Math.ceil((newest.expiresAtMs - now) / DAY_MS));
    return { card: { type: "out", invite: newest, daysLeft }, next: Math.min(newest.expiresAtMs, now + HOUR_MS) };
  }
  return { card: { type: invites.some(({ state }) => state === "used") ? "more" : "bring" }, next: null };
}
