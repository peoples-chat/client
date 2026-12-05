// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Features/ChatList/AccountAttentionViewModel.swift and
// ChatListViewModel.swift (runSubscription: the loop that follows a subscription and opens it again)
import type { Backend, ChannelId, OpenResult, SubscriptionMessage } from "./backend";

/**
 * Calls an area's open command: `(channel) => backend.commands.openChatList(scopeId, channel)`. `reopening` is true once
 * it has been open before.
 */
export type Open<T> = (channel: ChannelId, reopening: boolean) => Promise<OpenResult<T>>;

export interface SubscriptionHandlers<T> {
  /** The first state, and again each time it was opened again: it replaces everything shown. */
  onSnapshot(snapshot: T, subId: string, reopened: boolean): void;
  onUpdate(data: T): void;
  /**
   * It could not be opened, or a read failed. It is followed all the same, so keep showing the last state; the next
   * snapshot or update means the trouble is over. The error is an `OpenError`, or what the call threw: show it with
   * `userFacingError`.
   */
  onError?(error: unknown): void;
  /** Its scope closed. Nothing more comes, and it is not opened again. */
  onScopeClosed?(): void;
}

const FIRST_RETRY_MS = 250;
const LAST_RETRY_MS = 4000;

/** Opens a subscription and keeps it open until the returned function is called. No handler runs after that. */
export function followSubscription<T>(backend: Backend, open: Open<T>, handlers: SubscriptionHandlers<T>): () => void {
  let stopped = false;
  let retryMs = FIRST_RETRY_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let subId: string | null = null;
  let wasOpen = false;

  // What the user left needs no answer; a back end that is gone closed it.
  const ignore = () => {};
  const close = (id: string) => void backend.commands.closeSubscription(id).catch(ignore);

  const retry = () => {
    timer = setTimeout(() => void attempt(), retryMs);
    retryMs = Math.min(retryMs * 2, LAST_RETRY_MS);
  };

  const handle = (message: SubscriptionMessage<T>) => {
    if (stopped) return;
    switch (message.type) {
      case "update":
        try {
          handlers.onUpdate(message.data);
        } finally {
          void backend.commands.ackSubscription(message.subId).catch(ignore);
        }
        break;
      case "failed":
        handlers.onError?.(message.error);
        break;
      case "ended":
        subId = null;
        retry();
    }
  };

  const attempt = async () => {
    // Messages can come before the answer to the open command, and belong after its snapshot.
    let early: SubscriptionMessage<T>[] | null = [];
    const channel = backend.channel<T>((message) => {
      if (early) early.push(message);
      else handle(message);
    });

    let result: OpenResult<T>;
    try {
      result = await open(channel, wasOpen);
    } catch (error) {
      if (stopped) return;
      retry();
      handlers.onError?.(error);
      return;
    }
    if (stopped) {
      if (result.status === "ok") close(result.data.subId);
      return;
    }
    if (result.status === "error") {
      if (result.error.code === "scopeClosed") {
        stopped = true;
        handlers.onScopeClosed?.();
      } else {
        // Before the handler, which may stop it.
        retry();
        handlers.onError?.(result.error);
      }
      return;
    }

    const reopened = wasOpen;
    wasOpen = true;
    subId = result.data.subId;
    retryMs = FIRST_RETRY_MS;
    const waiting = early;
    early = null;
    try {
      handlers.onSnapshot(result.data.snapshot, result.data.subId, reopened);
    } finally {
      for (const message of waiting) handle(message);
    }
  };

  void attempt();
  return () => {
    stopped = true;
    clearTimeout(timer);
    if (subId !== null) close(subId);
    subId = null;
  };
}
