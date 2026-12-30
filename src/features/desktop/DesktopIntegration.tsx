// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Session/NotificationResponseRouter.swift (a click waits for
// the chats), Core/WorkspaceState+Notifications.swift (handleNotificationResponse, the banner's words) and
// Features/Conversation/MessengerCommands.swift (what the menu offers and does)
// What the page does for the computer's integration: words notifications, opens the chat of a clicked one, does the menu
// bar's commands, and says what is on screen. Nothing on a phone.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp, useNavigation, useSession } from "../../app/context";
import type { DesktopSystem, NotificationRoute } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { t as translate, useT } from "../../i18n";
import { toasts } from "../../ui";
import { appLockOf } from "../lock/appLock";
import { desktopLabels, menuState, newChatSheet, runMenuCommand } from "./menu";
import { showInRange } from "../radio/inRangeNotice";
import { wordNotification } from "./words";

/** Which computer this is; `null` on a phone, `undefined` until it is known. */
export function useDesktopSystem(): DesktopSystem | null | undefined {
  const backend = useBackend();
  const [system, setSystem] = useState<DesktopSystem | null | undefined>(undefined);
  useEffect(() => {
    let current = true;
    backend.commands.desktopSystem().then(
      (answer) => current && setSystem(answer),
      () => current && setSystem(null),
    );
    return () => {
      current = false;
    };
  }, [backend]);
  return system;
}

export function DesktopIntegration() {
  const system = useDesktopSystem();
  return system ? <Integration system={system} /> : null;
}

function Integration({ system }: { system: DesktopSystem }) {
  const backend = useBackend();
  const t = useT();
  const { navigation, presentChat } = useApp();
  const { phase, accounts, activeAccountRef } = useSession();
  const navigationState = useNavigation();
  const lock = appLockOf(backend);
  const locked = useSyncExternalStore(lock.subscribe, () => lock.state().locked);
  const [opened, setOpened] = useState<NotificationRoute | null>(null);

  // The words of the menus and the tray follow the language.
  useEffect(() => {
    void backend.commands.setDesktopLabels(desktopLabels(t)).catch(() => {});
  }, [backend, t]);

  // A notification of the chat on screen is not shown while the window has the focus.
  const { visibleChat } = navigationState;
  useEffect(() => {
    void backend.commands.setDesktopNotificationFocus(visibleChat).catch(() => {});
  }, [backend, visibleChat]);

  // What the menu bar offers.
  const signedIn = phase.kind === "ready" && activeAccountRef !== null && !locked;
  const sheetOpen = useSyncExternalStore(newChatSheet.subscribe, newChatSheet.isOpen);
  const state = menuState(navigationState, { signedIn, newChatOpen: sheetOpen });
  const { messenger, newChatOpen, chatOpen, infoOpen } = state;
  useEffect(() => {
    void backend.commands.setMenuState({ messenger, newChatOpen, chatOpen, infoOpen }).catch(() => {});
  }, [backend, messenger, newChatOpen, chatOpen, infoOpen]);

  useBackendEvent("menuCommandChosen", ({ command }) => {
    const now = navigation.state();
    switch (command) {
      case "settings":
        navigation.showSection("settings");
        break;
      case "newChat":
        if (signedIn) {
          if (now.section !== "chats") navigation.showSection("chats");
          // The list's button opens it, once the list is there.
          setTimeout(() => runMenuCommand("newChat"));
        }
        break;
      case "toggleSidebar":
        if (signedIn) navigation.toggleList();
        break;
      case "toggleInfo":
        if (now.section === "chats" && now.items.chats !== null) navigation.setDetails(!now.details.chats);
        break;
    }
  });

  // Windows and Linux have no menu bar: the same keys with Ctrl.
  useEffect(() => {
    if (system === "macos") return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
      const command = event.key === "," ? "settings" : event.key.toLowerCase() === "n" ? "newChat" : null;
      if (command === null) return;
      event.preventDefault();
      if (command === "settings") navigation.showSection("settings");
      else if (signedIn) {
        if (navigation.state().section !== "chats") navigation.showSection("chats");
        setTimeout(() => runMenuCommand("newChat"));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [system, navigation, signedIn]);

  // The back end decided; the page words it, with the account's nickname for the sender.
  useBackendEvent("desktopNotificationDue", ({ presentation }) => {
    backend.commands.showDesktopNotification(wordNotification(presentation, translate)).then(
      (answer) => {
        if (answer.status === "error" && answer.error.code !== "unsupported") {
          toasts.error({ title: translate("desktop.notification-failed") });
        }
      },
      () => {},
    );
  });

  // A contact came within radio range while the internet is down (#1046): the back end decided, the page words it.
  useBackendEvent("radioContactInRange", (notice) => {
    const account = accounts.find(({ accountIdHex }) => accountIdHex.toLowerCase() === notice.accountIdHex.toLowerCase());
    showInRange(backend, notice, account && !account.signedOut ? account.accountRef : null, translate).catch(() => {});
  });

  // A click opens the chat on its account once the chats can be shown. A newer click replaces it.
  const take = useCallback(() => {
    backend.commands.takeOpenedNotification().then(
      (route) => route !== null && setOpened(route),
      () => {},
    );
  }, [backend]);
  useEffect(take, [take]);
  useBackendEvent("desktopNotificationOpened", take);

  /** Counts the questions about a chat's holders: an answer to an older one is dropped. */
  const asked = useRef(0);
  const ready = opened !== null && phase.kind === "ready" && !locked;
  useEffect(() => {
    if (!ready || opened === null) return;
    setOpened(null);
    const { groupIdHex, messageIdHex } = opened;
    const account = accounts.find(({ accountRef }) => accountRef === opened.accountRef);
    if (account && !account.signedOut) {
      presentChat({ groupIdHex, accountRef: opened.accountRef, messageIdHex: messageIdHex ?? undefined });
      return;
    }
    // Its account is gone: the chat still opens when the active account has it, as on a Mac.
    const unavailable = () => toasts.error({ title: translate("desktop.notification-unavailable") });
    if (activeAccountRef === null) return unavailable();
    // Only a newer click, or the end of the screen, drops the answer: taking the click (`setOpened(null)` above) draws
    // this again, which must not.
    asked.current += 1;
    const own = asked.current;
    backend.commands.chatLinkDestination(groupIdHex, activeAccountRef).then(
      (leads) => {
        if (asked.current !== own) return;
        // In the active account only: a click on a notification moves to no other one.
        if (leads.status === "ok" && leads.data.type === "open" && leads.data.accountRef === activeAccountRef) {
          presentChat({ groupIdHex, accountRef: activeAccountRef, messageIdHex: messageIdHex ?? undefined });
        } else unavailable();
      },
      () => asked.current === own && unavailable(),
    );
  }, [ready, opened, accounts, activeAccountRef, backend, presentChat]);
  useEffect(
    () => () => {
      asked.current += 1;
    },
    [],
  );

  return null;
}
