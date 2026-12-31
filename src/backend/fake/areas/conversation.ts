// SPDX-License-Identifier: AGPL-3.0-only
// The rules of the window are those of MDK v0.19.0: crates/marmot-app/src/runtime/conversation_window.rs and
// crates/storage-sqlite/src/app/timeline/opening.rs.
import type {
  ChannelId,
  ChatListRow,
  CommandError,
  ConversationAnchorKind,
  ConversationAnchorOutcome,
  ConversationIdentity,
  ConversationMessage,
  ConversationOpenTarget,
  ConversationPageDirection,
  ConversationWindowUpdate,
  OpenError,
  SelectedMessageDraft,
  TimelineMessageRecord,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { type FakeConversation, firstUnread, headerOf, identitiesOf } from "../conversations";
import { managementOf } from "../groups";
import { WINDOW_IN_FLIGHT } from "../subscriptions";
import { actionsOf, sayIn } from "../content";
import { onTheWayRow } from "../outgoing";
import { placed } from "../order";
import { withThreads } from "../threads";
import { shownRows, withheldOf } from "../withheld";

const FIRST_ROWS = 50;
const MOST_ROWS = 200;
/** As the core's `navigation::PAGE`. */
const PAGE = 50;

type Target = ConversationOpenTarget | { type: "anchor"; messageIdHex: string };

interface Position {
  target: Target;
  limit: number;
  /** How many rows before the anchor; null centres it. */
  before: number | null;
}

interface Shown {
  messages: ConversationMessage[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  anchor: ConversationAnchorOutcome;
  live: boolean;
  draft: SelectedMessageDraft;
  row: ChatListRow;
}

interface Window {
  accountIdHex: string;
  groupIdHex: string;
  generation: string;
  sequence: number;
  position: Position;
  /** It was opened for a message that is gone. */
  targetGone: boolean;
  /** As the core's navigator (conversation/navigation.rs): it follows the latest, and the message the reader looks at. */
  following: boolean;
  pendingAnchor: string | null;
  shown: Shown;
  /** What the front end was sent last: an update that waited goes out as the change from it. */
  sent: ConversationMessage[];
  /** The people it was sent last. */
  sentPeople: ConversationIdentity[];
  /** How many members the header counted when the window was read last. */
  members?: number;
  /** Reads it again when the next poll it shows closes. */
  closing?: ReturnType<typeof setTimeout>;
}

/** A timer waits no longer. A poll can: the window is read then, and waits again. */
const LONGEST_WAIT = 2 ** 31 - 1;

/** MDK says whether a poll is open when it reads the row; the window closes one after its last second (polls/clock.rs). */
function closedOnTime(message: ConversationMessage, nowMs: number): ConversationMessage {
  const { timeline } = message;
  const { poll } = timeline;
  if (!poll?.open || poll.endsAt === null || nowMs < (poll.endsAt + 1) * 1000) return message;
  // A poll that closed takes no vote: one on its way is not shown (window.rs).
  const closed = { ...poll, open: false, pendingSelection: null };
  return { ...message, timeline: { ...timeline, poll: closed, actions: { ...timeline.actions, vote: false } } };
}

const refused = (error: OpenError): { status: "error"; error: OpenError } => ({ status: "error", error });
const idOf = (message: ConversationMessage | undefined) => message?.timeline.messageIdHex ?? "";

export const conversation = ((context: FakeContext) => {
  const { subscriptions, runtime, conversations, groups, safety, kept, outgoing } = context;
  const windows = new Map<string, Window>();
  /** What is on the screen in each chat, and the timer of its burst of scrolling. */
  const seen = new Map<string, { ids: readonly string[]; timer?: ReturnType<typeof setTimeout> }>();
  let generations = 0;

  /** A chat as the account sees it: without what it deleted for itself and what the people it blocked wrote. */
  const chatOf = (accountIdHex: string, groupIdHex: string): (FakeConversation & { onTheWay: ConversationMessage[] }) | undefined => {
    const known = conversations.of(accountIdHex, groupIdHex);
    if (!known) return undefined;
    const shown = shownRows(known.messages, withheldOf(kept.hidden, safety, accountIdHex));
    for (const { timeline } of shown) sayIn(timeline, accountIdHex);
    const now = Date.now();
    // The account's messages on their way, until a row with their token is there (conversation/window.rs). The fake has
    // that row before it says sent, so a sent one is never shown: its row may be gone since (discarded, deleted for the account).
    const tokens = new Set(known.messages.map(({ timeline }) => timeline.clientToken));
    const onTheWay = outgoing
      .onTheWay(accountIdHex, groupIdHex)
      .filter(({ media }) => media.state.type !== "sent" && !tokens.has(media.clientToken))
      .map((item) => onTheWayRow(item, accountIdHex, shown.find(({ timeline }) => timeline.messageIdHex === item.media.replyToMessageIdHex)));
    return { ...known, messages: shown.map((message) => retriedAs(closedOnTime(message, now))), onTheWay };
  };

  /** A row of MDK's that is tried again shows as the retry has it (conversation/messages/retry.rs). */
  function retriedAs(message: ConversationMessage): ConversationMessage {
    const { timeline } = message;
    const shown = outgoing.retried.get(timeline.messageIdHex);
    if (shown === undefined) return message;
    if (shown === "sent" && timeline.delivery === "sent") {
      outgoing.retried.delete(timeline.messageIdHex);
      return message;
    }
    const retried = { ...timeline, delivery: shown };
    const actions = actionsOf(retried);
    // What is tried again has left this device: it is no longer discarded unseen.
    if (actions.delete === "discard") actions.delete = "own";
    return { ...message, timeline: { ...retried, actions } };
  }

  /** Reads the window again when the next poll it shows closes. */
  function closeLater(subId: string, window: Window) {
    clearTimeout(window.closing);
    window.closing = undefined;
    const ends = window.shown.messages.flatMap(({ timeline: { poll } }) => (poll?.open && poll.endsAt !== null ? [poll.endsAt] : []));
    if (ends.length === 0) return;
    const wait = Math.min(LONGEST_WAIT, Math.max(0, (Math.min(...ends) + 1) * 1000 - Date.now()));
    window.closing = setTimeout(() => {
      window.closing = undefined;
      if (!isOpen(subId)) return;
      replace(subId, window, window.position, false);
      closeLater(subId, window);
    }, wait);
  }

  const isOpen = (subId: string) => subscriptions.openSubscriptions().some((open) => open.subId === subId);

  /** What changed from `before`, as Rust's `ConversationDiff` says it. */
  function difference(window: Window, known: FakeConversation, before: ConversationMessage[]): ConversationWindowUpdate {
    const { messages, hasMoreBefore, hasMoreAfter, anchor, live } = window.shown;
    const order = messages.map(idOf);
    const earlier = new Map(before.map((message) => [idOf(message), JSON.stringify(message)]));
    const people = identitiesOf(messages, kept.names.get(window.accountIdHex.toLowerCase()));
    const earlierPeople = new Map(window.sentPeople.map((person) => [person.accountIdHex, JSON.stringify(person)]));
    const knownPeople = new Set(earlierPeople.keys());
    const { row, draft } = known;
    const group = groups.of(window.accountIdHex).find(({ groupIdHex }) => groupIdHex === window.groupIdHex);
    return {
      revision: { generation: window.generation, sequence: String(window.sequence) },
      header: headerOf(known, live, group ? managementOf(group, window.accountIdHex) : null, group?.memberIds.length),
      order,
      upserts: messages.filter((message) => earlier.get(idOf(message)) !== JSON.stringify(message)),
      removed: [...earlier.keys()].filter((id) => !order.includes(id)).sort(),
      identityUpserts: people.filter((person) => earlierPeople.get(person.accountIdHex) !== JSON.stringify(person)),
      identitiesRemoved: [...knownPeople].filter((id) => !people.some((person) => person.accountIdHex === id)),
      readState: {
        initialized: true,
        lastReadMessageIdHex: row.lastReadMessageIdHex,
        lastReadTimelineAt: row.lastReadTimelineAt,
        manuallyMarkedUnread: row.manuallyMarkedUnread,
        unreadCount: row.unreadCount,
        unreadMentionCount: row.unreadMentionCount,
        firstUnreadMessageIdHex: firstUnread(known),
      },
      draft,
      pendingConfirmation: row.pendingConfirmation,
      anchor,
      hasMoreBefore,
      hasMoreAfter,
      awaitingPage: false,
      targetGone: window.targetGone,
    };
  }

  /** Reads a window again and sends it when it changed, or when a command asked for it. */
  function replace(subId: string, window: Window, position: Position, commanded: boolean, live = window.shown.live) {
    const known = chatOf(window.accountIdHex, window.groupIdHex);
    if (!known) return;
    const before = window.shown;
    const shown = read(known, position, before.messages, live);
    if (shown === null) return;
    window.position = retained(position, shown);
    // The header counts the members: a committed leave changes it, with no message.
    const members = groups.of(window.accountIdHex).find(({ groupIdHex }) => groupIdHex === window.groupIdHex)?.memberIds.length;
    const recounted = window.members !== undefined && members !== window.members;
    window.members = members;
    if (!commanded && !recounted && JSON.stringify(shown) === JSON.stringify(before)) return;
    window.shown = shown;
    closeLater(subId, window);
    window.sequence += 1;
    const latest = () => sent(window, chatOf(window.accountIdHex, window.groupIdHex) ?? known);
    subscriptions.sendUpdate(subId, { latest });
  }

  /** What changed since the front end was last sent the window, which it is sent now. */
  function sent(window: Window, known: FakeConversation): ConversationWindowUpdate {
    const update = difference(window, known, window.sent);
    window.sent = window.shown.messages;
    window.sentPeople = identitiesOf(window.sent, kept.names.get(window.accountIdHex.toLowerCase()));
    return update;
  }

  conversations.onChange((accountIdHex, groupIdHex) => {
    for (const [subId, window] of windows) {
      if (!isOpen(subId)) windows.delete(subId);
      else if (window.accountIdHex === accountIdHex && window.groupIdHex === groupIdHex) {
        replace(subId, window, window.position, false);
      }
    }
  });
  // What the account calls people names them in its windows (chats/people/nicknames.rs).
  kept.namesChanged.push((owner) => {
    for (const [subId, window] of windows) {
      if (isOpen(subId) && window.accountIdHex.toLowerCase() === owner) replace(subId, window, window.position, true);
    }
  });
  outgoing.changed.push((accountIdHex, groupIdHex) => {
    for (const [subId, window] of windows) {
      if (isOpen(subId) && window.accountIdHex === accountIdHex && window.groupIdHex === groupIdHex.toLowerCase()) {
        replace(subId, window, window.position, false);
      }
    }
  });
  safety.onBlockedChange((accountIdHex) => {
    for (const [subId, window] of windows) {
      if (isOpen(subId) && window.accountIdHex === accountIdHex) replace(subId, window, window.position, false);
    }
  });

  /** A window's command: the fake has its newest state, so nothing is overtaken. */
  function command<Data>(
    subId: string,
    messageIdHex: string | null,
    work: (window: Window, id: string, holds: (id: string) => boolean) => Data | CommandError,
  ) {
    const window = windows.get(subId);
    if (!window || !isOpen(subId)) return fail({ code: "ConversationWindowClosed" });
    const id = messageIdHex === null ? "" : parsed(messageIdHex);
    if (typeof id !== "string") return fail(id);
    const holds = (target: string) => window.shown.messages.some((message) => idOf(message) === target);
    const answer = work(window, id, holds);
    if (typeof answer === "object" && answer !== null && "code" in answer) return fail(answer);
    return ok(answer);
  }

  /** Moves the window, unless the message it names is gone. */
  function move(subId: string, window: Window, next: Position): boolean {
    const known = chatOf(window.accountIdHex, window.groupIdHex);
    if (known && read(known, next, window.shown.messages, true) === null) return false;
    replace(subId, window, next, true);
    return true;
  }

  /** As the navigator's `anchor`: nothing when the window is around it already, or no longer has it. */
  function anchor(subId: string, window: Window, id: string, holds: (id: string) => boolean) {
    if (!holds(id)) return;
    const { anchor: at, messages } = window.shown;
    const unchanged = window.pendingAnchor === id || (at.index !== null && idOf(messages[at.index]) === id);
    const wasFollowing = window.following;
    window.following = false;
    if (!wasFollowing && unchanged) return;
    window.pendingAnchor = id;
    const index = messages.findIndex((message) => idOf(message) === id);
    move(subId, window, { ...window.position, target: { type: "anchor", messageIdHex: id }, before: index });
  }

  return {
    async openConversationWindow(
      scopeId: string,
      groupIdHex: string,
      target: ConversationOpenTarget,
      initialRows: number | null,
      _timeoutMs: number,
      channel: ChannelId,
    ) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      const group = groupIdHex.trim().toLowerCase();
      if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
      const id = target.type === "message" ? parsed(target.messageIdHex) : "";
      if (typeof id !== "string") return refused(id);
      if (runtime.state().phase !== "running") return refused({ code: "runtimeUnavailable" });
      const limit = initialRows ?? FIRST_ROWS;
      if (limit < 1 || limit > MOST_ROWS) return refused({ code: "ConversationWindowInvalidLimit" });
      const known = chatOf(accountIdHex, group);
      if (!known) return refused({ code: "Runtime", details: "not found" });
      const position: Position = {
        target: target.type === "message" ? { type: "message", messageIdHex: id } : target,
        limit,
        before: null,
      };
      // A message that is gone opens the latest ones, which says so.
      const targetGone = read(known, position, [], false) === null;
      if (targetGone) Object.assign(position, { target: { type: "latest" } });
      const shown = read(known, position, [], false);
      if (shown === null) return refused({ code: "ConversationWindowMessageNotRetained" });
      generations += 1;
      const window: Window = {
        accountIdHex,
        groupIdHex: group,
        generation: `fake-conversation-${generations}`,
        sequence: 0,
        position: retained(position, shown),
        targetGone,
        following: shown.anchor.kind !== "firstUnread" && shown.anchor.kind !== "message",
        pendingAnchor: null,
        shown,
        sent: [],
        sentPeople: [],
      };
      const opened = subscriptions.openSubscription(scopeId, channel, sent(window, known), WINDOW_IN_FLIGHT);
      if (opened.status === "ok") {
        const { subId } = opened.data;
        windows.set(subId, window);
        closeLater(subId, window);
        // The group's live state comes soon after the local one.
        setTimeout(() => isOpen(subId) && replace(subId, window, window.position, false, true), 0);
      }
      return opened;
    },

    async pageConversationWindow(subId: string, direction: ConversationPageDirection, visibleMessageIdHex: string | null) {
      return command(subId, visibleMessageIdHex, (window, visible, holds) => {
        if (visible !== "") anchor(subId, window, visible, holds);
        const { position, shown } = window;
        let { target, before } = position;
        if (direction === "older" && target.type === "latest" && shown.messages.length > 0) {
          target = { type: "anchor", messageIdHex: idOf(shown.messages.at(-1)) };
          before = shown.messages.length - 1;
        }
        const limit = Math.min(position.limit + PAGE, MOST_ROWS);
        move(subId, window, {
          target,
          limit,
          before:
            direction === "older"
              ? Math.min((before ?? 0) + PAGE, limit - 1)
              : Math.max(0, (before ?? 0) - (position.limit + PAGE - limit)),
        });
        return "added" as const;
      });
    },

    async setConversationWindowAnchor(subId: string, messageIdHex: string) {
      return command(subId, messageIdHex, (window, id, holds) => {
        anchor(subId, window, id, holds);
        return null;
      });
    },

    async returnConversationWindowToLatest(subId: string) {
      return command(subId, null, (window) => {
        if (window.following && !window.shown.hasMoreAfter && window.pendingAnchor === null) return null;
        Object.assign(window, { following: true, pendingAnchor: null });
        move(subId, window, { ...window.position, target: { type: "latest" }, before: null });
        return null;
      });
    },

    /**
     * The core's read marker (conversation/read_marker.rs), plainly: the newest message on the screen that an open window
     * has and that can be marked, once the scrolling stops, when it is after what was read. One that fails is not tried
     * again until the screen changes.
     */
    async markSeen(scopeId: string, groupIdHex: string, messageIdsHex: string[]) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      const group = groupIdHex.trim().toLowerCase();
      if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
      const windowOf = () =>
        [...windows].find(([subId, window]) => isOpen(subId) && window.accountIdHex === accountIdHex && window.groupIdHex === group)?.[1];
      const chat = seen.get(`${scopeId} ${group}`) ?? { ids: [] };
      seen.set(`${scopeId} ${group}`, chat);
      chat.ids = windowOf() ? messageIdsHex.map((id) => id.toLowerCase()) : [];
      chat.timer ??= setTimeout(() => {
        chat.timer = undefined;
        const rows = windowOf()?.shown.messages.map(({ timeline }) => timeline) ?? [];
        const newest = rows.filter((row) => chat.ids.includes(row.messageIdHex) && markable(row)).at(-1);
        const lastRead = conversations.of(accountIdHex, group)?.row.lastReadMessageIdHex;
        const read = rows.findIndex(({ messageIdHex }) => messageIdHex === lastRead);
        if (newest && rows.indexOf(newest) > read) void context.commands().markTimelineMessageRead(scopeId, group, newest.messageIdHex);
      }, 100);
      return ok(null);
    },

    async jumpConversationWindowToMessage(subId: string, messageIdHex: string) {
      return command(subId, messageIdHex, (window, id, holds) => {
        Object.assign(window, { following: false, pendingAnchor: null });
        if (holds(id)) {
          anchor(subId, window, id, holds);
          return "landed" as const;
        }
        const moved = move(subId, window, { ...window.position, target: { type: "message", messageIdHex: id }, before: null });
        return moved && holds(id) ? ("landed" as const) : ("notFound" as const);
      });
    },
  };
}) satisfies FakeArea;

/** Chat messages, polls, thread messages and what the group system says, that were delivered and are not deleted. */
const markable = ({ deleted, sourceMessageIdHex, sourceEpoch, content: { type } }: TimelineMessageRecord) =>
  !deleted &&
  (sourceMessageIdHex !== null || sourceEpoch !== null) &&
  ["text", "location", "contact", "remoteGif", "poll", "system"].includes(type);

/** The rows around a position, or null when the message it names is gone. */
function read(
  known: FakeConversation & { onTheWay?: ConversationMessage[] },
  position: Position,
  prior: ConversationMessage[],
  live: boolean,
): Shown | null {
  const { messages } = known;
  const find = (id: string) => messages.findIndex((message) => idOf(message) === id);
  const { target, limit } = position;
  let kind: ConversationAnchorKind = "latest";
  let key = -1;
  if (target.type === "automatic") {
    const unread = known.row.pendingConfirmation ? null : firstUnread(known);
    if (unread !== null) [kind, key] = ["firstUnread", find(unread)];
  } else if (target.type === "message") {
    [kind, key] = ["message", find(target.messageIdHex)];
    if (key < 0) return null;
  } else if (target.type === "anchor") {
    [kind, key] = ["retained", find(target.messageIdHex)];
    if (key < 0) {
      // The fake knows the neighbours of the row from what the window showed last.
      const ids = prior.map(idOf);
      const place = ids.indexOf(target.messageIdHex);
      const next = ids.slice(place + 1).find((id) => find(id) >= 0);
      const previous = ids.slice(0, Math.max(0, place)).reverse().find((id) => find(id) >= 0);
      if (next !== undefined) [kind, key] = ["recoveredNext", find(next)];
      else if (previous !== undefined) [kind, key] = ["recoveredPrevious", find(previous)];
    }
  }
  let start = Math.max(0, messages.length - limit);
  let end = messages.length;
  if (key >= 0) {
    start = Math.max(0, key - (position.before ?? Math.floor((limit - 1) / 2)));
    end = Math.min(messages.length, start + limit);
    start = Math.max(0, end - limit);
  }
  const native = withThreads(messages.slice(start, end));
  // Messages on their way are no part of the past: only a window at the end has them, after MDK's rows. MDK's anchor is
  // among its own; a window of them alone follows the latest (window.rs).
  const rows = [...native, ...(end === messages.length ? (known.onTheWay ?? []) : [])].map(placed);
  return {
    messages: rows,
    hasMoreBefore: start > 0,
    hasMoreAfter: end < messages.length,
    anchor:
      rows.length === 0
        ? { kind: "empty", index: null }
        : native.length === 0
          ? { kind: "latest", index: rows.length - 1 }
          : { kind, index: key >= 0 ? key - start : native.length - 1 },
    live,
    draft: known.draft,
    row: known.row,
  };
}

/** Where the window stays: at the tail, or around its anchor. */
function retained(position: Position, { messages, anchor }: Shown): Position {
  const tail = position.target.type === "latest" || position.target.type === "automatic";
  if (anchor.index === null || (anchor.kind === "latest" && tail)) {
    return { ...position, target: { type: "latest" }, before: null };
  }
  return {
    ...position,
    target: { type: "anchor", messageIdHex: idOf(messages[anchor.index]) },
    before: anchor.index,
  };
}

/** As `target_message` in core/crates/domain/src/conversation/window.rs. */
function parsed(messageIdHex: string): string | CommandError {
  const id = messageIdHex.trim().toLowerCase();
  if (id === "") return { code: "ConversationWindowInvalidTarget" };
  if (!/^([0-9a-f]{2})+$/.test(id)) return { code: "InvalidHex", details: "invalid hex" };
  if (id.length !== 64) return { code: "InvalidHex", details: `expected 32-byte message id, got ${id.length / 2} bytes` };
  return id;
}
