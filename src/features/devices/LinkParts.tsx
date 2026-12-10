// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkCodeView.swift (DeviceLinkStatusHeader).
// Layout: m-device-link. Its emoji code (DeviceLinkCodeView) is not here: devices link by QR code only (#473).
import { useState } from "react";
import { userFacingError } from "../../i18n";
import { Icon, type IconName, Spinner } from "../../ui";

/** A large symbol over a title and what it means, for the steps of a link. */
export function StatusHeader({
  icon,
  tone = "accent",
  title,
  message,
  progress = false,
}: {
  icon: IconName;
  tone?: "accent" | "success" | "warning";
  title: string;
  message?: string | null;
  progress?: boolean;
}) {
  return (
    <div className="device-status" data-testid="device-status">
      <span className={`device-status-icon device-status-${tone}`}>
        {progress ? <Spinner /> : <Icon name={icon} size={40} />}
      </span>
      <h3 className="device-status-title">{title}</h3>
      {message && (
        <p className="device-status-message" role="status">
          {message}
        </p>
      )}
    </div>
  );
}

/** One action at a time, and what went wrong with the last one. */
export function useRun() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (key: string, action: () => Promise<unknown>) => {
    if (busy !== null) return;
    setBusy(key);
    setError(null);
    action().then(
      () => setBusy(null),
      (failure: unknown) => {
        setBusy(null);
        setError(userFacingError(failure));
      },
    );
  };
  return { busy, error, run, setError };
}

/** The error of the last action, read out when it comes. */
export function RunError({ error }: { error: string | null }) {
  if (error === null) return null;
  return (
    <p className="device-error" role="alert" data-testid="device-error">
      <Icon name="info" size={20} />
      <span>{error}</span>
    </p>
  );
}
