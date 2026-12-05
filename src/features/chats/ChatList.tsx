// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift and, for a desktop,
// whitenoise-mac/whitenoise-mac/Views/SidebarViews.swift (ChatListDrawerView), drawn as m-chats and d-chats; its search
// field also searches all messages (whitenoise-mac/.../Features/ChatList/SidebarGlobalSearchView.swift), drawn as m-search
import { type CSSProperties, type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useApp, useNavigation } from "../../app/context";
import type { ChatListViewQuery, PresentedChatRow } from "../../backend/backend";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { useLayout } from "../../shell/layout";
import { BackStep } from "../../shell/useHistoryDepth";
import {
  BackButton,
  classes,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  LoadingState,
  SearchField,
} from "../../ui";
import { DeviceBanner } from "../devices/DeviceBanner";
import {
  ChatMatchesHeading,
  MessageMatches,
  type MessageSearch,
  messageSearchField,
  useMessageSearch,
} from "../search/GlobalSearch";
import { useBlockedAccountIds } from "../safety/blockList";
import { AccountHistoryNotices } from "../safety/HistoryNotices";
import { groupLifecycle } from "../groups/lifecycle/disband";
import { type ChatAction, leadingActions, menuActions, trailingActions } from "./actions";
import { ChatDeparture } from "./ChatDeparture";
import { ChatActionSheet, ChatContextMenu, MutePicker } from "./ChatMenu";
import { ChatRow, CollapsedChatRow } from "./ChatRow";
import { ChatRows } from "./ChatRows";
import "./chats.css";
import { type FirstSteps, FirstRun } from "./FirstRun";
import { ChatFolders, FolderEmpty, type FolderEntry, useChatFolders } from "./folders";
import { useWarmPeerProfiles } from "./peerProfiles";
import { expiryOf, type RowContext, titleOf } from "./preview";
import { type Side, SwipeRow } from "./SwipeRow";
import { type ChatActions, useChatActions } from "./useChatActions";
import {
  allChatsQuery,
  archivedQuery,
  type ChatScope,
  searchRows,
  useChatScope,
  useChatSearch,
  useChatWindow,
  useHasChats,
  useRememberRows,
} from "./useChats";
import { leftQuery, useChatWindowWithLeft } from "./withLeft";

interface ListProps {
  collapsed: boolean;
  /** What a new account is led to. */
  firstSteps?: FirstSteps;
}

export function ChatList({ collapsed, firstSteps = {} }: ListProps) {
  const t = useT();
  const { state, reload } = useChatScope();
  switch (state.status) {
    case "loading":
      return <LoadingState />;
    case "failed":
      return <ErrorState title={t("chats.load-failed")} message={userFacingError(state.error)} onRetry={reload} />;
    case "ready":
      if (!state.data) return <NoChats hasChats={false} firstSteps={firstSteps} />;
      return <Chats key={state.data.scopeId} scope={state.data} collapsed={collapsed} firstSteps={firstSteps} />;
  }
}

/** Where a chat's menu is: at the pointer on a desktop. */
interface OpenMenu {
  id: string;
  at: { x: number; y: number };
}

function Chats({ scope, collapsed, firstSteps }: { scope: ChatScope; collapsed: boolean; firstSteps: FirstSteps }) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const folders = useChatFolders(scope.accountIdHex);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const folder = folders.find((entry) => entry.folder.id === folderId);
  const query = folder ? folder.query.chats : allChatsQuery;
  // One field searches the chats and all messages (m-search); opening one ends the search on a phone.
  const messages = useMessageSearch(scope, () => phone && messages.searching.setQuery(""));
  const { query: text, setQuery: setText } = messages.searching;
  const listId = useId();
  // Here, and not in a window: what is under way outlives a change of the folder or the search.
  const actions = useChatActions(scope.scopeId);
  const shared = { scope, collapsed, firstSteps, actions, onOpened: () => phone && setText("") };
  const searching = !collapsed && text.trim() !== "";
  // The Archived row heads the whole list only (s-m-chats-requests), not a folder or a search.
  const whole = query.view === "chats" && query.filter.length === 0;
  // Known here, so that the list under it is drawn again when the row comes or goes.
  const hasArchived = useHasArchived(scope.scopeId, whole);
  const archivedRow = whole && hasArchived && (
    <ArchivedRow collapsed={collapsed} onOpen={() => setArchivedOpen(true)} />
  );

  return (
    <div className="chats" data-testid="chats">
      {!collapsed && (
        <>
          <div className="chat-search">
            <SearchField
              prompt={t("chats.search")}
              query={text}
              onChange={setText}
              {...messageSearchField(messages, listId)}
              data-testid="chat-search"
            />
          </div>
          <div className="chat-filters">
            <ChatFolders
              scope={scope}
              entries={folders}
              selected={folder?.folder.id ?? null}
              onSelect={setFolderId}
            />
          </div>
          <AccountHistoryNotices scopeId={scope.scopeId} />
          <DeviceBanner />
        </>
      )}
      {searching ? (
        <SearchResults {...shared} text={text} messages={messages} listId={listId} />
      ) : (
        <WindowOf key={JSON.stringify(query)} {...shared} query={query} folder={folder} top={archivedRow} />
      )}
      {archivedOpen && <ArchivedPage {...shared} onClose={() => setArchivedOpen(false)} />}
      {actions.departures.map((departure) => (
        <ChatDeparture
          key={departure.id}
          scopeId={scope.scopeId}
          departure={departure}
          onBusy={(on) => actions.departing(departure.id, on)}
          onDone={() => actions.departed(departure.id)}
        />
      ))}
    </div>
  );
}

const archivedLeftQuery = leftQuery(archivedQuery);

/**
 * Follows whether the account has an archived chat, or an archived group it left (such as a declined request): the
 * Archived row is there only then. The left groups are few; the first hundred are looked at.
 */
function useHasArchived(scopeId: string, wanted: boolean): boolean {
  const archived = useChatWindow(scopeId, wanted ? archivedQuery : null, 1);
  const left = useChatWindow(scopeId, wanted ? archivedLeftQuery : null, 100);
  return (archived.list?.rows.length ?? 0) > 0 || (left.list?.rows.some(({ row }) => row.archived) ?? false);
}

/** The first row of the whole list while something is archived; it opens the Archived page (s-m-chats-requests). */
function ArchivedRow({ collapsed, onOpen }: { collapsed: boolean; onOpen: () => void }) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const label = t("chats.archived");
  return (
    <div className="chat-archived-row">
      <button
        type="button"
        className="chat-open"
        aria-label={collapsed ? label : undefined}
        title={collapsed ? label : undefined}
        data-testid="archived-row"
        onClick={onOpen}
      >
        <span className="chat-archived-icon" style={{ "--size": `${collapsed || !phone ? 48 : 52}px` } as CSSProperties}>
          <Icon name="archive" size={22} />
        </span>
        {!collapsed && (
          <>
            <span className="chat-row-text">
              <span className="chat-row-title">{label}</span>
            </span>
            <Icon name="chevron-right" size={18} />
          </>
        )}
      </button>
    </div>
  );
}

/**
 * The archived chats over the list, under a back header (s-m-archived): the same rows and actions as the list's. Back
 * closes it; on a phone, only while no chat is open over it.
 */
function ArchivedPage({ onClose, ...shared }: Omit<WindowProps, "onOpened"> & { onOpened: () => void; onClose: () => void }) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const { items } = useNavigation();
  const title = t("chats.archived");
  return (
    <section className="chat-archived-page" aria-label={title} data-testid="archived-page">
      {(!phone || items.chats === null) && <BackStep onBack={onClose} />}
      <header className="chat-archived-header">
        <BackButton data-testid="archived-back" onClick={onClose} />
        {!shared.collapsed && <h2>{title}</h2>}
      </header>
      <WindowOf {...shared} query={archivedQuery} archived />
    </section>
  );
}

interface WindowProps {
  scope: ChatScope;
  collapsed: boolean;
  firstSteps: FirstSteps;
  actions: ChatActions;
  /** The user opened a chat. */
  onOpened: () => void;
}

/** What the field found: the chats, then the messages (m-search). */
interface Found {
  truncated: boolean;
  /** The Messages section; `alone` when no chat matched. */
  messages: (alone: boolean) => ReactNode;
}

function SearchResults({
  text,
  messages,
  listId,
  ...shared
}: WindowProps & { text: string; messages: MessageSearch; listId: string }) {
  const t = useT();
  const { search, retry } = useChatSearch(shared.scope.scopeId, text);
  const matches = (alone: boolean) => <MessageMatches search={messages} listId={listId} alone={alone} />;
  if (search.phase === "searching") return <LoadingState label={t("chats.searching")} />;
  if (search.phase === "failed") {
    return (
      <div className="chat-search-results">
        <ErrorState title={t("chats.search-failed")} onRetry={retry} />
        {matches(false)}
      </div>
    );
  }
  if (!search.query && !search.left) return <div className="chat-search-results">{matches(true)}</div>;
  return (
    <WindowOf
      {...shared}
      query={search.query}
      left={search.left}
      initialRows={searchRows}
      found={{ truncated: search.truncated, messages: matches }}
    />
  );
}

function WindowOf({
  scope,
  collapsed,
  firstSteps,
  actions,
  onOpened,
  query,
  left = query && leftQuery(query),
  initialRows = null,
  found,
  folder,
  archived = false,
  top,
}: WindowProps & {
  /** The chats; nothing when a search matched only left groups. */
  query: ChatListViewQuery | null;
  /** The left groups shown among the chats; by default those the same filter matches. */
  left?: ChatListViewQuery | null;
  initialRows?: number | null;
  found?: Found;
  folder?: FolderEntry;
  /** The Archived page's rows: the archived chats and the archived groups you left. */
  archived?: boolean;
  /** Above the first row: the Archived row. */
  top?: ReactNode;
}) {
  const t = useT();
  // Over the Archived view (the page, or an archived folder) the left groups that are archived; else those that are not.
  const chats = useChatWindowWithLeft(scope.scopeId, query, left, {
    initialRows,
    archived: archived || query?.view === "archived",
  });
  const { list, error } = chats;
  useRememberRows(scope.scopeId, list?.rows);
  useWarmPeerProfiles(list?.rows);
  const context = useRowContext(scope, list?.rows ?? []);
  const rowActions = useRowActions({ actions, collapsed, rows: list?.rows ?? [], context, onOpened });

  if (!list) {
    if (error === undefined) return <LoadingState />;
    return <ErrorState title={t("chats.load-failed")} message={userFacingError(error)} onRetry={chats.retry} />;
  }
  const empty = list.rows.length === 0 && !list.hasMoreBefore && !list.hasMoreAfter;
  return (
    <>
      {empty ? (
        found ? (
          <div className="chat-search-results">{found.messages(true)}</div>
        ) : folder ? (
          !collapsed && <FolderEmpty entry={folder} />
        ) : (
          <>
            {top}
            {!collapsed && <EmptyList scope={scope} archived={archived} firstSteps={firstSteps} />}
          </>
        )
      ) : (
        <ChatRows
          list={list}
          window={chats}
          label={t(archived ? "chats.archived" : "chats.title")}
          heading={found ? <ChatMatchesHeading /> : top}
          renderRow={rowActions.render}
          onScroll={rowActions.closeSwipe}
          notice={
            <>
              {found?.truncated && !list.hasMoreAfter && <p className="chat-note">{t("chats.search-truncated")}</p>}
              {error !== undefined && (
                <p className="chat-note" role="alert" data-testid="page-error">
                  {userFacingError(error)}
                </p>
              )}
              {found && !list.hasMoreAfter && found.messages(false)}
            </>
          }
        />
      )}
      {rowActions.overlays}
    </>
  );
}

/** The time goes on: rows say how old their message is, and stop showing one that expired. */
function useRowContext(scope: ChatScope, rows: PresentedChatRow[]): RowContext {
  const t = useT();
  const { locale } = useLanguage();
  const [now, setNow] = useState(() => new Date());
  const expiries = rows.flatMap((chat) => expiryOf(chat) ?? []).filter((at) => at > now.getTime());
  const next = Math.min(now.getTime() + 30_000, ...expiries);
  useEffect(() => {
    const timer = setTimeout(() => setNow(new Date()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next]);
  // A direct chat with somebody blocked does not show their last message.
  const blockedAccountIds = useBlockedAccountIds(scope.scopeId);
  return { ownAccountIdHex: scope.accountIdHex, now, locale, t, blockedAccountIds };
}

function useRowActions({
  actions,
  collapsed,
  rows,
  context,
  onOpened,
}: {
  actions: ChatActions;
  collapsed: boolean;
  rows: PresentedChatRow[];
  context: RowContext;
  onOpened: () => void;
}) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const { navigation } = useApp();
  const { items } = useNavigation();
  const { busy, perform, mute, depart } = actions;
  const [swiped, setSwiped] = useState<{ id: string; side: Side } | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [muting, setMuting] = useState<{ id: string; title: string } | null>(null);
  /** Each row's ⋯ button, by chat: its menu opens below it. */
  const moreButtons = useRef(new Map<string, HTMLButtonElement>());

  const find = (id: string) => rows.find(({ row }) => row.groupIdHex === id);
  const act = (chat: PresentedChatRow, action: ChatAction) => {
    const id = chat.row.groupIdHex;
    if (action === "mute") setMuting({ id, title: titleOf(chat, t) });
    else if (action === "leave" || action === "delete") depart({ id, action, lifecycle: groupLifecycle(chat.row) });
    else void perform(action, chat.row);
  };

  const render = (chat: PresentedChatRow) => {
    const id = chat.row.groupIdHex;
    const title = titleOf(chat, t);
    const working = busy.has(id);
    const selected = items.chats === id;
    const showMenu = (at: { x: number; y: number }) => {
      if (working || menuActions(chat).length === 0) return;
      setSwiped(null);
      setMenu({ id, at });
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      // The keyboard's menu key has no place of its own.
      const box = event.currentTarget.getBoundingClientRect();
      const byKey = event.clientX === 0 && event.clientY === 0;
      showMenu(byKey ? { x: box.left + 24, y: box.bottom - 8 } : { x: event.clientX, y: event.clientY });
    };
    return (
      <SwipeRow
        leading={leadingActions(chat)}
        trailing={trailingActions(chat)}
        open={swiped?.id === id ? swiped.side : null}
        disabled={working || collapsed || !phone}
        onOpen={(side) => setSwiped(side && { id, side })}
        onAction={(action) => act(chat, action)}
        onHold={() => showMenu({ x: 0, y: 0 })}
      >
        <div
          className={classes("chat-row", selected && "chat-selected", menu?.id === id && "chat-menu-open")}
          onContextMenu={onContextMenu}
        >
          <button
            type="button"
            className="chat-open"
            aria-current={selected || undefined}
            aria-label={collapsed ? title : undefined}
            title={collapsed ? title : undefined}
            data-testid={`chat-${id}`}
            onClick={() => {
              if (working) return;
              setSwiped(null);
              navigation.select(id);
              onOpened();
            }}
          >
            {collapsed ? <CollapsedChatRow chat={chat} /> : <ChatRow chat={chat} context={context} busy={working} />}
          </button>
          {!collapsed && (
            <span className="chat-more">
              <IconButton
                icon="more"
                size={20}
                label={t("chats.actions", { title })}
                popup={phone ? "dialog" : "menu"}
                data-testid={`more-${id}`}
                ref={(button) => {
                  if (button) moreButtons.current.set(id, button);
                  else moreButtons.current.delete(id);
                }}
                onClick={() => {
                  const box = moreButtons.current.get(id)?.getBoundingClientRect();
                  showMenu({ x: box?.left ?? 0, y: box?.bottom ?? 0 });
                }}
              />
            </span>
          )}
        </div>
      </SwipeRow>
    );
  };

  const target = menu && find(menu.id);
  const shared = target && {
    title: titleOf(target, t),
    actions: menuActions(target),
    onAction: (action: ChatAction) => act(target, action),
    onClose: () => setMenu(null),
  };
  const overlays = (
    <>
      {shared && menu && (phone ? <ChatActionSheet {...shared} /> : <ChatContextMenu {...shared} at={menu.at} />)}
      {muting && (
        <MutePicker
          title={muting.title}
          onChoose={(duration) => void mute(muting.id, duration)}
          onClose={() => setMuting(null)}
        />
      )}
    </>
  );
  return { render, overlays, closeSwipe: () => setSwiped(null) };
}

function EmptyList({ scope, archived, firstSteps }: { scope: ChatScope; archived: boolean; firstSteps: FirstSteps }) {
  const t = useT();
  const hasChats = useHasChats(scope.scopeId);
  if (!archived) return hasChats === null ? null : <NoChats hasChats={hasChats} firstSteps={firstSteps} />;
  // The last archived chat was taken out while the page is open.
  return (
    <div className="chat-empty">
      <EmptyState icon="archive" title={t("chats.empty-archived")}>
        {t("chats.empty-archived-hint")}
      </EmptyState>
    </div>
  );
}

/** On a desktop the pane says that there are no chats, so that the window says it once; not when some are put away. */
function NoChats({ hasChats, firstSteps }: { hasChats: boolean; firstSteps: FirstSteps }) {
  const t = useT();
  const phone = useLayout().columns === 1;
  return (
    <>
      {!hasChats && <FirstRun {...firstSteps} />}
      {(phone || hasChats) && (
        <div className="chat-empty">
          <EmptyState icon="message" title={t("chats.empty")}>
            {t("chats.empty-hint")}
          </EmptyState>
        </div>
      )}
    </>
  );
}
