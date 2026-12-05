// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationViewModel.swift (the window: opening,
// following, its commands) and whitenoise-mac/whitenoise-mac/Features/Conversation/ConversationViewModel.swift (the unread
// divider, how a jump ends)
// One open conversation: its window, kept open, and what the reader asks of it.
import type {
  Backend,
  ConversationAnchorKind,
  ConversationOpenTarget,
  ConversationPageDirection,
  ConversationWindowRevision,
  ConversationWindowUpdate,
} from "../../../backend/backend";
import { answeredError } from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { applyConversationUpdate, type ConversationState } from "../../../backend/conversation";
import { followSubscription } from "../../../backend/subscription";
import {
  createPageAdmission,
  executeCommand,
  isAfter,
  needsLatestCommand,
  runCommand,
  type CommandResolution,
  type ViewportIntent,
  type WindowCommand,
} from "./intent";

export interface ConversationWindowState {
  /** The last one that was shown; it stays while the window is opened again. Null until the first. */
  window: ConversationState | null;
  /** What went wrong since the last update. Show it with `userFacingError`. */
  error: unknown;
  intent: ViewportIntent;
  loadingOlder: boolean;
  loadingNewer: boolean;
  /** A page was asked for and timed out: it may still come, and until then no other one is asked for. */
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

/** How long a stale command waits for the update that overtook it, in milliseconds. */
const updateWait = 500;

const isMissing = (error: unknown) =>
  hasCode(error, "ConversationWindowMessageNotRetained", "ConversationWindowInvalidTarget");

export function anchorMessage({ anchor, messages }: ConversationState): string | null {
  return (anchor.index === null ? undefined : messages[anchor.index]?.timeline.messageIdHex) ?? null;
}

let lastKey = 0;

export function createConversationWindow({ backend, scopeId, groupIdHex, messageIdHex = null }: ConversationWindowOptions) {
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
  const admission = createPageAdmission();
  let close: (() => void) | null = null;
  /** Null while no window is open. */
  let subId: string | null = null;
  /** The next opening is at the latest message: the one asked for is gone. */
  let targetGone = false;
  /** Changes with each navigation: what was queued for an earlier one is void. */
  let navigation = 0;
  let pendingAnchor: string | null = null;
  /** The last move to the latest message or to another one was refused. */
  let navigationFailed = false;
  /**
   * Why a page or the move to the latest message was refused; shown until a page comes or the reader moves on. A jump says
   * itself how it ended.
   */
  let commandFailure: unknown = null;
  let queue: Promise<unknown> = Promise.resolve();
  /** The chat's read state, made once before the first window opens. */
  let readState: Promise<void> | null = null;
  /** Counts up with each start and its end: an opening that waited for the read state is void after either. */
  let starts = 0;

  function set(change: Partial<ConversationWindowState>) {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  }

  function moved() {
    navigationFailed = false;
    commandFailure = null;
  }

  function wake() {
    for (const waiter of [...waiters]) waiter();
  }

  /** Resolves when `done` holds, or after `limit` milliseconds. */
  function until(done: () => boolean, limit?: number): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        waiters.delete(check);
        clearTimeout(timer);
        resolve();
      };
      const check = () => {
        if (done()) finish();
      };
      const timer = limit === undefined ? undefined : setTimeout(finish, limit);
      waiters.add(check);
      check();
    });
  }

  const revision = () => state.window?.revision ?? null;
  const holds = (id: string) => state.window?.messages.some(({ timeline }) => timeline.messageIdHex === id) ?? false;
  const isPaging = () => admission.isAwaiting();

  function openTarget(): ConversationOpenTarget {
    if (targetGone) return { type: "latest" };
    const id = state.window === null ? messageIdHex : state.intent.type === "history" ? state.intent.messageIdHex : null;
    if (id !== null) return { type: "message", messageIdHex: id };
    return { type: state.window === null ? "automatic" : "latest" };
  }

  function install(update: ConversationWindowUpdate, isSnapshot: boolean) {
    const first = state.window === null;
    const window = applyConversationUpdate(isSnapshot ? null : state.window, update);
    const change: Partial<ConversationWindowState> = { window, error: null };
    if (first) {
      const at = anchorMessage(window);
      const { firstUnreadMessageIdHex, unreadCount } = window.readState;
      change.openedAt = { kind: window.anchor.kind, messageIdHex: at };
      change.firstUnread = unreadCount > 0 ? firstUnreadMessageIdHex : null;
      if (window.anchor.kind === "firstUnread" || window.anchor.kind === "message") {
        change.intent = { type: "history", messageIdHex: at };
      }
    }
    const wasAwaiting = isPaging();
    admission.observe(window.revision);
    if (wasAwaiting && !isPaging()) commandFailure = null;
    change.error = commandFailure;
    change.awaitingPage = isPaging();
    set(change);
    wake();
  }

  function enqueue(command: WindowCommand): Promise<CommandResolution<ConversationWindowRevision>> {
    const window = subId;
    const intended = navigation;
    const result = queue.then(() => perform(command, window, intended));
    queue = result;
    return result;
  }

  async function perform(
    command: WindowCommand,
    window: string | null,
    intended: number,
  ): Promise<CommandResolution<ConversationWindowRevision>> {
    let attempted: ConversationWindowRevision | null = null;
    const isOpen = () => window !== null && subId === window;
    const result = await runCommand<ConversationWindowRevision>({
      isCurrent() {
        if (!isOpen() || navigation !== intended) return false;
        if (command.type === "page") return !isPaging();
        if (command.type === "anchor") return pendingAnchor === command.messageIdHex && holds(command.messageIdHex);
        return true;
      },
      revision,
      waitForUpdate: (overtaken) => until(() => !isOpen() || revision() !== overtaken, updateWait),
      execute(current) {
        attempted = current;
        return unwrap(executeCommand(backend.commands, window ?? "", command, current));
      },
    });
    if (!isOpen()) return { type: "superseded" };
    if (result.type === "applied") {
      if (command.type !== "anchor") moved();
      if (command.type === "page" && state.error !== null) set({ error: null });
      // The answer names the revision; its messages come over the channel.
      await until(() => !isOpen() || isAfter(revision() ?? result.value, result.value, true));
      return isOpen() ? result : { type: "superseded" };
    }
    if (result.type === "superseded") return result;

    const change: Partial<ConversationWindowState> = {};
    const { error } = result;
    // An anchor is only a hint.
    const overtaken = hasCode(error, "ConversationWindowStale", "ConversationWindowAnchorOutside");
    // A page that was overtaken is asked for again.
    if (command.type === "latest" || (command.type === "page" && !overtaken)) {
      commandFailure = answeredError(error);
      change.error = commandFailure;
    }
    if (result.type === "awaitingProjection") {
      if (command.type === "page" && attempted) admission.awaitCompletion(attempted, revision());
      change.awaitingPage = isPaging();
    } else {
      if (command.type === "anchor" && pendingAnchor === command.messageIdHex) pendingAnchor = null;
      if (overtaken) change.pagingRetry = state.pagingRetry + 1;
      if (command.type === "latest" || command.type === "jump") navigationFailed = true;
    }
    set(change);
    return result;
  }

  function isFollowingLatest(): boolean {
    return !needsLatestCommand({
      hasWindow: state.window !== null,
      intent: state.intent,
      hasMoreAfter: state.window?.hasMoreAfter ?? false,
      pendingAnchor,
      navigationFailed,
    });
  }

  /** The window follows new messages again. */
  async function followLatest(): Promise<void> {
    if (isFollowingLatest()) return;
    moved();
    navigation += 1;
    pendingAnchor = null;
    set({ intent: { type: "followingLatest" } });
    await enqueue({ type: "latest" });
  }

  /** The message the reader looks at; the window stays around it. */
  function setVisibleAnchor(id: string) {
    if (!state.window || !holds(id)) return;
    const wasFollowing = state.intent.type === "followingLatest";
    if (!wasFollowing && pendingAnchor === id) return;
    navigationFailed = false;
    pendingAnchor = id;
    if (state.intent.type !== "history" || state.intent.messageIdHex !== id) {
      set({ intent: { type: "history", messageIdHex: id } });
    }
    if (wasFollowing || id !== anchorMessage(state.window)) void enqueue({ type: "anchor", messageIdHex: id });
  }

  async function page(direction: ConversationPageDirection): Promise<void> {
    const loading = direction === "older" ? "loadingOlder" : "loadingNewer";
    const more = direction === "older" ? state.window?.hasMoreBefore : state.window?.hasMoreAfter;
    if (subId === null || !more || state[loading] || isPaging()) return;
    set({ [loading]: true });
    try {
      await enqueue({ type: "page", direction });
    } finally {
      set({ [loading]: false });
    }
  }

  function open() {
    close = followSubscription<ConversationWindowUpdate>(
      backend,
      (channel) => backend.commands.openConversationWindow(scopeId, groupIdHex, openTarget(), null, 0, channel),
      {
        onSnapshot(snapshot, id) {
          subId = id;
          admission.reset();
          targetGone = false;
          pendingAnchor = null;
          install(snapshot, true);
        },
        onUpdate: (update) => install(update, false),
        onError(error) {
          if (!isMissing(error)) {
            set({ error: answeredError(error) });
            return;
          }
          // It opens again by itself, and then at the latest message. Only the first opening says so: reopened, the
          // message the reader was at went away by itself.
          targetGone = true;
          set({
            intent: { type: "followingLatest" },
            openingTargetUnavailable: state.window === null || state.openingTargetUnavailable,
          });
        },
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
      readState ??= backend.commands.initializeChatReadState(scopeId, groupIdHex).then(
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
    isFollowingLatest,
    followLatest,
    setVisibleAnchor,
    loadOlder: () => page("older"),
    loadNewer: () => page("newer"),

    /** Where the reader came to rest. */
    reportViewport(atTail: boolean, visible: string | null) {
      if (atTail && !state.window?.hasMoreAfter) {
        if (state.intent.type !== "followingLatest") void followLatest();
      } else if (visible !== null) {
        setVisibleAnchor(visible);
      }
    },

    /** A queued command outlives what asked for it: a new target needs to retire it, also one that is loaded. */
    supersedeNavigation() {
      navigation += 1;
    },

    async jumpTo(id: string): Promise<JumpOutcome> {
      moved();
      navigation += 1;
      pendingAnchor = null;
      set({ intent: { type: "history", messageIdHex: id } });
      const result = await enqueue({ type: "jump", messageIdHex: id });
      if (result.type === "superseded") return result;
      if (result.type === "applied") return { type: holds(id) ? "landed" : "notFound" };
      if (isMissing(result.error)) return { type: "notFound" };
      return { type: "failed", error: result.error };
    },
  };
}

export type ConversationWindow = ReturnType<typeof createConversationWindow>;
