// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationViewModel.swift (owning the
// search) and ConversationSearchCommand.swift (⌘F, ⌘G and ⇧⌘G)
// The search of an open conversation, for as long as the conversation is open.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useBackend } from "../../backend/context";
import { createConversationSearch, type ConversationSearch, type ConversationSearchState } from "./conversationSearch";
import { type ConversationSearchExclusions, findConversationMatches, noExclusions } from "./engine";
import { onConversationSearchRequest, takeHandOff } from "./handOff";

export interface ConversationSearchInput {
  scopeId: string;
  groupIdHex: string;
  /** Brings a message on screen, as the timeline's `showMessage`. */
  navigate: (messageId: string) => void;
  /** The newest message of the chat: when it changes, an open search looks again. */
  latestMessageId?: string | null;
  exclusions?: ConversationSearchExclusions;
}

export interface ConversationSearching {
  search: ConversationSearch;
  state: ConversationSearchState;
}

export function useConversationSearch({
  scopeId,
  groupIdHex,
  navigate,
  latestMessageId = null,
  exclusions = noExclusions,
}: ConversationSearchInput): ConversationSearching {
  const backend = useBackend();
  const latestNavigate = useRef(navigate);
  useLayoutEffect(() => {
    latestNavigate.current = navigate;
  });
  const [search] = useState(() =>
    createConversationSearch({
      findMatches: (words) => findConversationMatches(backend, scopeId, groupIdHex, words),
      navigate: (id) => latestNavigate.current(id),
    }),
  );
  useEffect(() => () => search.dispose(), [search]);
  const state = useSyncExternalStore(search.subscribe, search.state);

  useEffect(() => search.setExclusions(exclusions), [search, exclusions]);

  // Opened from a result of the search of all messages: the same query, on that message.
  useEffect(() => {
    const handOff = takeHandOff(groupIdHex);
    if (handOff) search.activateWithQuery(handOff.query, handOff.messageIdHex);
  }, [search, groupIdHex]);

  // The Search button of the chat's details.
  useEffect(
    () =>
      onConversationSearchRequest((requested) => {
        if (requested === groupIdHex) search.activate();
      }),
    [search, groupIdHex],
  );

  const seen = useRef(latestMessageId);
  useEffect(() => {
    if (seen.current === latestMessageId) return;
    seen.current = latestMessageId;
    search.historyDidChange();
  }, [search, latestMessageId]);

  // Find (⌘F), Find Next (⌘G) and Find Previous (⇧⌘G), as the menu of a desktop has them.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "f" && !event.shiftKey) {
        event.preventDefault();
        search.activate();
      } else if (key === "g" && search.state().active) {
        event.preventDefault();
        if (event.shiftKey) search.goToOlder();
        else search.goToNewer();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [search]);

  return { search, state };
}
