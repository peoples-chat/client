// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no first-day card and no invite links. What the chat list of a new profile shows
// (#396, boards 7.1.7, 7.2.4 and 7.1.12): one card about people until it has three chats besides its note to self, and
// "Get set up" while the note is its only chat. The core counts the chats and says the card (chats/list/first_days.rs).
import { useEffect, useState } from "react";
import type { FirstDays } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { followSubscription } from "../../backend/subscription";

export type { PeopleCard } from "../../backend/backend";

/** What the core says of the profile's first days, as it changes; `null` until it answered. */
export function useFirstDays(scopeId: string): FirstDays | null {
  const backend = useBackend();
  const [known, setKnown] = useState<{ scopeId: string; days: FirstDays } | null>(null);
  useEffect(() => {
    const show = (days: FirstDays) => setKnown({ scopeId, days });
    return followSubscription<FirstDays>(backend, (channel) => backend.commands.openFirstDays(scopeId, channel), {
      onSnapshot: show,
      onUpdate: show,
    });
  }, [backend, scopeId]);
  return known?.scopeId === scopeId ? known.days : null;
}

/**
 * How many chats the profile has besides its note to self, in All and Archived, counted up to three. `null` while it is
 * not known.
 */
export function useOtherChats(scopeId: string): number | null {
  return useFirstDays(scopeId)?.others ?? null;
}
