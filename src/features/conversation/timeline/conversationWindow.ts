// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (the window: opening,
// following, its commands) and whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationViewModel.swift (the unread
// divider, how a jump ends)
// One open conversation: its window, kept open, and what the reader asks of it. The core runs the window's commands one at
// a time with its newest state, tries again what another state overtook, and opens at the latest messages when the one
// asked for is gone (conversation/navigation.rs).
import type {
  Backend,
  ConversationAnchorKind,
  ConversationOpenTarget,
  ConversationPageDirection,
  ConversationWindowUpdate,
} from "../../../backend/backend";
import { answeredError } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { applyConversationUpdate, type ConversationState } from "../../../backend/conversation";
import { followSubscription } from "../../../backend/subscription";
import type { ViewportIntent } from "./intent";

export interface ConversationWindowState {
  /** The last one that was shown; it stays while the window is opened again. Null until the first. */
  window: ConversationState | null;
  /** What went wrong since the last update. Show it with `userFacingError`. */
  error: unknown;
  intent: ViewportIntent;
  loadingOlder: boolean;
  loadingNewer: boolean;
  /** A page timed out: it may still come, and until then no other one is asked for. */
  awaitingPage: boolean;
  /** Counts up when a page was refused for what another update changed, so that its edge asks again. */
  pagingRetry: number;
  /** Where the first window was opened. */
  openedAt: { kind: ConversationAnchorKind; messageIdHex: string | null } | null;
  /** The first unread message as the conversation was opened; reading on does not move it. */
  firstUnread: string | null;
  /** The message the conversation was opened for is gone, and it shows the latest ones. */
  openingTargetUnavailable: boolean;
}

export type JumpOutcome =
  | { type: "landed" }
  /** MDK no longer has the message. */
  | { type: "notFound" }
  /** The window or the storage failed; the message may well be there. */
  | { type: "failed"; error: unknown }
  /** The reader asked for something else meanwhile. */
  | { type: "superseded" };

export interface ConversationWindowOptions {
  backend: Backend;
  scopeId: string;
  groupIdHex: string;
  /** Opens at this message instead of the first unread one. */
  messageIdHex?: string | null;
}

/** How long a jump that landed waits for the window that has the message, in milliseconds. */
const landingWait = 500;

export function anchorMessage({ anchor, messages }: ConversationState): string | null {
  return (anchor.index === null ? undefined : messages[anchor.index]?.timeline.messageIdHex) ?? null;
}

let lastKey = 0;

export function createConversationWindow({ backend, scopeId, groupIdHex, messageIdHex = null }: ConversationWindowOptions) {
  const { commands } = backend;
  let state: ConversationWindowState = {
    window: null,
    error: null,
    intent: { type: "followingLatest" },
    loadingOlder: false,
    loadingNewer: false,
    awaitingPage: false,
    pagingRetry: 0,
    openedAt: null,
    firstUnread: null,
    openingTargetUnavailable: false,
  };
  const listeners = new Set<() => void>();
  /** Run when a window was installed or it ended. */
  const waiters = new Set<() => void>();
  let close: (() => void) | null = null;
  /** Null while no window is open. */
  let subId: string | null = null;
  /** Counts the reader's moves: a jump that another one followed was superseded. */
  let moves = 0;
  /**
   * Why a page or the move to the latest message was refused; shown until a page comes or the reader moves on. A jump says
   * itself how it ended.
   */
  let commandFailure: unknown = null;
  /** The chat's read state, made once before the first window opens. */
  let readState: Promise<void> | null = null;
  /** Counts up with each start and its end: an opening that waited for the read state is void after either. */
  let starts = 0;

  function set(change: Partial<ConversationWindowState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  function wake() {
    for (const waiter of [...waiters]) waiter();
  }

  /** Resolves when `done` holds, or after `limit` milliseconds. */
  function until(done: () => boolean, limit: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        waiters.delete(check);
        clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (done()) finish();
      };
      const timer = setTimeout(finish, limit);
      waiters.add(check);
      check();
    });
  }

  const holds = (id: string) => state.window?.messages.some(({ timeline }) => timeline.messageIdHex === id) ?? false;

  function openTarget(): ConversationOpenTarget {
    const id = state.window === null ? messageIdHex : state.intent.type === "history" ? state.intent.messageIdHex : null;
    if (id !== null) return { type: "message", messageIdHex: id };
    return { type: state.window === null ? "automatic" : "latest" };
  }

  function install(update: ConversationWindowUpdate, isSnapshot: boolean) {
    const first = state.window === null;
    const window = applyConversationUpdate(isSnapshot ? null : state.window, update);
    const change: Partial<ConversationWindowState> = { window, awaitingPage: update.awaitingPage };
    if (first) {
      const at = anchorMessage(window);
      const { firstUnreadMessageIdHex, unreadCount } = window.readState;
      change.openedAt = { kind: window.anchor.kind, messageIdHex: at };
      change.firstUnread = unreadCount > 0 ? firstUnreadMessageIdHex : null;
      change.openingTargetUnavailable = update.targetGone;
      if (window.anchor.kind === "firstUnread" || window.anchor.kind === "message") {
        change.intent = { type: "history", messageIdHex: at };
      }
    } else if (isSnapshot && update.targetGone) {
      // Opened again at the latest: the message the reader was at went away by itself.
      change.intent = { type: "followingLatest" };
    }
    if (state.awaitingPage && !update.awaitingPage) commandFailure = null;
    change.error = commandFailure;
    set(change);
    wake();
  }

  function moved() {
    moves += 1;
    commandFailure = null;
    return moves;
  }

  function failed(error: unknown) {
    commandFailure = answeredError(error);
    set({ error: commandFailure });
  }

  /** The window follows new messages again. */
  async function followLatest(): Promise<void> {
    const window = subId;
    if (window === null) return;
    moved();
    set({ intent: { type: "followingLatest" } });
    try {
      await unwrap(commands.returnConversationWindowToLatest(window));
    } catch (error) {
      if (subId === window) failed(error);
    }
  }

  /** The message the reader looks at; the window stays around it. */
  function setVisibleAnchor(id: string) {
    if (subId === null || !holds(id)) return;
    if (state.intent.type === "history" && state.intent.messageIdHex === id) return;
    set({ intent: { type: "history", messageIdHex: id } });
    void commands.setConversationWindowAnchor(subId, id).catch(() => undefined);
  }

  /** A page on one side, around `visible`, the message the reader sees. */
  async function page(direction: ConversationPageDirection, visible: string | null): Promise<void> {
    const loading = direction === "older" ? "loadingOlder" : "loadingNewer";
    const more = direction === "older" ? state.window?.hasMoreBefore : state.window?.hasMoreAfter;
    const window = subId;
    if (window === null || !more || state[loading] || state.awaitingPage) return;
    if (visible !== null && holds(visible)) set({ intent: { type: "history", messageIdHex: visible } });
    set({ [loading]: true });
    try {
      const answer = await unwrap(commands.pageConversationWindow(window, direction, visible));
      if (subId !== window) return;
      if (answer === "waiting") set({ awaitingPage: true });
      else if (answer === "added") {
        commandFailure = null;
        if (state.error !== null) set({ error: null });
      }
    } catch (error) {
      if (subId !== window) return;
      // One that another update overtook is asked for again.
      if (hasCode(error, "ConversationWindowStale", "ConversationWindowAnchorOutside")) set({ pagingRetry: state.pagingRetry + 1 });
      else failed(error);
    } finally {
      set({ [loading]: false });
    }
  }

  function open() {
    close = followSubscription<ConversationWindowUpdate>(
      backend,
      (channel) => commands.openConversationWindow(scopeId, groupIdHex, openTarget(), null, 0, channel),
      {
        onSnapshot(snapshot, id) {
          subId = id;
          install(snapshot, true);
        },
        onUpdate: (update) => install(update, false),
        onError: (error) => set({ error: answeredError(error) }),
        onScopeClosed: stop,
      },
    );
  }

  function stop() {
    close?.();
    close = null;
    subId = null;
    wake();
  }

  lastKey += 1;
  return {
    /** Another one for each. */
    key: lastKey,
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /**
     * Opens the window and keeps it open until the returned function is called. First the chat's read state is made, once
     * (WorkspaceState+Timeline.swift, performTimelineLoad): without it MDK counts nothing that comes later as unread. It
     * is best-effort; the window opens anyway.
     */
    start() {
      stop();
      const ticket = ++starts;
      readState ??= commands.initializeChatReadState(scopeId, groupIdHex).then(
        () => undefined,
        () => undefined,
      );
      void readState.then(() => {
        if (ticket === starts && close === null) open();
      });
      return () => {
        starts += 1;
        stop();
      };
    },
    /** The reader's Retry: opens it again at once. */
    retry() {
      stop();
      set({ error: null });
      open();
    },
    /**
     * Messages left without the window being told, as when they expired, a shorter timer pruned them, or the group was
     * rejoined (refreshTimelineWindowAfterLocalPrune): it is opened again where the reader is, at the latest messages when
     * it follows them. What is shown stays until the new window comes. Nothing happens while it is not open.
     */
    reopen() {
      if (close === null) return;
      stop();
      open();
    },

    holds,
    followLatest,
    setVisibleAnchor,
    loadOlder: (visible: string | null = null) => page("older", visible),
    loadNewer: (visible: string | null = null) => page("newer", visible),

    /** Where the reader came to rest. */
    reportViewport(atTail: boolean, visible: string | null) {
      if (atTail && !state.window?.hasMoreAfter) {
        if (state.intent.type !== "followingLatest") void followLatest();
      } else if (visible !== null) {
        setVisibleAnchor(visible);
      }
    },

    async jumpTo(id: string): Promise<JumpOutcome> {
      const window = subId;
      if (window === null) return { type: "superseded" };
      const move = moved();
      set({ intent: { type: "history", messageIdHex: id } });
      let answer;
      try {
        answer = await unwrap(commands.jumpConversationWindowToMessage(window, id));
      } catch (error) {
        return move === moves && subId === window ? { type: "failed", error } : { type: "superseded" };
      }
      if (answer === "landed") await until(() => holds(id) || subId !== window || move !== moves, landingWait);
      if (move !== moves || subId !== window || answer === "superseded") return { type: "superseded" };
      return { type: answer === "landed" && holds(id) ? "landed" : "notFound" };
    },
  };
}

export type ConversationWindow = ReturnType<typeof createConversationWindow>;
