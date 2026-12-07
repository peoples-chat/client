// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/
// NotificationsScreen.kt (NotificationDeliveryScreen: Delivery and its explainer; NotificationDeliverySelector;
// NativePushCapability.subtitleResource) and state/NotificationDeliveryControllerModeSelection.kt (applyMode: what the user
// is told). Layout: m-notifications' heading and choices; the design has no push (#1089).
//! Android's delivery in a build with push: "Push notifications" or "Local notifications", for every profile on the
//! device. Push is offered only where it can be used; Local always is.
import { useCallback, useEffect, useState } from "react";
import type {
  BackgroundConnection,
  NotificationPermission,
  NotificationSettings,
  PushStatus,
} from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { type MessageKey, useT } from "../../i18n";
import { RadioGroup, SectionHeading, toasts } from "../../ui";
import { backgroundErrorToast, useBackgroundConnectionNotices } from "../background/background";
import { type DeliveryMode, deliveryMode, pushUsable, selectDelivery } from "./delivery";
import type { ActionGate } from "./NativePush";

/** Why push cannot be used on this phone, as White Noise says it. */
const UNUSABLE: Partial<Record<NonNullable<PushStatus["unavailable"]>, MessageKey>> = {
  googlePlayServices: "notifications.push-needs-play-services",
  firebase: "notifications.push-needs-firebase",
};

export function DeliveryChoice({
  accountRef,
  accountRefs,
  settings,
  onSettings,
  status,
  permission,
  gate,
}: {
  accountRef: string | null;
  /** The signed-in profiles on this device. */
  accountRefs: readonly string[];
  settings: NotificationSettings | null;
  onSettings: (settings: NotificationSettings) => void;
  status: PushStatus | null;
  permission: NotificationPermission | null;
  gate: ActionGate;
}) {
  const t = useT();
  const { commands } = useBackend();
  const [connection, setConnection] = useState<BackgroundConnection | null>(null);

  const readConnection = useCallback(async () => {
    const answer = await commands.backgroundConnection();
    if (answer.status === "ok") setConnection(answer.data);
  }, [commands]);
  useEffect(() => {
    void readConnection();
  }, [readConnection]);
  useBackgroundConnectionNotices(() => void readConnection());

  const usable = pushUsable(status);
  const mode = deliveryMode(settings, connection, status);
  const unusable = status?.unavailable ? UNUSABLE[status.unavailable] : undefined;

  async function choose(next: DeliveryMode) {
    if (accountRef === null || next === mode || !gate.begin()) return;
    try {
      const failure = await selectDelivery(commands, next, accountRef, accountRefs);
      if (failure?.kind === "permissionNeeded") toasts.error({ title: t("background.permission-needed") });
      if (failure?.kind === "couldNotEnableNotifications") toasts.error({ title: t("background.couldnt-enable-notifications") });
      // White Noise tells only the background connection's own refusal (onBackgroundConnectionStartRejected).
      if (failure?.kind === "failed" && failure.error !== null) {
        const toast = backgroundErrorToast(failure.error);
        if (toast.message !== undefined) toasts.error(toast);
      }
    } finally {
      // What is shown is what holds now, whatever went through.
      const read = await commands.notificationSettings(accountRef);
      if (read.status === "ok") onSettings(read.data);
      await readConnection();
      gate.end();
    }
  }

  const options = [
    ...(usable
      ? [
          {
            value: "fcm" as const,
            label: t("notifications.delivery-push"),
            subtitle: t("notifications.delivery-push-detail"),
            "data-testid": "delivery-push",
          },
        ]
      : []),
    {
      value: "local" as const,
      label: t("notifications.delivery-local"),
      subtitle: t("notifications.delivery-local-detail"),
      "data-testid": "delivery-local",
    },
  ];

  return (
    <section data-testid="notification-delivery" data-mode={connection === null ? undefined : mode}>
      <SectionHeading>{t("notifications.delivery")}</SectionHeading>
      <RadioGroup
        label={t("notifications.delivery")}
        value={connection === null ? null : mode}
        options={options}
        disabled={accountRef === null || permission !== "granted" || gate.busy}
        onChange={(next) => void choose(next)}
        data-testid="delivery-choices"
      />
      {unusable !== undefined && (
        <p className="system-hint system-hint-after" data-testid="delivery-push-unusable">
          {t(unusable)}
        </p>
      )}
    </section>
  );
}
