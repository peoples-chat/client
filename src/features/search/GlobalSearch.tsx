// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/ChatList/SidebarGlobalSearchView.swift, drawn as
// m-search (the field, the chats whose title matches, then the messages)
// Searching all messages of the account, from the chat list. A phone shows it as a page, a desktop as a dialog.
import { type ComponentType, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useApp, useSession } from "../../app/context";
import type { PresentedChatRow } from "../../backend/backend";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { Avatar, Button, Dialog, EmptyState, ErrorState, IconButton, LoadingState, SearchField } from "../../ui";
import { ChatAvatar } from "../chats/ChatRow";
import { titleOf } from "../chats/preview";
import { chatListTime } from "../chats/relativeTime";
import { type ChatScope, searchRows, useChatScope, useChatSearch, useChatWindow } from "../chats/useChats";
import { handOffSearch } from "./handOff";
import "./search.css";
import type { Snippet } from "./text";
import { type GlobalSearching, type Searcher, type ShownResult, useGlobalSearch } from "./useGlobalSearch";

/** The buttons above the list, with the search of all messages before them. */
export function withGlobalSearch(Actions: ComponentType): ComponentType {
  return function ListActions() {
    return (
      <>
        <GlobalSearchButton />
        <Actions />
      </>
    );
  };
}

/** Beside New chat above the list. */
export function GlobalSearchButton() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        icon="search"
        label={t("search.all")}
        popup="dialog"
        data-testid="open-global-search"
        onClick={() => setOpen(true)}
      />
      {open && <GlobalSearchDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function GlobalSearchDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { state, reload } = useChatScope();
  const { accounts, activeAccountRef } = useSession();
  const displayName = accounts.find(({ accountRef }) => accountRef === activeAccountRef)?.displayName ?? "";
  if (state.status === "ready" && state.data) {
    return <Searching key={state.data.scopeId} scope={state.data} displayName={displayName} onClose={onClose} />;
  }
  return (
    <Dialog title={t("search.all")} onClose={onClose} data-testid="global-search">
      {state.status === "failed" ? (
        <ErrorState title={t("search.failed")} message={userFacingError(state.error)} onRetry={reload} />
      ) : (
        <LoadingState />
      )}
    </Dialog>
  );
}

function Searching({ scope, displayName, onClose }: { scope: ChatScope; displayName: string; onClose: () => void }) {
  const t = useT();
  const { navigation } = useApp();
  const searcher = useMemo<Searcher>(
    () => ({ scopeId: scope.scopeId, accountIdHex: scope.accountIdHex, displayName }),
    [scope, displayName],
  );
  const searching = useGlobalSearch(searcher);
  const { phase, results } = searching;

  const open = (result: ShownResult) => {
    handOffSearch({ groupIdHex: result.groupId, messageIdHex: result.messageId, query: searching.query });
    onClose();
    navigation.presentChat({ groupIdHex: result.groupId, messageIdHex: result.messageId });
  };
  const openChat = (groupIdHex: string) => {
    onClose();
    navigation.presentChat({ groupIdHex });
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && searching.moveSelection(event.key === "ArrowDown")) {
      event.preventDefault();
    }
  };

  return (
    <Dialog
      title={t("search.all")}
      subtitle={phase.phase === "ready" && results.length > 0 ? t("search.matches", { count: results.length }) : undefined}
      onClose={onClose}
      data-testid="global-search"
    >
      <div className="global-search" onKeyDown={onKeyDown}>
        <div className="global-search-field">
          <SearchField
            prompt={t("search.all-prompt")}
            query={searching.query}
            onChange={searching.setQuery}
            onSubmit={() => {
              const result = searching.selectedResult();
              if (result) open(result);
            }}
            focusesOnAppear
            data-testid="global-search-field"
          />
        </div>
        <div className="global-search-body">
          {phase.phase !== "idle" && <ChatMatches scope={scope} text={searching.query} onOpen={openChat} />}
          <Messages searching={searching} onOpen={open} />
        </div>
      </div>
    </Dialog>
  );
}

/** The chats whose title or people match, as the list's search finds them. Nothing while it looks, or when it fails. */
function ChatMatches({ scope, text, onOpen }: { scope: ChatScope; text: string; onOpen: (groupIdHex: string) => void }) {
  const { search } = useChatSearch(scope.scopeId, text, "all");
  if (search.phase !== "ready" || !search.query) return null;
  return <ChatMatchRows scope={scope} query={search.query} onOpen={onOpen} />;
}

function ChatMatchRows({
  scope,
  query,
  onOpen,
}: {
  scope: ChatScope;
  query: NonNullable<Extract<ReturnType<typeof useChatSearch>["search"], { phase: "ready" }>["query"]>;
  onOpen: (groupIdHex: string) => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const { list } = useChatWindow(scope.scopeId, query, searchRows);
  const rows = list?.rows ?? [];
  if (rows.length === 0) return null;
  const now = new Date();
  return (
    <section aria-labelledby="global-search-chats" data-testid="global-search-chats">
      <h3 id="global-search-chats" className="global-search-heading">
        {t("search.chats")}
      </h3>
      <ul className="global-search-list">
        {rows.map((chat: PresentedChatRow) => {
          const last = chat.row.lastMessage?.timelineAt ?? chat.row.updatedAt;
          return (
            <li key={chat.row.groupIdHex}>
              <button
                type="button"
                className="global-search-row"
                data-testid={`global-search-chat-${chat.row.groupIdHex}`}
                onClick={() => onOpen(chat.row.groupIdHex)}
              >
                <ChatAvatar chat={chat} size={48} />
                <span className="global-search-text">
                  <span className="global-search-line">
                    <span className="global-search-title">{titleOf(chat, t)}</span>
                    {last ? <span className="global-search-time">{chatListTime(last, now, locale, t)}</span> : null}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Messages({ searching, onOpen }: { searching: GlobalSearching; onOpen: (result: ShownResult) => void }) {
  const t = useT();
  const { phase, results, selected } = searching;
  switch (phase.phase) {
    case "idle":
      return (
        <div className="global-search-state" data-testid="global-search-idle">
          <EmptyState icon="search" title={t("search.find-title")}>
            {t("search.find-hint")}
          </EmptyState>
        </div>
      );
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
        return (
          <div className="global-search-state" data-testid="global-search-empty">
            <EmptyState icon="search" title={t("search.no-messages")}>
              {t("search.no-messages-hint")}
            </EmptyState>
          </div>
        );
      }
      return (
        <section aria-labelledby="global-search-messages" data-testid="global-search-results">
          <h3 id="global-search-messages" className="global-search-heading">
            {t("search.messages")}
          </h3>
          <ul className="global-search-list" aria-label={t("search.results-label")}>
            {results.map((result) => (
              <ResultRow key={result.id} result={result} selected={result.id === selected} onOpen={() => onOpen(result)} />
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

function ResultRow({ result, selected, onOpen }: { result: ShownResult; selected: boolean; onOpen: () => void }) {
  const t = useT();
  const { locale } = useLanguage();
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) row.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);
  const time = chatListTime(result.timelineAt, new Date(), locale, t);
  return (
    <li>
      <button
        ref={row}
        type="button"
        className="global-search-row"
        aria-current={selected || undefined}
        data-selected={selected || undefined}
        data-testid={`global-search-result-${result.messageId}`}
        onClick={onOpen}
      >
        {result.chat ? <ChatAvatar chat={result.chat} size={48} /> : <Avatar name={result.chatTitle} size={48} />}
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
export function Marked({ snippet }: { snippet: Snippet }) {
  return (
    <>
      {snippet.leading}
      {snippet.match && <strong className="search-mark">{snippet.match}</strong>}
      {snippet.trailing}
    </>
  );
}
