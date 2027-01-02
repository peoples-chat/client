// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/ChatList/ChatListViewModel.swift (the window) and
// whitenoise-ios/whitenoise-ios/Chats/ChatsListViewModel.swift (returnWindowToTop, anchors outside the window).
// A window over the chat list: puts its differences together, and runs its commands one after the other.
import type {
  Backend,
  ChatListPageDirection,
  ChatListViewQuery,
  ChatListWindowUpdate,
  ChatsShown,
  CommandResult,
  PresentedChatRow,
} from "./backend";
import { hasCode } from "./call";
import { followSubscription } from "./subscription";

const PAGE_ROWS = 50;

/** A window as the screens show it. A row that did not change is the same object as before. */
export interface ChatListState extends Omit<ChatListWindowUpdate, "order" | "upserts" | "removed"> {
  rows: PresentedChatRow[];
}

/** The state after an update. `before` is nothing for a snapshot, which has every row. */
export function applyChatListUpdate(
  before: ChatListState | null,
  { order, upserts, removed: _, ...window }: ChatListWindowUpdate,
): ChatListState {
  const rows = new Map([...(before?.rows ?? []), ...upserts].map((row) => [row.row.groupIdHex, row]));
  return { ...window, rows: order.flatMap((id) => rows.get(id) ?? []) };
}

export interface ChatListHandlers {
  onChange(state: ChatListState): void;
  /** The list could not be opened or read, or a command failed. Keep showing the last state. Not for what passes by itself. */
  onError?(error: unknown): void;
  /** The account was switched. Nothing more comes. */
  onScopeClosed?(): void;
}

export interface ChatListWindow {
  /** Adds rows at one end, when there are more and none are being added. Settles once they are shown, or never will be. */
  page(direction: ChatListPageDirection): Promise<void>;
  /** Says which row the user is looking at, so that the window keeps the rows around it. */
  setVisibleAnchor(groupIdHex: string): Promise<void>;
  returnToTop(): Promise<void>;
  stop(): void;
}

/**
 * Opens a window over what `query` matches, or of what the chat list shows (the core's, with the left groups among the
 * chats), and keeps it open until `stop()`. No handler runs after that.
 */
export function followChatList(
  backend: Backend,
  scopeId: string,
  query: ChatListViewQuery | ChatsShown,
  handlers: ChatListHandlers,
  initialRows: number | null = null,
): ChatListWindow {
  const { commands } = backend;
  let stopped = false;
  let state: ChatListState | null = null;
  /** Nothing while the window is closed and opened again: what was asked of the old one is dropped. */
  let subId: string | null = null;
  let paging = false;
  let queue: Promise<void> = Promise.resolve();
  let waiting: { sequence: bigint; done: () => void }[] = [];

  function install(next: ChatListState) {
    state = next;
    const shown = BigInt(next.sequence);
    const due = waiting.filter(({ sequence }) => sequence <= shown);
    waiting = waiting.filter(({ sequence }) => sequence > shown);
    for (const { done } of due) done();
    handlers.onChange(next);
  }

  function release() {
    const all = waiting;
    waiting = [];
    for (const { done } of all) done();
  }

  const unfollow = followSubscription<ChatListWindowUpdate>(
    backend,
    (channel) => {
      subId = null;
      release();
      if ("view" in query) return commands.openChatListWindow(scopeId, query, initialRows, channel);
      return commands.openChatsWindow(scopeId, query, initialRows, channel);
    },
    {
      onSnapshot(snapshot, id) {
        subId = id;
        install(applyChatListUpdate(null, snapshot));
      },
      onUpdate: (update) => install(applyChatListUpdate(state, update)),
      onError: (error) => handlers.onError?.(error),
      onScopeClosed() {
        subId = null;
        release();
        handlers.onScopeClosed?.();
      },
    },
  );

  /** A command takes the sequence that is shown when it runs, so it waits for what the one before it changed. */
  function enqueue(run: (subId: string, sequence: string) => Promise<CommandResult<string>>): Promise<void> {
    const target = subId;
    const isCurrent = () => !stopped && target !== null && target === subId;
    queue = queue.then(async () => {
      if (!isCurrent() || target === null || !state) return;
      try {
        const answer = await run(target, state.sequence);
        if (!isCurrent()) return;
        if (answer.status === "error") {
          // A stale sequence: the window moved on, and the next action uses what it shows then. A row outside the window
          // or a window that closed: it was opened or changed while the user scrolled.
          const passes = hasCode(answer.error, "ChatWindowStale", "ChatWindowAnchorOutside", "ChatWindowClosed");
          if (!passes) handlers.onError?.(answer.error);
          return;
        }
        const sequence = BigInt(answer.data);
        if (BigInt(state.sequence) < sequence) {
          await new Promise<void>((done) => waiting.push({ sequence, done }));
        }
      } catch (error) {
        if (isCurrent()) handlers.onError?.(error);
      }
    });
    return queue;
  }

  return {
    async page(direction) {
      if (paging || !state || !(direction === "forward" ? state.hasMoreAfter : state.hasMoreBefore)) return;
      paging = true;
      try {
        await enqueue((id, sequence) => commands.pageChatListWindow(id, sequence, direction, PAGE_ROWS));
      } finally {
        paging = false;
      }
    },
    async setVisibleAnchor(groupIdHex) {
      if (!state?.rows.some((row) => row.row.groupIdHex === groupIdHex)) return;
      if (state.anchor.type === "retained" && state.anchor.groupIdHex === groupIdHex) return;
      await enqueue((id, sequence) => commands.setChatListWindowAnchor(id, sequence, groupIdHex));
    },
    returnToTop: () => enqueue((id, sequence) => commands.returnChatListWindowToTop(id, sequence)),
    stop() {
      stopped = true;
      unfollow();
      release();
    },
  };
}
