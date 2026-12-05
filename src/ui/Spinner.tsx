// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: the ProgressView and ContentUnavailableView uses in whitenoise-ios/RootView.swift
import type { ReactNode } from "react";
import { t } from "../i18n";
import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";

/** Decorative: what is loading is said by what it stands in. */
export function Spinner({ size = 20 }: { size?: number }) {
  return (
    <svg className="ui-spinner" aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

export function LoadingState({ label = t("ui.loading") }: { label?: string }) {
  return (
    <div className="ui-state" role="status" data-testid="loading-state">
      <Spinner size={28} />
      <p>{label}</p>
    </div>
  );
}

/** A pane with nothing in it, with the next step if there is one. */
export function EmptyState({
  icon,
  title,
  children,
  action,
}: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="ui-state" data-testid="empty-state">
      {icon && <Icon name={icon} size={56} />}
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** A pane that could not be shown. It stays until the retry works. */
export function ErrorState({
  title,
  message,
  retrying,
  onRetry,
  retryLabel = t("ui.retry"),
  "data-testid": testId = "error-state",
}: {
  title: string;
  message?: string;
  retrying?: boolean;
  onRetry?: () => void;
  /** When the way out is another one, such as Reload. */
  retryLabel?: string;
  "data-testid"?: string;
}) {
  return (
    <div className="ui-state ui-state-error" role="alert" data-testid={testId}>
      <Icon name="info" size={56} />
      <h2>{title}</h2>
      {message && <p>{message}</p>}
      {onRetry && (
        <Button size="compact" loading={retrying} onClick={onRetry} data-testid="retry">
          {retryLabel}
        </Button>
      )}
    </div>
  );
}
