// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Conversation/MessengerCommands.swift
// (MessengerCommandContext: what the menu offers, newChat) and the words of the menus and the tray.
// The menu bar's commands reach the screen that does them: New chat is the list's own button.
import { useEffect } from "react";
import type { DesktopLabels, MenuCommand, MenuState } from "../../backend/backend";
import type { NavigationState } from "../../app/navigation";
import type { Translate } from "../../i18n";
import { useLatest } from "../../ui/useLatest";

type Handler = () => void;
const handlers = new Map<MenuCommand, Set<Handler>>();

/** Does the command where a screen has asked for it. False when none has. */
export function runMenuCommand(command: MenuCommand): boolean {
  const listening = [...(handlers.get(command) ?? [])];
  for (const handler of listening) handler();
  return listening.length > 0;
}

/** While the component is there, `command` does `handler`. */
export function useMenuCommand(command: MenuCommand, handler: Handler) {
  const latest = useLatest(handler);
  useEffect(() => {
    const run = () => latest.current();
    const set = handlers.get(command) ?? new Set();
    handlers.set(command, set);
    set.add(run);
    return () => {
      set.delete(run);
    };
  }, [command]);
}

/** The New chat sheets that are open; the Mac's `isNewChatComposerVisible`. */
let newChatSheets = 0;
const newChatListeners = new Set<() => void>();

function changeNewChatSheets(by: number) {
  newChatSheets += by;
  for (const listener of newChatListeners) listener();
}

/** Whether a New chat sheet is open: the menu's New Chat is off meanwhile. */
export const newChatSheet = {
  subscribe(listener: () => void) {
    newChatListeners.add(listener);
    return () => void newChatListeners.delete(listener);
  },
  isOpen: () => newChatSheets > 0,
};

/** While `open`, the New chat sheet counts as open for the menu bar. */
export function useNewChatSheet(open: boolean) {
  useEffect(() => {
    if (!open) return;
    changeNewChatSheets(1);
    return () => changeNewChatSheets(-1);
  }, [open]);
}

/** What the screen allows: the chats are there, and what is open in them. */
export function menuState(
  navigation: Pick<NavigationState, "section" | "items" | "details">,
  { signedIn, newChatOpen }: { signedIn: boolean; newChatOpen: boolean },
): MenuState {
  const chatOpen = signedIn && navigation.section === "chats" && navigation.items.chats !== null;
  return {
    messenger: signedIn,
    newChatOpen,
    chatOpen,
    infoOpen: chatOpen && navigation.details.chats,
  };
}

/** The words of the menus and the tray, in the language in use. */
export function desktopLabels(t: Translate): DesktopLabels {
  return {
    show: t("desktop.show"),
    quit: t("desktop.quit"),
    // The back end fills in the app's name and the number.
    trayUnread: t("desktop.tray-unread", { app: "{app}", count: "{count}" }),
    settings: t("desktop.menu-settings"),
    newChat: t("desktop.menu-new-chat"),
    file: t("desktop.menu-file"),
    edit: t("desktop.menu-edit"),
    view: t("desktop.menu-view"),
    window: t("desktop.menu-window"),
    conversation: t("desktop.menu-conversation"),
    toggleSidebar: t("desktop.menu-toggle-sidebar"),
    info: t("desktop.menu-info"),
    hideInfo: t("desktop.menu-hide-info"),
  };
}
