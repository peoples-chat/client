// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift and, for a desktop,
// whitenoise-mac/whitenoise-mac/Views/SidebarViews.swift (ChatListDrawerView), drawn as m-chats and d-chats; its search
// field also searches all messages (whitenoise-mac/.../Features/ChatList/SidebarGlobalSearchView.swift), drawn as m-search
import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useApp, useListView, useNavigation } from "../../app/context";
import type { ChatListViewQuery, PresentedChatRow } from "../../backend/backend";
import { type MessageKey, useLanguage, useT, userFacingError } from "../../i18n";
import { useLayout } from "../../shell/layout";
import {
  classes,
  EmptyState,
  ErrorState,
  IconButton,
  type IconName,
  LoadingState,
  SearchField,
} from "../../ui";
import { DeviceBanner } from "../devices/DeviceBanner";
import { BringChatsCard, useBringChatsDue } from "../devices/NewDeviceOffer";
import { RadioBanner } from "../radio/chat";
import { RadioChannelList } from "../radio/ChannelList";
import { radioConnected, useRadioLive } from "../radio/live";
import { bannerOf } from "../devices/store";
import { useDeviceLinks } from "../devices/useDeviceLinks";
import {
  ChatMatchesHeading,
  MessageMatches,
  type MessageSearch,
  messageSearchField,
  useMessageSearch,
} from "../search/GlobalSearch";
import { useBlockedAccountIds } from "../safety/blockList";
import { AccountHistoryNotices, useHistoryNotices } from "../safety/HistoryNotices";
import { accountNotices } from "../safety/rules";
import { groupLifecycle } from "../groups/lifecycle/disband";
import { type ChatAction, leadingActions, menuActions, trailingActions } from "./actions";
import { ChatDeparture } from "./ChatDeparture";
import { type ChatFilter, ChatFilterChips, type ChatsFilter, filterQueries, forgetOldFolders } from "./ChatFilter";
import { useArchiveMutedChats } from "./keepMutedArchived";
import { ChatActionSheet, ChatContextMenu, MutePicker } from "./ChatMenu";
import { ChatRow, CollapsedChatRow } from "./ChatRow";
import { ChatRows } from "./ChatRows";
import { NotificationsOffCard, useNotificationsOffCard } from "../notifications/NotificationsOffCard";
import "./chats.css";
import { PEOPLE_CARD_UNTIL, type PeopleCard, useOtherChats, usePeopleCard } from "./dayOne";
import { type FirstSteps, GetSetUp, PeopleCardView } from "./FirstRun";
import { BackupCard, useBackupCard } from "./BackupCard";
import { firstCard } from "./listCard";
import { useWarmPeerProfiles } from "./peerProfiles";
import { useNotesToSelf } from "./useNoteToSelf";
import { expiryOf, type RowContext, titleOf } from "./preview";
import { type Side, SwipeRow } from "./SwipeRow";
import { type ChatActions, useChatActions } from "./useChatActions";
import { type ChatScope, searchRows, useChatScope, useChatSearch, useRememberRows } from "./useChats";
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
      if (!state.data) return <NoProfile />;
      return <Chats key={state.data.scopeId} scope={state.data} collapsed={collapsed} firstSteps={firstSteps} />;
  }
}

/** Where a chat's menu is: at the pointer on a desktop, by the row or button it belongs to. */
interface OpenMenu {
  id: string;
  at: { x: number; y: number };
  anchor: Element | null;
}

/**
 * The first days of a profile (#396): the card about people while it has fewer than three chats besides its note to self,
 * when the list's one card is it (#409); and "Get set up" while the note is its only chat.
 */
function useDayOne(scope: ChatScope) {
  const others = useOtherChats(scope.scopeId);
  const card = usePeopleCard(scope.scopeId);
  return {
    others,
    card: others !== null && others < PEOPLE_CARD_UNTIL ? card : null,
    setUp: others === 0,
  };
}

/** The card about people can be acted on: without its step it is not shown. */
const peopleCardActs = (card: PeopleCard | null, steps: FirstSteps) =>
  card !== null && (card.type === "out" ? steps.shareAgain !== undefined : steps.invite !== undefined);

function Chats({ scope, collapsed, firstSteps }: { scope: ChatScope; collapsed: boolean; firstSteps: FirstSteps }) {
  const t = useT();
  const phone = useLayout().columns === 1;
  const history = useHistoryNotices(scope.scopeId);
  const deviceDue = bannerOf(useDeviceLinks().links) !== null;
  const bringChats = useBringChatsDue();
  const dayOne = useDayOne(scope);
  const notificationsOff = useNotificationsOffCard();
  const backup = useBackupCard(scope);
  const [filter, setFilter] = useState<ChatFilter>("all");
  // Radio channels is a chip while a radio is connected; when it goes, the list goes back to All (#510).
  const radio = radioConnected(useRadioLive());
  useEffect(() => {
    if (!radio) setFilter((chosen) => (chosen === "radio" ? "all" : chosen));
  }, [radio]);
  // A collapsed list has no chips, so it shows every chat rather than a filter it cannot name.
  const shown: ChatFilter = collapsed || (filter === "radio" && !radio) ? "all" : filter;
  useListView(shown !== "all", () => setFilter("all"));
  useEffect(() => forgetOldFolders(), []);
  // "Keep muted chats archived" (Chats and storage) is applied here, where the chats are shown.
  useArchiveMutedChats(scope.scopeId);
  // One field searches the chats and all messages (m-search); opening one ends the search on a phone.
  const messages = useMessageSearch(scope, () => phone && messages.searching.setQuery(""));
  const { query: text, setQuery: setText } = messages.searching;
  const listId = useId();
  // Here, and not in a window: what is under way outlives a change of the folder or the search.
  const actions = useChatActions(scope.scopeId);
  const searching = !collapsed && text.trim() !== "";
  // One card, the first that is due (#409); the card about people is not shown while searching.
  const card = firstCard({
    device: deviceDue,
    history: accountNotices(history.notices).length > 0,
    people: !searching && peopleCardActs(dayOne.card, firstSteps),
    notifications: notificationsOff.due,
    backup: backup.due,
    bringChats,
  });
  const setUp = !collapsed && dayOne.setUp ? <GetSetUp {...firstSteps} /> : null;
  const shared = { scope, collapsed, setUp, others: dayOne.others, actions, onOpened: () => phone && setText("") };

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
            <ChatFilterChips selected={shown} onSelect={setFilter} radio={radio} />
          </div>
          <RadioBanner />
          <DeviceBanner shown={card === "device"} />
          {card === "history" && <AccountHistoryNotices history={history} />}
          {card === "people" && dayOne.card && <PeopleCardView card={dayOne.card} steps={firstSteps} />}
          {card === "notifications" && <NotificationsOffCard card={notificationsOff} />}
          {card === "backup" && <BackupCard card={backup} />}
          {card === "bringChats" && <BringChatsCard />}
        </>
      )}
      {searching ? (
        <SearchResults {...shared} text={text} messages={messages} listId={listId} />
      ) : shown === "radio" ? (
        <RadioChannelList onOpened={shared.onOpened} />
      ) : (
        <WindowOf key={shown} {...shared} query={filterQueries[shown]} filter={shown} />
      )}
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

interface WindowProps {
  scope: ChatScope;
  collapsed: boolean;
  /** "Get set up", under All while the note to self is the only chat; nothing otherwise. */
  setUp: ReactNode;
  /** Chats besides the note to self, up to three; `null` while not known. */
  others: number | null;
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
  setUp,
  others,
  actions,
  onOpened,
  query,
  left = query && leftQuery(query),
  initialRows = null,
  found,
  filter = "all",
}: WindowProps & {
  /** The chats; nothing when a search matched only left groups. */
  query: ChatListViewQuery | null;
  /** The left groups shown among the chats; by default those the same filter matches. */
  left?: ChatListViewQuery | null;
  initialRows?: number | null;
  found?: Found;
  /** The chosen chip, for the list's name and what it says when empty. */
  filter?: ChatsFilter;
}) {
  const t = useT();
  const archived = filter === "archived";
  // Under Archived the left groups that are archived (a declined request is); else those that are not.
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
  // Under the note to self, the only chat of a new profile (m-chats-first, #395 and #396).
  const firstDay = filter === "all" && !found && !list.hasMoreAfter ? setUp : null;
  return (
    <>
      {empty ? (
        found ? (
          <div className="chat-search-results">{found.messages(true)}</div>
        ) : (
          !collapsed && <EmptyList filter={filter} others={others} setUp={setUp} />
        )
      ) : (
        <ChatRows
          list={list}
          window={chats}
          label={t(archived ? "chats.archived" : "chats.title")}
          heading={found ? <ChatMatchesHeading /> : undefined}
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
              {firstDay}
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
  // A timer may fire a little before the clock reaches its time (#489): each tick sets the next one, also for the same
  // moment, so the message still goes once that moment has come.
  useEffect(() => {
    const timer = setTimeout(() => setNow(new Date()), Math.max(0, next - Date.now()));
    return () => clearTimeout(timer);
  }, [next, now]);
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
  // The note to self is not left (#395).
  const notes = useNotesToSelf(rows);
  const options = (chat: PresentedChatRow) => ({ noteToSelf: notes.has(chat.row.groupIdHex) });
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
    const showMenu = (at: { x: number; y: number }, anchor: Element | null = null) => {
      if (working || menuActions(chat, options(chat)).length === 0) return;
      setSwiped(null);
      setMenu({ id, at, anchor });
    };
    const onContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      // The keyboard's menu key has no place of its own.
      const row = event.currentTarget;
      const box = row.getBoundingClientRect();
      const byKey = event.clientX === 0 && event.clientY === 0;
      showMenu(byKey ? { x: box.left + 24, y: box.bottom - 8 } : { x: event.clientX, y: event.clientY }, row);
    };
    return (
      <SwipeRow
        leading={leadingActions(chat)}
        trailing={trailingActions(chat, options(chat))}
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
                emphasis="secondary"
                size={20}
                label={t("chats.actions", { title })}
                popup={phone ? "dialog" : "menu"}
                data-testid={`more-${id}`}
                ref={(button) => {
                  if (button) moreButtons.current.set(id, button);
                  else moreButtons.current.delete(id);
                }}
                onClick={() => {
                  const button = moreButtons.current.get(id) ?? null;
                  const box = button?.getBoundingClientRect();
                  showMenu({ x: box?.left ?? 0, y: box?.bottom ?? 0 }, button);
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
    actions: menuActions(target, options(target)),
    onAction: (action: ChatAction) => act(target, action),
    onClose: () => setMenu(null),
  };
  const overlays = (
    <>
      {shared && menu && (phone ? <ChatActionSheet {...shared} /> : <ChatContextMenu {...shared} at={menu.at} anchor={menu.anchor} />)}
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

/** An empty filter says so in words (ChatsListView.swift's empty filters); All says there are no chats at all. */
const emptyFilters = {
  direct: { icon: "user", title: "chats.empty-direct", hint: null },
  groups: { icon: "users", title: "chats.empty-groups", hint: null },
  archived: { icon: "archive", title: "chats.empty-archived", hint: "chats.empty-archived-hint" },
} as const satisfies Record<Exclude<ChatsFilter, "all">, { icon: IconName; title: MessageKey; hint: MessageKey | null }>;

/**
 * A signed-in profile's All is never "No chats yet" (#396): while the note to self is the only chat, or there is none yet,
 * "Get set up"; when every chat is archived, that they are.
 */
function EmptyList({ filter, others, setUp }: { filter: ChatsFilter; others: number | null; setUp: ReactNode }) {
  const t = useT();
  if (filter === "all") {
    if (others === null) return null;
    if (others === 0) return setUp;
    return (
      <div className="chat-empty" data-testid="list-all-archived">
        <EmptyState icon="archive" title={t("chats.empty-all-archived")}>
          {t("chats.empty-all-archived-hint")}
        </EmptyState>
      </div>
    );
  }
  const { icon, title, hint } = emptyFilters[filter];
  return (
    <div className="chat-empty" data-testid={`list-filter-empty-${filter}`}>
      <EmptyState icon={icon} title={t(title)}>
        {hint && t(hint)}
      </EmptyState>
    </div>
  );
}

/** Nobody is signed in: the list has nothing of anybody's. A signed-in profile never sees this. */
function NoProfile() {
  const t = useT();
  return (
    <div className="chat-empty">
      <EmptyState icon="message" title={t("chats.empty")}>
        {t("chats.empty-hint")}
      </EmptyState>
    </div>
  );
}
