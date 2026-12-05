// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/DeviceLinkCodeView.swift (DeviceLinkCodeView,
// DeviceLinkStatusHeader) and the instruction rows of NewDeviceLinkView.swift and AddDeviceView.swift. Layout: m-device-link
import { useState } from "react";
import type { DeviceLinkEmoji } from "../../backend/backend";
import { useT, userFacingError } from "../../i18n";
import { Icon, type IconName, Spinner } from "../../ui";
import { emojiLabel } from "./presentation";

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

/** The seven emoji both devices show. People compare the pictures; MDK's English description is what is spoken. */
export function EmojiCode({ code }: { code: readonly DeviceLinkEmoji[] }) {
  const t = useT();
  return (
    <ol className="device-code" aria-label={t("devices.emoji-code")} data-testid="emoji-code">
      {code.map((item, index) => (
        <li key={index} className="device-code-item" aria-label={emojiLabel(item, index + 1, code.length, t)}>
          <span className="device-code-emoji" aria-hidden="true">
            {item.emoji}
          </span>
          <span className="device-code-description" aria-hidden="true">
            {item.description}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Numbered steps. */
export function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="device-steps">
      {steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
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
