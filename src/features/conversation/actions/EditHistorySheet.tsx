// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageEditHistory.swift (EditHistorySheet)
// The accepted versions of a message, the newest first. MDK does not keep the text before the first edit among them.
import { useCallback, useEffect, useRef, useState } from "react";
import type { TimelineEditVersion } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useT, userFacingError } from "../../../i18n";
import { Button, EmptyState, ErrorState, LoadingState, Sheet } from "../../../ui";
import { useDisplayLocale } from "../messages/useMarkdown";
import { type VersionRow, versionTime, withVersions } from "./rules";
import type { Acting } from "./useActing";

const pageSize = 50;

export function EditHistorySheet({
  acting,
  messageIdHex,
  editCount,
  onClose,
}: {
  acting: Acting;
  messageIdHex: string;
  editCount: number;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const { commands } = useBackend();
  const { scopeId, groupIdHex } = acting.options;
  const [rows, setRows] = useState<VersionRow[]>([]);
  const [cursor, setCursor] = useState<TimelineEditVersion | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<unknown>(null);
  const [hasMore, setHasMore] = useState(false);
  const shown = useRef(true);
  const running = useRef(false);

  const load = useCallback(
    async (before: TimelineEditVersion | null) => {
      if (running.current) return;
      running.current = true;
      setStatus("loading");
      try {
        const page = await unwrap(
          commands.messageEditHistory(scopeId, groupIdHex, messageIdHex, before?.editedAt ?? null, before?.messageIdHex ?? null, pageSize),
        );
        if (!shown.current) return;
        const oldest = page.versions[0] ?? null;
        setRows((known) => withVersions(known, page.versions, editCount));
        setHasMore(page.hasMoreBefore && oldest !== null);
        setCursor(oldest);
        setStatus("ready");
      } catch (failure) {
        if (!shown.current) return;
        setError(failure);
        setStatus("failed");
      } finally {
        running.current = false;
      }
    },
    [commands, scopeId, groupIdHex, messageIdHex, editCount],
  );

  useEffect(() => {
    shown.current = true;
    void load(null);
    return () => {
      shown.current = false;
    };
    // The count of the moment it was opened.
  }, [load]);

  const retry = () => void load(cursor);
  return (
    <Sheet title={t("messageActions.edit-history")} onClose={onClose} data-testid="edit-history">
      {rows.length === 0 ? (
        status === "loading" ? (
          <LoadingState />
        ) : status === "failed" ? (
          <ErrorState title={t("messageActions.history-failed")} message={userFacingError(error)} onRetry={retry} />
        ) : (
          <EmptyState icon="clock" title={t("messageActions.no-versions")} />
        )
      ) : (
        <>
          <ol className="action-versions">
            {rows.map((row) => (
              <li key={row.id} className={row.isCurrent ? "action-version" : "action-version action-version-past"} data-testid="version">
                <div className="action-version-head">
                  {row.isCurrent ? (
                    <span className="action-tag">{t("messageActions.current")}</span>
                  ) : (
                    <strong>{t("messageActions.version", { number: String(row.number) })}</strong>
                  )}
                  <time>{versionTime(row.editedAt, locale)}</time>
                </div>
                {row.text !== "" && <p>{row.text}</p>}
              </li>
            ))}
          </ol>
          {(status === "failed" || hasMore) && (
            <div className="action-sheet-foot">
              {status === "failed" && <p role="alert">{userFacingError(error)}</p>}
              <Button
                size="compact"
                emphasis="secondary"
                loading={status === "loading"}
                data-testid="more-versions"
                onClick={retry}
              >
                {t(status === "failed" ? "ui.retry" : "messageActions.load-more")}
              </Button>
            </div>
          )}
        </>
      )}
    </Sheet>
  );
}
