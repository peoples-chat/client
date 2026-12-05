// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/WorkspaceState+GlobalMessageSearch.swift
// (GlobalMessageNavigationTarget.searchQuery)
// A result of the search of all messages opens its chat with the same query, the cursor on that message. The chat is
// opened by the navigation; the query waits here until that chat's search takes it.

export interface SearchHandOff {
  groupIdHex: string;
  messageIdHex: string;
  query: string;
}

let waiting: SearchHandOff | null = null;

export function handOffSearch(handOff: SearchHandOff) {
  waiting = { ...handOff, query: handOff.query.trim() };
}

/** The query for this chat, once. Another chat's is left alone. */
export function takeHandOff(groupIdHex: string): SearchHandOff | null {
  if (waiting?.groupIdHex !== groupIdHex) return null;
  const taken = waiting;
  waiting = null;
  return taken.query === "" ? null : taken;
}

/**
 * The Search button of a chat's details: the open conversation of that chat starts its search (GroupDetailsView's
 * openConversationSearch, which pops back and activates the conversation's search).
 */
const searchListeners = new Set<(groupIdHex: string) => void>();

export function requestConversationSearch(groupIdHex: string) {
  for (const listener of [...searchListeners]) listener(groupIdHex);
}

export function onConversationSearchRequest(listener: (groupIdHex: string) => void): () => void {
  searchListeners.add(listener);
  return () => {
    searchListeners.delete(listener);
  };
}
