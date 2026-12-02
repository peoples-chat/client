// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Settings/QuarantinedGroupsView.swift and QuarantinedGroupsViewModel.swift
// The stored groups that could not be opened, why, and a retry that changes nothing else.
import { useCallback, useEffect, useRef, useState } from "react";
import type { QuarantinedGroup } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { presentError, t, userFacingError, useT } from "../../../i18n";
import { Button, EmptyState, ErrorState, Icon, LoadingState, SectionHeading, toasts } from "../../../ui";
import { type ChatScope, useChatScope } from "../../chats/useChats";
import { quarantineReason, shortId, sortedQuarantined } from "./presentation";
import "./lifecycle.css";

export function QuarantinedGroupsPage() {
  const { state, reload } = useChatScope();
  if (state.status === "failed") return <ErrorState title={userFacingError(state.error)} onRetry={reload} />;
  if (state.status !== "ready" || !state.data) return <LoadingState />;
  return <Quarantined key={state.data.scopeId} scope={state.data} />;
}

type RetryStatus = { type: "stillQuarantined" } | { type: "failed"; message: string };

function useQuarantined({ scopeId }: ChatScope) {
  const { commands } = useBackend();
  const [groups, setGroups] = useState<QuarantinedGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryStatus, setRetryStatus] = useState<Record<string, RetryStatus>>({});
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const ticket = useRef(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const mine = ++ticket.current;
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = sortedQuarantined(await unwrap(commands.quarantinedGroups(scopeId)));
      if (!live.current || mine !== ticket.current) return;
      const ids = new Set(loaded.map((group) => group.groupIdHex));
      setGroups(loaded);
      setRetryStatus((current) => Object.fromEntries(Object.entries(current).filter(([id]) => ids.has(id))));
    } catch (error) {
      if (live.current && mine === ticket.current) setLoadError(userFacingError(error));
    } finally {
      if (live.current && mine === ticket.current) setLoading(false);
    }
  }, [commands, scopeId]);

  useEffect(() => void reload(), [reload]);

  async function retry({ groupIdHex }: QuarantinedGroup) {
    if (retrying.has(groupIdHex)) return;
    setRetrying((current) => new Set(current).add(groupIdHex));
    setRetryStatus(({ [groupIdHex]: _, ...rest }) => rest);
    try {
      const recovered = await unwrap(commands.retryHydrateQuarantinedGroup(scopeId, groupIdHex));
      if (!live.current) return;
      if (recovered) {
        setGroups((current) => current.filter((group) => group.groupIdHex !== groupIdHex));
        toasts.success({ title: t("groupLifecycle.recovered") });
      } else {
        setRetryStatus((current) => ({ ...current, [groupIdHex]: { type: "stillQuarantined" } }));
        toasts.warning({ title: t("groupLifecycle.still-quarantined") });
      }
      await reload();
    } catch (error) {
      if (!live.current) return;
      const failure = presentError(t("groupLifecycle.retry-failed"), error);
      setRetryStatus((current) => ({ ...current, [groupIdHex]: { type: "failed", message: failure.message } }));
      toasts.error(failure);
    } finally {
      if (live.current) {
        setRetrying((current) => {
          const next = new Set(current);
          next.delete(groupIdHex);
          return next;
        });
      }
    }
  }

  return { groups, loading, loadError, retryStatus, retrying, reload, retry };
}

function Quarantined({ scope }: { scope: ChatScope }) {
  const t = useT();
  const model = useQuarantined(scope);
  const { groups, loading, loadError } = model;
  return (
    <div data-testid="quarantined-groups" aria-busy={loading}>
      {loading && groups.length === 0 ? (
        <LoadingState label={t("groupLifecycle.quarantined-loading")} />
      ) : groups.length === 0 && loadError === null ? (
        <EmptyState icon="shield-check" title={t("groupLifecycle.quarantined-empty")}>
          {t("groupLifecycle.quarantined-empty-detail")}
        </EmptyState>
      ) : (
        groups.length > 0 && (
          <section aria-labelledby="quarantined-heading">
            <SectionHeading id="quarantined-heading">{t("groupLifecycle.quarantined-groups")}</SectionHeading>
            <ul className="group-details-members">
              {groups.map((group) => (
                <li key={group.groupIdHex}>
                  <Row
                    group={group}
                    status={model.retryStatus[group.groupIdHex]}
                    retrying={model.retrying.has(group.groupIdHex)}
                    onRetry={() => void model.retry(group)}
                  />
                </li>
              ))}
            </ul>
          </section>
        )
      )}
      <p className="lifecycle-note">{t("groupLifecycle.quarantined-explainer")}</p>
      {loadError !== null && (
        <section aria-labelledby="quarantined-failed" data-testid="quarantined-load-failed">
          <SectionHeading id="quarantined-failed">{t("groupLifecycle.quarantined-load-failed")}</SectionHeading>
          <div className="quarantined-row">
            <p className="quarantined-status quarantined-status-failed" role="alert">
              {loadError}
            </p>
            <Button
              emphasis="secondary"
              size="compact"
              data-testid="quarantined-reload"
              onClick={() => void model.reload()}
            >
              {t("groupLifecycle.quarantined-retry-loading")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}

function Row({
  group,
  status,
  retrying,
  onRetry,
}: {
  group: QuarantinedGroup;
  status: RetryStatus | undefined;
  retrying: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const reason = quarantineReason(group.reason);
  const testId = `quarantined-${group.groupIdHex}`;
  return (
    <div className="quarantined-row" data-testid={testId}>
      <div className="quarantined-id">
        <span>{t("groupLifecycle.group-id")}</span>
        <span className="ui-mono">{shortId(group.groupIdHex)}</span>
      </div>
      <span className="quarantined-reason">
        <Icon name="info" size={18} />
        {reason.title}
      </span>
      <p className="quarantined-guidance">{reason.guidance}</p>
      {status?.type === "stillQuarantined" && (
        <p className="quarantined-status" data-testid={`${testId}-status`}>
          {t("groupLifecycle.still-quarantined-detail")}
        </p>
      )}
      {status?.type === "failed" && (
        <div className="quarantined-status quarantined-status-failed" data-testid={`${testId}-status`}>
          <strong>{t("groupLifecycle.retry-failed")}</strong>
          <p className="quarantined-guidance">{status.message}</p>
        </div>
      )}
      {reason.allowsRetry && (
        <Button
          emphasis="secondary"
          size="compact"
          disabled={retrying}
          loading={retrying}
          data-testid={`${testId}-retry`}
          onClick={onRetry}
        >
          {retrying ? t("groupLifecycle.retrying-recovery") : t("groupLifecycle.retry-recovery")}
        </Button>
      )}
    </div>
  );
}
