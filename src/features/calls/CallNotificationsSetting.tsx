// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Board 1.8.8 (m-notifications): "Calls / Notify me about calls"; design audit P3.
// The account's "Notify me about calls", on until turned off, kept by the back end beside the device's notification
// choices (core/crates/domain/src/notify/preferences.rs). Off, a phone's system call screen does not ring and no missed call is
// notified; the app still rings. Shown only in a build that can make calls, as the call buttons are.
import { useEffect, useState } from "react";
import { useActiveScopeId } from "../../app/context";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Icon, SectionHeading, SwitchRow } from "../../ui";
import { useCallsAvailable } from "./entry";
import { callNotificationsOn } from "./callNotifications";
import "../settings/system/system.css";

export function CallNotificationsSetting() {
  const t = useT();
  const backend = useBackend();
  const scopeId = useActiveScopeId();
  const available = useCallsAvailable();
  const [stored, setStored] = useState<{ scopeId: string; on: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (scopeId === null) return;
    let current = true;
    void callNotificationsOn(backend, scopeId).then((on) => current && setStored({ scopeId, on }));
    return () => {
      current = false;
    };
  }, [backend, scopeId]);

  if (scopeId === null || !available) return null;
  const known = stored?.scopeId === scopeId ? stored : null;

  // What is shown is what the back end kept: a write that fails keeps the choice in force, and says so.
  const change = async (on: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      const kept = await backend.commands.setCallNotifications(scopeId, on);
      if (kept.status === "error") throw kept.error;
      setStored({ scopeId, on: kept.data });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <SectionHeading>{t("calls.title")}</SectionHeading>
      <SwitchRow
        icon="phone"
        label={t("calls.notify-setting")}
        checked={known?.on ?? true}
        disabled={known === null || saving}
        data-testid="call-notifications"
        onChange={(on) => void change(on)}
      />
      {failed && (
        <p className="system-error" role="alert" data-testid="call-notifications-error">
          <Icon name="info" size={16} />
          {t("calls.notify-failed")}
        </p>
      )}
    </>
  );
}
