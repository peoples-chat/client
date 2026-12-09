// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatListSwipeAction.swift and
// ChatListSwipeActionsPresentation.swift
// What can be done to a chat from its row.
import type { PresentedChatRow } from "../../backend/backend";
import type { MessageKey } from "../../i18n";
import type { IconName } from "../../ui";

export type ChatAction =
  | "read"
  | "unread"
  | "pin"
  | "unpin"
  | "mute"
  | "unmute"
  | "archive"
  | "unarchive"
  | "leave"
  | "delete";

interface Look {
  icon: IconName;
  title: MessageKey;
  /** Where the menu says more than the swipe. */
  menuTitle?: MessageKey;
  /** The colour of the swipe. */
  tone: "read" | "pin" | "mute" | "archive" | "danger";
}

export const looks: Record<ChatAction, Look> = {
  read: { icon: "tick", title: "chats.action-read", tone: "read" },
  unread: { icon: "message", title: "chats.action-unread", tone: "read" },
  pin: { icon: "pin", title: "chats.action-pin", tone: "pin" },
  unpin: { icon: "pin", title: "chats.action-unpin", tone: "pin" },
  mute: { icon: "bell-off", title: "chats.action-mute", menuTitle: "chats.menu-mute", tone: "mute" },
  unmute: { icon: "bell", title: "chats.action-unmute", menuTitle: "chats.menu-unmute", tone: "mute" },
  archive: { icon: "archive", title: "chats.action-archive", tone: "archive" },
  unarchive: { icon: "archive", title: "chats.action-unarchive", tone: "archive" },
  leave: { icon: "arrow-up-right", title: "chats.action-leave", menuTitle: "chats.menu-leave", tone: "danger" },
  delete: { icon: "trash", title: "chats.action-delete", menuTitle: "chats.menu-delete", tone: "danger" },
};

const chosen = (candidates: [boolean, ChatAction][]) => candidates.flatMap(([may, action]) => (may ? [action] : []));

/** Swiped in from the start. The first is nearest the edge, and what a full swipe does. */
export const leadingActions = ({ actions }: PresentedChatRow): ChatAction[] =>
  chosen([
    [actions.canMarkRead, "read"],
    [actions.canMarkUnread, "unread"],
    [actions.canPin, "pin"],
    [actions.canUnpin, "unpin"],
  ]);

/**
 * Swiped in from the end. The first is nearest the edge, and what a full swipe does. A chat of two is not left but
 * deleted from this device (Brian, 2026-12-02; m-chat-actions): MDK offers a leave for it, and keeps it until a leave.
 * The note to self is not left (#395).
 */
export const trailingActions = ({ actions, row }: PresentedChatRow, { noteToSelf = false } = {}): ChatAction[] => {
  const direct = row.conversationKind === "direct";
  const leaves = actions.canStartLeave && !row.leaveRequestPending;
  return chosen([
    [actions.canRestore, "unarchive"],
    [actions.canMute || actions.canUnmute, row.muted ? "unmute" : "mute"],
    [leaves && !direct && !noteToSelf, "leave"],
    [actions.canDeleteLocal || (leaves && direct), "delete"],
    [actions.canArchive, "archive"],
  ]);
};

/** The order of the design's sheet (m-chat-actions). */
const menuOrder: ChatAction[] = [
  "pin",
  "unpin",
  "mute",
  "unmute",
  "read",
  "unread",
  "archive",
  "unarchive",
  "leave",
  "delete",
];

export function menuActions(chat: PresentedChatRow, options: { noteToSelf?: boolean } = {}): ChatAction[] {
  const offered = [...leadingActions(chat), ...trailingActions(chat, options)];
  return menuOrder.filter((action) => offered.includes(action));
}
