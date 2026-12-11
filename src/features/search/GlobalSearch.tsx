// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarGlobalSearchView.swift, drawn as
// m-search (one field; the chats whose title matches, then the messages)
// Searching all messages of the account from the chat list's own field: the messages that match are shown under the
// chats that do, in the list's column. The keyboard chooses among them from the field, as a combobox.
import { type KeyboardEvent, useEffect, useMemo, useRef } from "react";
import { useApp, useSession } from "../../app/context";
import { useLanguage, useT } from "../../i18n";
import { Avatar, Button, EmptyState, ErrorState, LoadingState, type SearchFieldProps } from "../../ui";
import { ChatAvatar } from "../chats/ChatAvatar";
import { chatListTime } from "../chats/relativeTime";
import type { ChatScope } from "../chats/useChats";
import { handOffSearch } from "./handOff";
import "./search.css";
import type { Snippet } from "./text";
import { type Searcher, type ShownResult, useGlobalSearch } from "./useGlobalSearch";

/** The search of all messages for the chat list's field, and how a result is opened. */
export function useMessageSearch(scope: ChatScope, onOpened: () => void) {
  const { navigation } = useApp();
  const { accounts, activeAccountRef } = useSession();
  const displayName = accounts.find(({ accountRef }) => accountRef === activeAccountRef)?.displayName ?? "";
  const searcher = useMemo<Searcher>(
    () => ({ scopeId: scope.scopeId, accountIdHex: scope.accountIdHex, displayName }),
    [scope, displayName],
  );
  const searching = useGlobalSearch(searcher);
  const open = (result: ShownResult) => {
    handOffSearch({ groupIdHex: result.groupId, messageIdHex: result.messageId, query: searching.query });
    navigation.presentChat({ groupIdHex: result.groupId, messageIdHex: result.messageId });
    onOpened();
  };
  return { searching, open };
}

export type MessageSearch = ReturnType<typeof useMessageSearch>;

const optionId = (listId: string, result: ShownResult) => `${listId}-${result.messageId}`;

/** What the field needs to choose a message with ↓ and ↑ and open it with Return, and to say which one is chosen. */
export function messageSearchField({ searching, open }: MessageSearch, listId: string): Partial<SearchFieldProps> {
  const chosen = searching.selectedResult();
  return {
    combobox: {
      controls: listId,
      expanded: searching.phase.phase === "ready" && searching.results.length > 0,
      activeDescendant: chosen ? optionId(listId, chosen) : undefined,
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.nativeEvent.isComposing) return;
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && searching.moveSelection(event.key === "ArrowDown")) {
        event.preventDefault();
      }
    },
    onSubmit: () => {
      const result = searching.selectedResult();
      if (result) open(result);
    },
  };
}

/**
 * The Messages section under the chats. With chats above it, a search that found no message says nothing; `alone` is
 * when no chat matched either, and the section says what happened.
 */
export function MessageMatches({ search, listId, alone }: { search: MessageSearch; listId: string; alone: boolean }) {
  const t = useT();
  const { searching, open } = search;
  const { phase, results, selected } = searching;
  switch (phase.phase) {
    case "idle":
      return null;
    case "searching":
      return (
        <div className="global-search-state" data-testid="global-search-searching">
          <LoadingState label={t("search.searching-all")} />
        </div>
      );
    case "failed":
      return (
        <div className="global-search-state" data-testid="global-search-failed">
          <ErrorState title={t("search.failed")} message={phase.error} />
          <Button emphasis="secondary" size="compact" data-testid="global-search-retry" onClick={searching.retry}>
            {t("search.try-again")}
          </Button>
        </div>
      );
    case "ready":
      if (results.length === 0) {
        if (!alone) return null;
        return (
          <div className="global-search-state" role="status" data-testid="global-search-empty">
            <EmptyState icon="search" title={t("chats.no-results")}>
              {t("chats.no-results-hint")}
            </EmptyState>
          </div>
        );
      }
      return (
        <section aria-labelledby={`${listId}-heading`} data-testid="global-search-results">
          <h3 id={`${listId}-heading`} className="global-search-heading">
            {t("search.messages")}
          </h3>
          <ul id={listId} className="global-search-list" role="listbox" aria-label={t("search.results-label")}>
            {results.map((result) => (
              <ResultRow
                key={result.id}
                id={optionId(listId, result)}
                result={result}
                selected={result.id === selected}
                onOpen={() => open(result)}
              />
            ))}
          </ul>
          {searching.truncated && (
            <p className="global-search-note" data-testid="global-search-truncated">
              {t("search.find-hint")}
            </p>
          )}
        </section>
      );
  }
}

/** The heading over the chats that match. */
export function ChatMatchesHeading() {
  const t = useT();
  return (
    <h3 className="global-search-heading" data-testid="global-search-chats">
      {t("search.chats")}
    </h3>
  );
}

function ResultRow({
  id,
  result,
  selected,
  onOpen,
}: {
  id: string;
  result: ShownResult;
  selected: boolean;
  onOpen: () => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  const time = chatListTime(result.timelineAt, new Date(), locale, t);
  const text = `${result.snippet.leading}${result.snippet.match}${result.snippet.trailing}`;
  return (
    <li role="none">
      <button
        ref={row}
        id={id}
        type="button"
        role="option"
        className="global-search-row"
        aria-selected={selected}
        aria-label={t("search.result-label", { chat: result.chatTitle, sender: result.senderName, time, text })}
        data-testid={`global-search-result-${result.messageId}`}
        onClick={onOpen}
      >
        {/* 28, the size of the board's search row (7.4.8 A, "Which two faces"). */}
        {result.chat ? <ChatAvatar chat={result.chat} size={28} /> : <Avatar name={result.chatTitle} size={28} />}
        <span className="global-search-text">
          <span className="global-search-line">
            <span className="global-search-title">{result.chatTitle}</span>
            <span className="global-search-time">{time}</span>
          </span>
          <span className="global-search-snippet">
            <span className="global-search-sender">{result.senderName}: </span>
            <Marked snippet={result.snippet} />
          </span>
        </span>
      </button>
    </li>
  );
}

/** The matched words stand out; what is around them is left as it is. */
function Marked({ snippet }: { snippet: Snippet }) {
  return (
    <>
      {snippet.leading}
      {snippet.match && <strong className="search-mark">{snippet.match}</strong>}
      {snippet.trailing}
    </>
  );
}
