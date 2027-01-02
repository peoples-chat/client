// SPDX-License-Identifier: AGPL-3.0-only
// The rules of the window are those of MDK v0.19.0: crates/marmot-app/src/runtime/chat_list_window.rs.
import type {
  ChannelId,
  ChatListAnchorOutcome,
  ChatListPageDirection,
  ChatListRow,
  ChatListView,
  ChatListViewQuery,
  ChatListWindowUpdate,
  ChatNotificationSettings,
  ChatSearchFound,
  ChatsShown,
  ChatsTab,
  CommandError,
  FirstDays,
  MuteDuration,
  OpenCommandResult,
  OpenError,
  PresentedChatRow,
} from "../../backend";
import { changeRecord, recordOf } from "../backups";
import { type FakeChat, inListOrder, matches, noteToSelfName, presented, queryRefusal } from "../chats";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { COUNTED_ROWS, PEOPLE_CARD_UNTIL, peopleCard } from "../firstDays";
import { applyChange } from "../groups";
import { WINDOW_IN_FLIGHT } from "../subscriptions";

const FIRST_ROWS = 50;
const MOST_ROWS = 200;

interface Position {
  limit: number;
  anchor: string | null;
  before: number;
}

/** The groups the account left that a window shows among its chats: those `query` matches, archived or not. */
interface LeftShown {
  query: ChatListViewQuery;
  archived: boolean;
}

interface Window {
  accountIdHex: string;
  query: ChatListViewQuery;
  left: LeftShown | null;
  generation: string;
  sequence: number;
  /** The first sequence that shows what the latest command moved to. */
  viewport: number;
  position: Position;
  shown: Shown;
  /** What the front end was sent last: an update that waited goes out as the change from it. */
  sent: PresentedChatRow[];
}

interface Shown {
  rows: PresentedChatRow[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  anchor: ChatListAnchorOutcome;
}

const refused = (error: OpenError): { status: "error"; error: OpenError } => ({ status: "error", error });

/** What a chat's read state is in its row. */
const readFields = [
  "unreadCount",
  "hasUnread",
  "manuallyMarkedUnread",
  "unreadMentionCount",
  "unreadMention",
  "firstUnreadMessageIdHex",
  "lastReadMessageIdHex",
  "lastReadTimelineAt",
] as const satisfies readonly (keyof ChatListRow)[];

const HOUR = 60 * 60_000;
/** As the core's `MuteDuration::until`. */
const muteLengths: Record<MuteDuration, number | null> = {
  oneHour: HOUR,
  eightHours: 8 * HOUR,
  oneWeek: 7 * 24 * HOUR,
  indefinitely: null,
};

/** As the core's `ChatsTab::query`: a group is a chat that is not direct. */
const tabQueries: Record<ChatsTab, ChatListViewQuery> = {
  all: { view: "chats", filter: [] },
  direct: { view: "chats", filter: [{ type: "condition", condition: "direct" }] },
  groups: {
    view: "chats",
    filter: [
      { type: "not", child: 1 },
      { type: "condition", condition: "direct" },
    ],
  },
  archived: { view: "archived", filter: [] },
};

/** The muted chats among the active ones. */
const mutedChats: ChatListViewQuery = { view: "chats", filter: [{ type: "condition", condition: "muted" }] };

/** How many of the newest chats of each view a first real chat is looked for in (`chats/list/real_chat.rs`). */
const LOOKED_AT = 12;

/** A window of no chats. */
const noChats: ChatListViewQuery = { view: "chats", filter: [{ type: "groupIds", groupIds: [] }] };

/** The core's limits on a search (chats/list/search.rs). */
const MAX_SHOWN_MATCHES = 500;
const MAX_SEARCH_BYTES = 512;

/** The text cut to at most `limit` bytes of UTF-8, never inside a grapheme. */
function truncated(text: string, limit: number): string {
  const encoder = new TextEncoder();
  let result = "";
  let bytes = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    bytes += encoder.encode(segment).length;
    if (bytes > limit) break;
    result += segment;
  }
  return result;
}

export const chats = ((context: FakeContext) => {
  const { subscriptions, runtime, groups, conversations, seedChats, safety } = context;
  const accounts = new Map<string, FakeChat[]>();
  const windows = new Map<string, Window>();
  let generations = 0;

  /** The account's chats, with the mutes that ended taken off, and the muted ones archived while the device asks for it. */
  function chatsOf(accountIdHex: string): FakeChat[] {
    const known = accounts.get(accountIdHex) ?? seedChats(accountIdHex);
    accounts.set(accountIdHex, known);
    for (const chat of known) {
      if (chat.row.mutedUntilMs !== null && chat.row.mutedUntilMs <= Date.now()) {
        chat.row = { ...chat.row, muted: false, mutedUntilMs: null };
      }
    }
    // As the core's `chats/list/muted.rs`: while the device asks for it, the muted chats among the active ones are
    // archived, as soon as they are seen.
    const muted = context.kept.settings.keepMutedArchived ? known.filter((chat) => matches(chat, mutedChats)) : [];
    for (const chat of muted) chat.row = { ...chat.row, archived: true };
    const unpinned = new Set(muted.filter(({ row }) => row.pinned).map(({ row }) => row.groupIdHex));
    if (unpinned.size > 0) pin(accountIdHex, pinned(accountIdHex).filter((id) => !unpinned.has(id)));
    return known;
  }

  /** MDK keeps a request from somebody the account blocked, hidden (marmot-app README, "Pending invitations from blocked inviters"). */
  function hiddenRequests(accountIdHex: string): Set<string> {
    const blocked = new Set(safety.blocked(accountIdHex).users.map(({ publicKey }) => publicKey.toLowerCase()));
    if (blocked.size === 0) return new Set();
    const welcomers = new Map(groups.of(accountIdHex).map((group) => [group.groupIdHex, group.welcomer]));
    const hidden = chatsOf(accountIdHex).filter(({ row, presentation }) => {
      const from = presentation.peerId ?? welcomers.get(row.groupIdHex) ?? null;
      return row.pendingConfirmation && from !== null && blocked.has(from.toLowerCase());
    });
    return new Set(hidden.map(({ row }) => row.groupIdHex));
  }

  /** As the core's `is_note_to_self`: that name, and the account alone in it. */
  function isNoteToSelf(accountIdHex: string, { row }: FakeChat) {
    if (row.groupName !== noteToSelfName) return false;
    const members = groups.of(accountIdHex).find((group) => group.groupIdHex === row.groupIdHex)?.memberIds ?? [];
    return members.length === 1 && members[0]?.toLowerCase() === accountIdHex.toLowerCase();
  }

  /** As the core's `RowNames`: the account, and what it calls people. */
  const namesOf = (accountIdHex: string) => ({
    own: accountIdHex.toLowerCase(),
    nicknames: Object.fromEntries(context.kept.names.get(accountIdHex.toLowerCase()) ?? []),
  });

  /** What `query` matches, with the left groups of `left` among them in MDK's order (the core's `with_left.rs`). */
  function found(accountIdHex: string, query: ChatListViewQuery, left: LeftShown | null = null) {
    const hidden = hiddenRequests(accountIdHex);
    const departed = (chat: FakeChat) => left !== null && chat.row.archived === left.archived && matches(chat, left.query);
    const shown = (chat: FakeChat) => matches(chat, query) || departed(chat);
    return inListOrder(chatsOf(accountIdHex).filter((chat) => !hidden.has(chat.row.groupIdHex) && shown(chat)));
  }

  function read(
    accountIdHex: string,
    { query, left }: Pick<Window, "query" | "left">,
    position: Position,
    prior: PresentedChatRow[],
  ): Shown {
    const shown = (chat: FakeChat) => {
      const view = matches(chat, query) ? query.view : "left";
      return presented(chat, view, isNoteToSelf(accountIdHex, chat), namesOf(accountIdHex));
    };
    const all = found(accountIdHex, query, left).map(shown);
    const index = (id: string) => all.findIndex((row) => row.row.groupIdHex === id);
    const ids = prior.map((row) => row.row.groupIdHex);
    let anchor: ChatListAnchorOutcome = { type: "top" };
    let start = 0;
    if (position.anchor !== null) {
      const place = ids.indexOf(position.anchor);
      const nearest = place < 0 ? [] : [...ids.slice(place + 1), ...ids.slice(0, place).reverse()];
      const kept = [position.anchor, ...nearest].find((id) => index(id) >= 0);
      if (kept === undefined) {
        anchor = { type: "reset" };
      } else {
        start = Math.max(0, index(kept) - position.before);
        anchor = {
          type: kept === position.anchor ? "retained" : "recovered",
          groupIdHex: kept,
          index: index(kept) - start,
        };
      }
    }
    return {
      rows: all.slice(start, start + position.limit),
      hasMoreBefore: start > 0,
      hasMoreAfter: start + position.limit < all.length,
      anchor,
    };
  }

  /** What changed from `before`, as Rust's `ChatListDiff` says it. */
  function difference(window: Window, before: PresentedChatRow[]): ChatListWindowUpdate {
    const { rows, hasMoreBefore, hasMoreAfter, anchor } = window.shown;
    const earlier = new Map(before.map((row) => [row.row.groupIdHex, JSON.stringify(row)]));
    const order = rows.map((row) => row.row.groupIdHex);
    return {
      subscriptionGeneration: window.generation,
      sequence: String(window.sequence),
      view: window.query.view,
      order,
      upserts: rows.filter((row) => earlier.get(row.row.groupIdHex) !== JSON.stringify(row)),
      removed: [...earlier.keys()].filter((id) => !order.includes(id)).sort(),
      hasMoreBefore,
      hasMoreAfter,
      anchor,
    };
  }

  /** What changed since the front end was last sent the window, which it is sent now. */
  function sent(window: Window): ChatListWindowUpdate {
    const update = difference(window, window.sent);
    window.sent = window.shown.rows;
    return update;
  }

  /** Reads a window again and sends it when it changed, or when a command asked for it. */
  function replace(subId: string, window: Window, position: Position, commanded: boolean) {
    const before = window.shown;
    const shown = read(window.accountIdHex, window, position, before.rows);
    const moved = JSON.stringify(position) !== JSON.stringify(window.position);
    window.position =
      shown.anchor.type === "retained" || shown.anchor.type === "recovered"
        ? { ...position, anchor: shown.anchor.groupIdHex, before: shown.anchor.index }
        : { ...position, anchor: null, before: 0 };
    if (!commanded && JSON.stringify(shown) === JSON.stringify(before)) return;
    window.shown = shown;
    window.sequence += 1;
    if (moved) window.viewport = window.sequence;
    subscriptions.sendUpdate(subId, { latest: () => sent(window) });
  }

  /**
   * As the core's `chats/list/real_chat.rs`: the profile's first real chat, a chat besides the note to self with a
   * message in it among the newest active or archived ones, is recorded once, and told.
   */
  function lookForRealChat(accountIdHex: string) {
    const { backups } = context.kept;
    const record = recordOf(backups, accountIdHex);
    if (record.realChatAt !== null || record.backedUp !== null) return;
    const newest = (view: "chats" | "archived") => found(accountIdHex, { view, filter: [] }).slice(0, LOOKED_AT);
    const real = [...newest("chats"), ...newest("archived")].some(
      (chat) => chat.row.lastMessage !== null && !isNoteToSelf(accountIdHex, chat),
    );
    if (real && changeRecord(backups, accountIdHex, (known) => ({ ...known, realChatAt: Date.now() }))) {
      context.emit("profileBackupChanged", { accountIdHex });
    }
  }

  /** What follows each account's first days: told when its chats or its invites change (the core's `first_days.rs`). */
  const firstDays = new Map<string, { accountIdHex: string; again: () => void }>();

  /** As the core's `first_days::others`: the newest chats of each view besides the note to self, up to three. */
  function othersOf(accountIdHex: string) {
    const newest = (view: "chats" | "archived") => found(accountIdHex, { view, filter: [] }).slice(0, COUNTED_ROWS);
    const others = [...newest("chats"), ...newest("archived")].filter((chat) => !isNoteToSelf(accountIdHex, chat));
    return Math.min(others.length, PEOPLE_CARD_UNTIL);
  }

  /** What the account's first days show now, and when the card changes by itself. */
  function firstDaysOf(accountIdHex: string): { days: FirstDays; next: number | null } {
    const others = othersOf(accountIdHex);
    const { card, next } = peopleCard(context.invites.list(accountIdHex), Date.now());
    const shown = others < PEOPLE_CARD_UNTIL;
    return { days: { others, card: shown ? card : null }, next: shown ? next : null };
  }

  function againFor(accountIdHex: string) {
    for (const follower of [...firstDays.values()]) if (follower.accountIdHex === accountIdHex) follower.again();
  }
  context.invites.onChange(againFor);

  function refresh(accountIdHex: string) {
    lookForRealChat(accountIdHex);
    againFor(accountIdHex);
    const open = new Set(subscriptions.openSubscriptions().map(({ subId }) => subId));
    for (const [subId, window] of windows) {
      if (!open.has(subId)) windows.delete(subId);
      else if (window.accountIdHex === accountIdHex) replace(subId, window, window.position, false);
    }
  }

  groups.onChange((accountIdHex, change) => {
    const known = chatsOf(accountIdHex).find(({ row }) => row.groupIdHex === change.groupIdHex);
    if (change.created) chatsOf(accountIdHex).push({ ...change.created });
    if (known && change.removed) chatsOf(accountIdHex).splice(chatsOf(accountIdHex).indexOf(known), 1);
    else if (known) {
      applyChange(known, change);
      const answered = known.preview.type === "invitation" && !known.row.pendingConfirmation;
      if (answered) known.preview = { type: known.row.lastMessage ? "message" : "empty" };
    }
    refresh(accountIdHex);
  });

  safety.onBlockedChange(refresh);
  context.kept.settingsChanged.push(() => {
    for (const accountIdHex of accounts.keys()) refresh(accountIdHex);
  });
  // What the account calls people names its rows (the core's `Renaming`).
  context.kept.namesChanged.push((owner) => {
    const accounts = new Set([...windows.values()].map(({ accountIdHex }) => accountIdHex));
    for (const accountIdHex of accounts) if (accountIdHex.toLowerCase() === owner) refresh(accountIdHex);
  });

  // MDK keeps one read state for a chat: what its conversation marked as read shows in the list too.
  conversations.onChange((accountIdHex, groupIdHex) => {
    const known = chatsOf(accountIdHex).find(({ row }) => row.groupIdHex === groupIdHex);
    const conversation = conversations.of(accountIdHex, groupIdHex);
    // A chat that had no message shows its first one (#410: the first real chat). Later ones leave the row as seeded.
    const first = conversation?.messages.at(-1)?.timeline;
    if (known && known.row.lastMessage === null && first) {
      known.row = {
        ...known.row,
        lastMessage: {
          groupSystem: null,
          messageIdHex: first.messageIdHex,
          sender: first.sender,
          senderDisplayName: null,
          plaintext: first.plaintext,
          kind: 9,
          sticker: null,
          timelineAt: first.timelineAt,
          retentionSeconds: 0,
          retentionExpiresAt: null,
          deleted: false,
          deletionSource: "unknown",
          attachmentKind: null,
          attachmentCount: 0,
          deliveryState: "notApplicable",
          radio: null,
        },
        activitySortAt: Math.max(known.row.activitySortAt, first.timelineAt),
      };
      if (known.preview.type === "empty") known.preview = { type: "message" };
      refresh(accountIdHex);
    }
    const read = conversation?.row;
    if (!known || !read || readFields.every((field) => known.row[field] === read[field])) return;
    known.row = { ...known.row, ...Object.fromEntries(readFields.map((field) => [field, read[field]])) };
    refresh(accountIdHex);
  });

  function command(subId: string, sequence: string, move: (window: Window) => Position | CommandError) {
    const window = windows.get(subId);
    if (!window || !subscriptions.openSubscriptions().some((open) => open.subId === subId)) {
      return fail({ code: "ChatWindowClosed" });
    }
    if (Number(sequence) < window.viewport || Number(sequence) > window.sequence) return fail({ code: "ChatWindowStale" });
    const next = move(window);
    if ("code" in next) return fail(next);
    replace(subId, window, next, true);
    return ok(String(window.sequence));
  }

  /** Runs `work` for the scope's account. `userAction`: it brings a suspended runtime back in Rust, so it works then. */
  function inScope<Data>(
    scopeId: string,
    userAction: boolean,
    work: (accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const { phase } = runtime.state();
    if (phase !== "running" && !(userAction && phase === "suspended")) return refused({ code: "runtimeUnavailable" });
    const accountIdHex = subscriptions.accountOf(scopeId);
    return accountIdHex === undefined ? refused({ code: "scopeClosed" }) : work(accountIdHex);
  }

  /** Reads with a query that MDK accepts. */
  function query<Data>(scopeId: string, asked: ChatListViewQuery, work: (accountIdHex: string) => OpenCommandResult<Data>) {
    return inScope(scopeId, false, (accountIdHex) => {
      const reason = queryRefusal(asked, false);
      if (reason) return refused({ code: "InvalidChatListQuery", reason });
      const ids = asked.filter.flatMap((node) => (node.type === "groupIds" ? node.groupIds : []));
      const bad = ids.map(badHex).find((error) => error !== undefined);
      return bad ? refused(bad) : work(accountIdHex);
    });
  }

  function open(
    scopeId: string,
    asked: ChatListViewQuery,
    left: LeftShown | null,
    initialRows: number | null,
    channel: ChannelId,
  ) {
    return query(scopeId, asked, (accountIdHex) => {
      const limit = initialRows ?? FIRST_ROWS;
      if (limit < 1 || limit > 100) return refused({ code: "ChatWindowInvalidLimit" });
      const reason = queryRefusal(asked, true) ?? (left && queryRefusal(left.query, true));
      if (reason) return refused({ code: "InvalidChatListQuery", reason });
      const position: Position = { limit, anchor: null, before: 0 };
      generations += 1;
      const window: Window = {
        accountIdHex,
        query: asked,
        left,
        generation: `fake-${generations}`,
        sequence: 0,
        viewport: 0,
        position,
        shown: read(accountIdHex, { query: asked, left }, position, []),
        sent: [],
      };
      const opened = subscriptions.openSubscription(scopeId, channel, sent(window), WINDOW_IN_FLIGHT);
      if (opened.status === "ok") windows.set(opened.data.subId, window);
      // The core looks from the moment the account is active; the fake, when its chats are first read.
      lookForRealChat(accountIdHex);
      return opened;
    });
  }

  /** Works on one of the account's chats, or on none when the account has no such chat. */
  function maybeChat<Data>(
    scopeId: string,
    groupIdHex: string,
    userAction: boolean,
    work: (chat: FakeChat | undefined, accountIdHex: string, id: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const bad = badHex(groupIdHex);
    if (bad) return refused(bad);
    return inScope(scopeId, userAction, (accountIdHex) => {
      const id = groupIdHex.trim().toLowerCase();
      const known = chatsOf(accountIdHex).find(({ row }) => row.groupIdHex === id);
      const answer = work(known, accountIdHex, id);
      if (known && userAction) refresh(accountIdHex);
      return answer;
    });
  }

  /** The same for a command that refuses a chat the account does not have. */
  function chat<Data>(
    scopeId: string,
    groupIdHex: string,
    work: (chat: FakeChat, accountIdHex: string) => OpenCommandResult<Data>,
    userAction = true,
  ): OpenCommandResult<Data> {
    return maybeChat(scopeId, groupIdHex, userAction, (known, accountIdHex, id) =>
      known ? work(known, accountIdHex) : refused({ code: "UnknownGroup", groupIdHex: id }),
    );
  }

  const set = (known: FakeChat, change: Partial<ChatListRow>) => {
    known.row = { ...known.row, ...change };
  };

  const pinned = (accountIdHex: string) =>
    inListOrder(chatsOf(accountIdHex).filter(({ row }) => row.pinned)).map(({ row }) => row.groupIdHex);

  function pin(accountIdHex: string, orderedGroupIds: string[]) {
    for (const known of chatsOf(accountIdHex)) {
      const position = orderedGroupIds.indexOf(known.row.groupIdHex);
      set(known, { pinned: position >= 0, pinnedPosition: position >= 0 ? position : null });
    }
    return { orderedGroupIds };
  }

  const settings = ({ row }: FakeChat, accountIdHex: string): ChatNotificationSettings => ({
    accountRef: accountIdHex,
    accountIdHex,
    groupIdHex: row.groupIdHex,
    muted: row.muted,
    mutedUntilMs: row.mutedUntilMs,
    updatedAtMs: Date.now(),
  });

  return {
    async openChatListWindow(
      scopeId: string,
      asked: ChatListViewQuery,
      initialRows: number | null,
      channel: ChannelId,
    ) {
      return open(scopeId, asked, null, initialRows, channel);
    },

    /** As the core's `open_first_days`: the chats besides the note, and the card about people while there are few. */
    async openFirstDays(scopeId: string, channel: ChannelId) {
      return inScope(scopeId, false, (accountIdHex) => {
        let { days: last, next } = firstDaysOf(accountIdHex);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let subId = "";
        // A timer may fire a little before the clock reaches its time: never less than a second.
        const arm = () => {
          clearTimeout(timer);
          if (next !== null) timer = setTimeout(again, Math.max(1000, next - Date.now()));
        };
        const again = () => {
          const now = firstDaysOf(accountIdHex);
          next = now.next;
          arm();
          if (JSON.stringify(now.days) === JSON.stringify(last)) return;
          last = now.days;
          subscriptions.sendUpdate(subId, now.days);
        };
        const gone = () => {
          clearTimeout(timer);
          firstDays.delete(subId);
        };
        const opened = subscriptions.openSubscription(scopeId, channel, last, 1, gone);
        if (opened.status !== "ok") return opened;
        subId = opened.data.subId;
        firstDays.set(subId, { accountIdHex, again });
        arm();
        return opened;
      });
    },

    /** As the core's `open_chats_window`: a tab or what a search found, with the left groups among the chats. */
    async openChatsWindow(scopeId: string, shown: ChatsShown, initialRows: number | null, channel: ChannelId) {
      if (shown.type === "found") {
        const left = shown.left ? { query: shown.left, archived: false } : null;
        return open(scopeId, shown.chats ?? noChats, left, initialRows, channel);
      }
      const chats = tabQueries[shown.tab];
      const left = { query: { ...chats, view: "left" as const }, archived: shown.tab === "archived" };
      return open(scopeId, chats, left, initialRows, channel);
    },

    async pageChatListWindow(subId: string, sequence: string, direction: ChatListPageDirection, count: number) {
      return command(subId, sequence, ({ position, shown }) => {
        if (count < 1 || count > 100) return { code: "ChatWindowInvalidLimit" };
        const limit = Math.min(position.limit + count, MOST_ROWS);
        if (direction === "forward") {
          return { ...position, limit, before: Math.max(0, position.before - (position.limit + count - limit)) };
        }
        const anchor = position.anchor ?? shown.rows[0]?.row.groupIdHex ?? null;
        return { limit, anchor, before: Math.min(position.before + count, limit - 1) };
      });
    },

    async setChatListWindowAnchor(subId: string, sequence: string, groupIdHex: string) {
      const bad = badHex(groupIdHex);
      if (bad) return fail(bad);
      const id = groupIdHex.trim().toLowerCase();
      return command(subId, sequence, (window) => {
        const index = window.shown.rows.findIndex(({ row }) => row.groupIdHex === id);
        if (index < 0) {
          return { code: Number(sequence) === window.sequence ? "ChatWindowAnchorOutside" : "ChatWindowStale" };
        }
        const top = index === 0 && !window.shown.hasMoreBefore;
        return { ...window.position, anchor: top ? null : id, before: index };
      });
    },

    async returnChatListWindowToTop(subId: string, sequence: string) {
      return command(subId, sequence, ({ position }) => ({ ...position, anchor: null, before: 0 }));
    },

    async chatListIds(scopeId: string, asked: ChatListViewQuery) {
      return query(scopeId, asked, (accountIdHex) => ok(found(accountIdHex, asked).map(({ row }) => row.groupIdHex)));
    },

    /** As the core's `search_chats` (chats/list/search.rs): the chats and the left groups the text finds. */
    async searchChats(scopeId: string, text: string): Promise<OpenCommandResult<ChatSearchFound>> {
      const needle = truncated(text.trim(), MAX_SEARCH_BYTES);
      if (needle === "") return ok({ chats: null, left: null, truncated: false });
      const commands = context.commands();
      const search = (view: ChatListView) =>
        commands.chatListIds(scopeId, {
          view,
          filter: [
            { type: "any", children: [1, 2] },
            { type: "text", text: needle },
            { type: "messageText", text: needle },
          ],
        });
      const [chats, left] = await Promise.all([search("chats"), search("left")]);
      if (chats.status !== "ok") return chats;
      if (left.status !== "ok") return left;
      const shown = (ids: string[], view: ChatListView): ChatListViewQuery | null =>
        ids.length === 0 ? null : { view, filter: [{ type: "groupIds", groupIds: ids.slice(0, MAX_SHOWN_MATCHES) }] };
      return ok({
        chats: shown(chats.data, "chats"),
        left: shown(left.data, "left"),
        truncated: chats.data.length + left.data.length > MAX_SHOWN_MATCHES,
      });
    },

    async revalidateChatListIds(scopeId: string, asked: ChatListViewQuery, groupIds: string[]) {
      return query(scopeId, asked, (accountIdHex) => {
        const bad = groupIds.map(badHex).find((error) => error !== undefined);
        if (bad) return refused(bad);
        const current = new Set(found(accountIdHex, asked).map(({ row }) => row.groupIdHex));
        const ids = new Set(groupIds.map((id) => id.trim().toLowerCase()));
        return ok([...ids].filter((id) => current.has(id)));
      });
    },

    async presentedChatListRow(scopeId: string, groupIdHex: string) {
      const bad = badHex(groupIdHex);
      if (bad) return refused(bad);
      return inScope<PresentedChatRow | null>(scopeId, false, (accountIdHex) => {
        const id = groupIdHex.trim().toLowerCase();
        const known = chatsOf(accountIdHex).find(({ row }) => row.groupIdHex === id);
        return ok(known ? presented(known, undefined, isNoteToSelf(accountIdHex, known), namesOf(accountIdHex)) : null);
      });
    },

    async setChatPinned(scopeId: string, groupIdHex: string, pinning: boolean) {
      return chat(scopeId, groupIdHex, ({ row }, accountIdHex) => {
        if (pinning && row.archived) return fail({ code: "InvalidChatPin", details: "archived chats cannot be pinned" });
        const current = pinned(accountIdHex);
        if (pinning && current.includes(row.groupIdHex)) return ok({ orderedGroupIds: current });
        const rest = current.filter((id) => id !== row.groupIdHex);
        return ok(pin(accountIdHex, pinning ? [row.groupIdHex, ...rest] : rest));
      });
    },

    async setPinnedChatOrder(scopeId: string, orderedGroupIds: string[]) {
      const bad = orderedGroupIds.map(badHex).find((error) => error !== undefined);
      if (bad) return refused(bad);
      return inScope(scopeId, true, (accountIdHex) => {
        const order = orderedGroupIds.map((id) => id.trim().toLowerCase());
        if (JSON.stringify([...order].sort()) !== JSON.stringify(pinned(accountIdHex).sort())) {
          return fail({ code: "InvalidChatPin", details: "invalid pinned chat order" });
        }
        const state = pin(accountIdHex, order);
        refresh(accountIdHex);
        return ok(state);
      });
    },

    async chatNotificationSettings(scopeId: string, groupIdHex: string) {
      return chat(scopeId, groupIdHex, (known, accountIdHex) => ok(settings(known, accountIdHex)), false);
    },

    async setChatMuted(scopeId: string, groupIdHex: string, duration: MuteDuration) {
      return chat(scopeId, groupIdHex, (known, accountIdHex) => {
        const length = muteLengths[duration];
        set(known, { muted: true, mutedUntilMs: length === null ? null : Date.now() + length });
        // A window notices by itself that a mute ended. The longest a timer can wait is 24 days.
        if (length !== null && length < 2 ** 31) setTimeout(() => refresh(accountIdHex), length);
        return ok(settings(known, accountIdHex));
      });
    },

    /** As the core's `mark_chat_read`: the newest message, or only the user's own mark. */
    async markChatRead(scopeId: string, groupIdHex: string) {
      const commands = context.commands();
      const shown = await commands.presentedChatListRow(scopeId, groupIdHex);
      if (shown.status !== "ok" || !shown.data) return shown.status === "ok" ? ok(null) : shown;
      const { lastMessage, manuallyMarkedUnread } = shown.data.row;
      if (lastMessage) return commands.markTimelineMessageRead(scopeId, groupIdHex, lastMessage.messageIdHex);
      return manuallyMarkedUnread ? commands.setChatManuallyUnread(scopeId, groupIdHex, false) : ok(null);
    },

    async clearChatMuted(scopeId: string, groupIdHex: string) {
      return chat(scopeId, groupIdHex, (known, accountIdHex) => {
        set(known, { muted: false, mutedUntilMs: null });
        return ok(settings(known, accountIdHex));
      });
    },

    async setChatManuallyUnread(scopeId: string, groupIdHex: string, manuallyUnread: boolean) {
      return maybeChat<ChatListRow | null>(scopeId, groupIdHex, true, (known, accountIdHex) => {
        if (!known) return ok(null);
        set(known, { manuallyMarkedUnread: manuallyUnread });
        // The conversation keeps the same read state.
        const conversation = conversations.of(accountIdHex, known.row.groupIdHex);
        if (conversation) {
          conversations.change(accountIdHex, known.row.groupIdHex, {
            row: { ...conversation.row, manuallyMarkedUnread: manuallyUnread },
          });
        }
        return ok(known.row);
      });
    },

    async initializeChatReadState(scopeId: string, groupIdHex: string) {
      return maybeChat<ChatListRow | null>(scopeId, groupIdHex, true, (known) => ok(known ? known.row : null));
    },

    async setGroupArchived(scopeId: string, groupIdHex: string, archived: boolean) {
      return chat(scopeId, groupIdHex, (known, accountIdHex) => {
        set(known, { archived });
        if (archived) {
          pin(
            accountIdHex,
            pinned(accountIdHex).filter((id) => id !== known.row.groupIdHex),
          );
        }
        return ok(null);
      });
    },
  };
}) satisfies FakeArea;

/** As `group_id_from_hex` in core/crates/marmot/src/ids.rs. */
function badHex(groupIdHex: string): CommandError | undefined {
  const id = groupIdHex.trim();
  if (id === "") return { code: "InvalidHex", details: "group id must not be empty" };
  if (id.length > 2048) return { code: "InvalidHex", details: "group id exceeds 1024 bytes" };
  return /^([0-9a-f]{2})+$/i.test(id) ? undefined : { code: "InvalidHex", details: "invalid hex" };
}
