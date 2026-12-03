// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift (perform, setPinned, setArchived,
// markRead, markUnread, presentChatMutationFailure) and whitenoise-mac/whitenoise-mac/Core/WorkspaceState+ChatList.swift
// (mutes are MDK's, not the device's)
// Doing something to a chat. The windows bring the result; here is what is under way and what failed.
import { useCallback, useEffect, useRef, useState } from "react";
import { answeredError, type ChatListRow } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { type MuteDuration, mutedUntilMs } from "../../backend/chatListQuery";
import { useBackend } from "../../backend/context";
import { presentError, t } from "../../i18n";
import { toasts } from "../../ui";
import type { ChatAction } from "./actions";
import type { Departure } from "./ChatDeparture";

/** The account was switched: the user left what they asked for. */
const wasLeft = (error: unknown) => (answeredError(error) as { code?: unknown } | null)?.code === "scopeClosed";

export type ChatActions = ReturnType<typeof useChatActions>;

export function useChatActions(scopeId: string) {
  const { commands } = useBackend();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  /** The same, at once. */
  const running = useRef(new Set<string>());
  const pinning = useRef(false);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  const run = useCallback(async (id: string, work: () => Promise<unknown>, failed: (error: unknown) => void) => {
    // One at a time for a chat.
    if (running.current.has(id)) return;
    running.current.add(id);
    setBusy(new Set(running.current));
    try {
      await work();
    } catch (error) {
      if (current.current && !wasLeft(error)) failed(error);
    } finally {
      running.current.delete(id);
      setBusy(new Set(running.current));
    }
  }, []);

  const tryAgain = (title: string) => () => toasts.error({ title, message: t("chats.try-again") });

  /** Everything but muting, which asks for how long, and leaving and deleting, which ask first (`depart`). */
  const perform = useCallback(
    async (action: Exclude<ChatAction, "mute" | "leave" | "delete">, row: ChatListRow) => {
      const id = row.groupIdHex;
      switch (action) {
        case "read": {
          // Reading the newest message reads all before it, and clears the user's own mark too.
          const messageIdHex = row.lastMessage?.messageIdHex;
          const work = async () => {
            if (messageIdHex) await unwrap(commands.markTimelineMessageRead(scopeId, id, messageIdHex));
            else if (row.manuallyMarkedUnread) await unwrap(commands.setChatManuallyUnread(scopeId, id, false));
            else throw new Error("nothing to mark as read");
          };
          return run(id, work, tryAgain(t("chats.read-failed")));
        }
        case "unread":
          return run(
            id,
            () => unwrap(commands.setChatManuallyUnread(scopeId, id, true)),
            tryAgain(t("chats.unread-failed")),
          );
        case "pin":
        case "unpin": {
          // The order of all pins changes with each.
          if (pinning.current) return;
          pinning.current = true;
          const work = () => unwrap(commands.setChatPinned(scopeId, id, action === "pin"));
          await run(id, work, tryAgain(t("chats.pin-failed")));
          pinning.current = false;
          return;
        }
        case "unmute":
          return run(id, () => unwrap(commands.clearChatMuted(scopeId, id)), tryAgain(t("chats.notifications-failed")));
        case "archive":
        case "unarchive":
          return run(
            id,
            () => unwrap(commands.setGroupArchived(scopeId, id, action === "archive")),
            (error) => toasts.error(presentError(t("chats.archive-failed"), error)),
          );
      }
    },
    [commands, scopeId, run],
  );

  const mute = useCallback(
    (id: string, duration: MuteDuration) =>
      run(
        id,
        () => unwrap(commands.setChatMuted(scopeId, id, mutedUntilMs(duration))),
        tryAgain(t("chats.notifications-failed")),
      ),
    [commands, scopeId, run],
  );

  /** Leaving and deleting, which ask first: <ChatDeparture> shows each until it is answered and done. */
  const [departures, setDepartures] = useState<readonly Departure[]>([]);
  const depart = useCallback((departure: Departure) => {
    if (running.current.has(departure.id)) return;
    setDepartures((now) => (now.some(({ id }) => id === departure.id) ? now : [...now, departure]));
  }, []);
  const departing = useCallback((id: string, on: boolean) => {
    if (on) running.current.add(id);
    else running.current.delete(id);
    setBusy(new Set(running.current));
  }, []);
  const departed = useCallback((id: string) => setDepartures((now) => now.filter((one) => one.id !== id)), []);

  return { busy, perform, mute, departures, depart, departing, departed };
}
