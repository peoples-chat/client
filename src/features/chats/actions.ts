// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Chats/ChatListSwipeAction.swift and
// ChatListSwipeActionsPresentation.swift
// How each thing that can be done to a chat from its row looks. Which a row offers, and in which order, the core says
// (`PresentedChatRow.offer`, chats/list/offer.rs).
import type { ChatAction } from "../../backend/backend";
import type { MessageKey } from "../../i18n";
import type { IconName } from "../../ui";

export type { ChatAction };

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
