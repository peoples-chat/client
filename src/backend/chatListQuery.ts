// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Core/ChatList/ChatListSearchQuery.swift
// What the chat list asks MDK for a tab. A search is the core's (`searchChats`, chats/list/search.rs).
import type { ChatListCondition, ChatListView, ChatListViewQuery } from "./backend";

/** The first page of the search results. MDK takes 1 to 100. */
export const SEARCH_WINDOW_ROWS = 100;

/** A whole view, or the part of it that meets a condition, for a tab that MDK has no view for. */
export function unfilteredQuery(view: ChatListView, condition?: ChatListCondition): ChatListViewQuery {
  return { view, filter: condition ? [{ type: "condition", condition }] : [] };
}
