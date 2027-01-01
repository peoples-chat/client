// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no such card: its notification settings say when notifications are off
// (whitenoise-ios/whitenoise-ios/Settings/NotificationSettingsView.swift). The chat list's card while the active account's
// notifications are off (#409), shown once for each account: a later visit to the list does not show it again.
import { useEffect, useRef, useState } from "react";
import { useApp, useSession } from "../../app/context";
import { deviceStorage } from "../../app/deviceStorage";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import { notifyPermissionDenied } from "../push/delivery";
import { openSettingsPage } from "../settings/account/pageIds";
import "./notifications.css";

/** The accounts (`accountIdHex`) whose list showed the card. Kept over a restart. */
export const offCardSeenKey = "notifications.offCardSeen";

function seen(): string[] {
  try {
    const value: unknown = JSON.parse(deviceStorage().getItem(offCardSeenKey) ?? "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Whether the card is due: the active account's notifications are off, or the phone refused them, and its list never
 * showed the card before.
 */
export function useNotificationsOffCard() {
  const { commands } = useBackend();
  const { navigation } = useApp();
  const { accounts, activeAccountRef } = useSession();
  const active = accounts.find(
    ({ accountRef, accountIdHex }) => accountRef === activeAccountRef || accountIdHex === activeAccountRef,
  );
  const accountRef = active?.accountRef ?? null;
  const accountIdHex = active?.accountIdHex ?? null;
  // Read once for this list: the card that is being shown stays until it is put away.
  const [before] = useState(() => new Set(seen()));
  const [off, setOff] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (accountRef === null) return;
    let current = true;
    // Off: the account's notifications, or a phone's permission, which nothing shows without.
    Promise.all([commands.notificationSettings(accountRef), notifyPermissionDenied(commands)]).then(
      ([settings, denied]) => {
        if (!current || settings.status !== "ok") return;
        if (!settings.data.localNotificationsEnabled || denied) setOff(settings.data.accountIdHex);
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [commands, accountRef]);

  const due = accountIdHex !== null && off === accountIdHex && !before.has(accountIdHex) && !closed;
  return {
    due,
    /** The card is on the screen: it is not shown on a later visit. */
    shown() {
      if (accountIdHex === null) return;
      const ids = seen();
      if (!ids.includes(accountIdHex)) deviceStorage().setItem(offCardSeenKey, JSON.stringify([...ids, accountIdHex]));
    },
    dismiss: () => setClosed(true),
    turnOn() {
      setClosed(true);
      openSettingsPage(navigation, "notifications");
    },
  };
}

export function NotificationsOffCard({ card }: { card: ReturnType<typeof useNotificationsOffCard> }) {
  const t = useT();
  // Once, when the card comes on the screen.
  const shown = useRef(card.shown);
  useEffect(() => shown.current(), []);
  return (
    <div className="notifications-off-card" data-testid="notifications-off-card">
      <Icon name="bell-off" size={22} />
      <div className="notifications-off-text">
        <p className="notifications-off-title">{t("notifications.off-card-title")}</p>
        <p>{t("notifications.off-card-text")}</p>
      </div>
      <div className="notifications-off-actions">
        <Button size="compact" emphasis="text" data-testid="notifications-off-dismiss" onClick={card.dismiss}>
          {t("notifications.off-card-dismiss")}
        </Button>
        <Button size="compact" emphasis="secondary" data-testid="notifications-off-turn-on" onClick={card.turnOn}>
          {t("notifications.off-card-action")}
        </Button>
      </div>
    </div>
  );
}
