// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationView.swift (retentionSweepGeneration
// and the rejoin both call refreshTimelineWindowAfterLocalPrune) and whitenoise-ios/whitenoise-ios/Group/
// GroupDetailsViewModel.swift (updateRetention calls it after a new timer)
// MDK removes messages without telling the windows that show them: when they expire, when a shorter timer prunes them, when
// a rejoin replaces the group's state. An open conversation hears of it here and opens its window again.
import { useEffect, useRef } from "react";
import { useBackendEvent } from "../../../backend/hooks";

type Listener = (scopeId: string, groupIdHex: string) => void;

const listeners = new Set<Listener>();

/** This device removed messages of a chat itself: a new timer or a rejoin. */
export function noteLocalPrune(scopeId: string, groupIdHex: string) {
  for (const listener of [...listeners]) listener(scopeId, groupIdHex);
}

/** Runs `onPruned` when messages of the chat were removed: they expired (`messagesExpired`), or this device pruned them. */
export function usePruned(
  { scopeId, accountIdHex, groupIdHex }: { scopeId: string; accountIdHex: string; groupIdHex: string },
  onPruned: () => void,
) {
  const latest = useRef(onPruned);
  useEffect(() => {
    latest.current = onPruned;
  });
  const group = groupIdHex.toLowerCase();

  useBackendEvent("messagesExpired", (event) => {
    if (event.accountIdHex !== accountIdHex) return;
    if (event.groupIdsHex.some((id) => id.toLowerCase() === group)) latest.current();
  });

  useEffect(() => {
    const listener: Listener = (scope, id) => {
      if (scope === scopeId && id.toLowerCase() === group) latest.current();
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [scopeId, group]);
}
