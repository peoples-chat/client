// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationSearchBar.swift and
// whitenoise-mac/whitenoise-mac/Views/SearchMatchHighlightStyle.swift (marking the words of the current match)
// The strip under a conversation's header while it is searched: the field, where the cursor is among the matches, and the
// controls that step through them. ↑ and ↓ step like the chevrons; Return steps to the older match; Escape empties the
// field, then closes.
import { type KeyboardEvent, useEffect, useRef } from "react";
import { useT } from "../../i18n";
import { IconButton, SearchField } from "../../ui";
import {
  type ConversationSearch,
  type ConversationSearchState,
  canGoNewer,
  canGoOlder,
  currentMatchOf,
  hasQuery,
  positionOf,
} from "./conversationSearch";
import { useMatchHighlight } from "./highlight";
import "./search.css";

/** Opens the search of the conversation. */
export function ConversationSearchButton({ search }: { search: ConversationSearch }) {
  const t = useT();
  return <IconButton icon="search" label={t("search.in-chat")} data-testid="open-conversation-search" onClick={search.activate} />;
}

export function ConversationSearchBar({
  search,
  state,
  container,
}: {
  search: ConversationSearch;
  state: ConversationSearchState;
  /** Where the conversation's messages are, to mark the words of the current match in it. */
  container?: () => HTMLElement | null;
}) {
  const t = useT();
  const strip = useRef<HTMLDivElement>(null);
  useMatchHighlight(container, state.active ? currentMatchOf(state) : null, state.query);

  useEffect(() => {
    if (state.active) strip.current?.querySelector("input")?.focus();
  }, [state.active, state.focusRequest]);

  if (!state.active) return null;
  const older = canGoOlder(state);
  const newer = canGoNewer(state);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const inField = event.target instanceof HTMLInputElement;
    if (event.key === "Escape") {
      event.preventDefault();
      search.end();
    } else if (inField && event.key === "ArrowUp" && older) {
      event.preventDefault();
      search.goToOlder();
    } else if (inField && event.key === "ArrowDown" && newer) {
      event.preventDefault();
      search.goToNewer();
    }
  };

  return (
    <div
      ref={strip}
      className="conversation-search-strip"
      role="search"
      aria-label={t("search.in-chat")}
      data-testid="conversation-search"
      onKeyDown={onKeyDown}
    >
      <div className="conversation-search-field">
        <SearchField
          prompt={t("search.in-chat")}
          query={state.query}
          onChange={search.setQuery}
          onSubmit={() => {
            if (older) search.goToOlder();
            else if (newer) search.goToNewer();
          }}
          data-testid="conversation-search-field"
        />
      </div>
      <Status state={state} />
      <span className="conversation-search-up">
        <IconButton
          icon="chevron-down"
          label={t("search.previous")}
          disabled={!older}
          data-testid="conversation-search-previous"
          onClick={search.goToOlder}
        />
      </span>
      <IconButton
        icon="chevron-down"
        label={t("search.next")}
        disabled={!newer}
        data-testid="conversation-search-next"
        onClick={search.goToNewer}
      />
      <IconButton icon="close" label={t("search.close")} data-testid="conversation-search-close" onClick={search.end} />
    </div>
  );
}

/** "3 of 17", or why there is no place to show. */
function Status({ state }: { state: ConversationSearchState }) {
  const t = useT();
  const position = positionOf(state);
  let text: string | null = null;
  if (position !== null) text = t("search.position", { position, count: state.matches.length });
  else if (state.searching) text = t("search.searching");
  else if (state.failed) text = t("search.failed");
  // A recount left no cursor: the total, with nothing said of where the reader is.
  else if (state.matches.length > 0) text = t("search.matches", { count: state.matches.length });
  else if (hasQuery(state)) text = t("search.no-matches");
  return (
    <p className="conversation-search-status" role="status" aria-live="polite" data-testid="conversation-search-status">
      {text}
    </p>
  );
}
