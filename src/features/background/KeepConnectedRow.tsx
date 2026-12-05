// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/state/
// NotificationDeliveryController.kt (setBackgroundConnectionEnabled) and res/values/strings.xml
// (keep_connected_in_background, keep_connected_in_background_detail).
import { useCallback, useEffect, useState } from "react";
import type { BackgroundConnection } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { SwitchRow, toasts } from "../../ui";
import { backgroundErrorToast, useBackgroundConnectionNotices } from "./background";

/**
 * The switch of the background connection, for the notification settings of the active account. Only Android has one:
 * elsewhere this shows nothing.
 */
export function KeepConnectedRow({ accountRef }: { accountRef: string | null }) {
  const t = useT();
  const backend = useBackend();
  const [connection, setConnection] = useState<BackgroundConnection | null>(null);
  const [busy, setBusy] = useState(false);

  // What is shown stays until the next answer: the switch does not blink while it is read again.
  const read = useCallback(async () => {
    const answer = await backend.commands.backgroundConnection();
    if (answer.status === "ok") setConnection(answer.data);
  }, [backend]);
  useEffect(() => {
    void read();
  }, [read]);
  useBackgroundConnectionNotices(() => void read());

  if (!connection?.available) return null;

  const change = async (enabled: boolean) => {
    setBusy(true);
    const answer = await backend.commands.setBackgroundConnectionEnabled(accountRef, enabled);
    setBusy(false);
    if (answer.status === "error") {
      toasts.error(backgroundErrorToast(answer.error));
      await read();
      return;
    }
    setConnection(answer.data);
    toasts.success({ title: t(answer.data.enabled ? "background.enabled" : "background.disabled") });
  };

  return (
    <SwitchRow
      icon="globe"
      label={t("background.keep-connected")}
      subtitle={t("background.keep-connected-detail")}
      checked={connection.enabled}
      disabled={busy}
      onChange={(enabled) => void change(enabled)}
      data-testid="keep-connected"
    />
  );
}
