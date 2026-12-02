// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-mac/whitenoise-mac/Views/BlockedLeaveViews.swift, and the cancel of
// whitenoise-ios/whitenoise-ios/Group/BlockedLeave.swift
// A leave MDK cannot finish because the account became the only admin, and MDK's Cancel on this device.
import { useEffect, useRef, useState } from "react";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { presentError, t, useT } from "../../../i18n";
import { Button, InfoCard, toasts } from "../../../ui";
import { cancelBlockedLeave, cancelLeaveMessage } from "./leave";
import "./lifecycle.css";

export function useCancelLeave(scopeId: string, groupIdHex: string, refresh: () => Promise<unknown>) {
  const { commands } = useBackend();
  const [cancelling, setCancelling] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const shown = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    shown.current = controller;
    setFailure(null);
    return () => controller.abort();
  }, [scopeId, groupIdHex]);

  async function cancel() {
    if (cancelling) return;
    const signal = shown.current?.signal;
    setCancelling(true);
    setFailure(null);
    const outcome = await cancelBlockedLeave(() => unwrap(commands.cancelLeave(scopeId, groupIdHex)), refresh, signal);
    if (signal?.aborted || outcome.type === "cancelled") return;
    setCancelling(false);
    if (outcome.type === "failed") {
      setFailure(presentError(t("groupLifecycle.cancel-failed"), outcome.error).message);
      return;
    }
    const message = cancelLeaveMessage(outcome);
    if (outcome.type === "rejoined" && message) toasts.success({ title: message });
    else setFailure(message);
  }

  return { cancelling, failure, cancel };
}

export function BlockedLeaveNotice({
  canCancel,
  cancelling,
  failure,
  onCancel,
  "data-testid": testId = "blocked-leave",
}: {
  canCancel: boolean;
  cancelling: boolean;
  failure: string | null;
  onCancel: () => void;
  "data-testid"?: string;
}) {
  const t = useT();
  return (
    <div data-testid={testId} role="status">
      <InfoCard icon="info" tone="warning" title={t("groupLifecycle.blocked-title")}>
        <p className="lifecycle-card-body">{t("groupLifecycle.blocked-detail")}</p>
        {canCancel && (
          <div className="lifecycle-card-actions">
            <Button
              emphasis="secondary"
              size="compact"
              disabled={cancelling}
              loading={cancelling}
              data-testid={`${testId}-cancel`}
              onClick={onCancel}
            >
              {t("groupLifecycle.blocked-cancel")}
            </Button>
          </div>
        )}
        {failure && (
          <p className="lifecycle-card-error" role="alert" data-testid={`${testId}-failure`}>
            {failure}
          </p>
        )}
      </InfoCard>
    </div>
  );
}
