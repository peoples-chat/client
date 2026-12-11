// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Core/AppNotifications.swift (handle(route:), the routes that
// wait until the app is ready, the "Notification failed" toast), Core/AppState+Routing.swift (presentNotification),
// Core/NotificationCoordinator.swift ("Notifications unavailable") and Core/NavigationState.swift (the visible chat)
// The page's side of the phone's notifications: a tapped one opens its chat once somebody is signed in and the app is
// unlocked, the back end hears which chat is on screen, and what went wrong is told in a toast.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useApp, useNavigation, useSession } from "../../app/context";
import type { NotificationProblemKind, NotificationRoute } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { t } from "../../i18n";
import { toasts } from "../../ui";
import { sizeNotice } from "../conversation/composer/sizeLimit";
import { appLockOf } from "../lock/appLock";
import { radioChannelIndex } from "../radio/channels";

/** What a problem says. A notification's action that failed while the app is in front is told here; in the background
 * the back end tells it in a notification. */
export function problemToast(kind: NotificationProblemKind): { title: string; message: string } {
  switch (kind) {
    case "unavailable":
      return { title: t("notifications.unavailable"), message: t("notifications.keep-trying") };
    case "failed":
      return { title: t("notifications.failed"), message: t("notifications.keep-trying") };
    case "replyNotSent":
      return { title: t("notifications.reply-not-sent"), message: t("notifications.open-chat-to-try-again") };
    case "markReadFailed":
      return { title: t("notifications.mark-read-failed"), message: t("notifications.open-chat-to-try-again") };
    case "replyTooLong":
      return sizeNotice(t, true);
  }
}

const visible = () => typeof document === "undefined" || document.visibilityState === "visible";

export function LocalNotifications() {
  const backend = useBackend();
  const { presentChat } = useApp();
  const { phase } = useSession();
  const { visibleChat, appActive, section, items, activeAccountRef } = useNavigation();
  const lock = appLockOf(backend);
  const locked = useSyncExternalStore(lock.subscribe, () => lock.state().locked);
  const [route, setRoute] = useState<NotificationRoute | null>(null);
  const [shown, setShown] = useState(visible);

  // Taps, those that came before the page too. Opening each in turn leaves the newest open.
  const take = useCallback(() => {
    backend.commands.takeNotificationRoutes().then(
      (routes) => {
        const newest = routes.at(-1);
        if (newest) setRoute(newest);
      },
      () => {},
    );
  }, [backend]);
  useEffect(take, [take]);
  useBackendEvent("notificationOpened", take);

  const ready = route !== null && phase.kind === "ready" && !locked;
  useEffect(() => {
    if (!ready || route === null) return;
    setRoute(null);
    presentChat({
      groupIdHex: route.groupIdHex,
      accountRef: route.accountRef,
      messageIdHex: route.messageIdHex ?? undefined,
    });
  }, [ready, route, presentChat]);

  // The chat on screen: a notification of it is not shown while the app is.
  useEffect(() => {
    const change = () => setShown(visible());
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  // The chat open in the chats section, in the active account.
  // A radio channel (#510) is not a chat the back end notifies of.
  const open = section === "chats" && items.chats !== null && radioChannelIndex(items.chats) === null && activeAccountRef !== null;
  const accountRef = visibleChat?.accountRef ?? (open ? activeAccountRef : null);
  const groupIdHex = visibleChat?.groupIdHex ?? (open ? items.chats : null);
  useEffect(() => {
    backend.commands.setNotificationFocus({ appActive: appActive && shown, accountRef, groupIdHex }).catch(() => {});
  }, [backend, appActive, shown, accountRef, groupIdHex]);

  useBackendEvent("notificationProblem", ({ kind }) => toasts.error(problemToast(kind)));

  return null;
}
