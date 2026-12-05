// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Group/GroupModerationView.swift (GroupModerationModel,
// GroupModerationView), Conversation/MessageReportsView.swift (ReportDetailsView) and
// whitenoise-mac/whitenoise-mac/Views/GroupModerationSection.swift
// A group's reports, for its admins: what was reported and by whom, and Dismiss or Delete.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ContentReport, TimelineMessageRecord } from "../../backend/backend";
import { unwrap } from "../../backend/call";
import { useBackend } from "../../backend/context";
import { useLanguage, useT, userFacingError } from "../../i18n";
import { Button, ConfirmDialog, Icon, ListRow, Sheet, Spinner, useLatest } from "../../ui";
import { npubOf } from "../conversation/messages/bech32";
import { personLines } from "../people/identity";
import { groupOutcome, type SendAcceptDisposition } from "./rules";
import "./safety.css";

/** What somebody is called here; null when the chat does not know. */
export type NameOf = (accountIdHex: string) => string | null;

/** White Noise asks for as many as there can be on a page. */
const pageSize = 100;

interface Entry {
  report: ContentReport;
  /** As it is stored here; null when it is not. */
  message: TimelineMessageRecord | null;
}

interface Place {
  scopeId: string;
  groupIdHex: string;
  /** Only active admins review reports. */
  isAdmin: boolean;
}

/** The reports that wait for an admin, page by page, and what is done with them. */
export function useGroupReports({ scopeId, groupIdHex, isAdmin }: Place) {
  const t = useT();
  const { commands } = useBackend();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  /** On their way, and not confirmed: by report, whether it was a deletion. */
  const [pending, setPending] = useState<ReadonlyMap<string, boolean>>(new Map());
  const request = useRef(0);
  const latest = useLatest({ entries, nextCursor, loading, acting });

  const load = useCallback(
    async (more = false) => {
      if (latest.current.acting) return;
      if (!isAdmin) {
        request.current++;
        setEntries([]);
        setNextCursor(null);
        setLoading(false);
        return;
      }
      if (more && (latest.current.loading || latest.current.nextCursor === null)) return;
      const mine = ++request.current;
      setLoading(true);
      setError(null);
      try {
        const page = await unwrap(
          commands.contentReports(scopeId, groupIdHex, null, more ? latest.current.nextCursor : null, pageSize),
        );
        const rows: Entry[] = [];
        for (const report of page.reports) {
          if (report.dismissed) continue;
          const message = await unwrap(commands.reportedMessage(scopeId, groupIdHex, report.messageIdHex));
          rows.push({ report, message });
        }
        if (request.current !== mine) return;
        setPending((before) => {
          const after = new Map(before);
          for (const report of page.reports) if (report.dismissed) after.delete(report.reportIdHex);
          for (const row of rows) if (row.message?.deleted) after.delete(row.report.reportIdHex);
          return after;
        });
        const existing = more ? latest.current.entries : [];
        const ids = new Set(existing.map(({ report }) => report.reportIdHex));
        setEntries([...existing, ...rows.filter(({ report }) => !ids.has(report.reportIdHex))]);
        setNextCursor(page.nextCursor);
      } catch (failure) {
        if (request.current === mine) setError(userFacingError(failure));
      } finally {
        if (request.current === mine) setLoading(false);
      }
    },
    [commands, scopeId, groupIdHex, isAdmin],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Dismisses the report, or deletes its message for everyone. Then reads them again, as MDK says what happened. */
  const act = async (entry: Entry, deleting: boolean) => {
    const id = entry.report.reportIdHex;
    if (latest.current.acting || pending.has(id) || !isAdmin) return;
    request.current++;
    setLoading(false);
    setActing(true);
    latest.current.acting = true;
    setError(null);
    let failed = false;
    try {
      const summary = await unwrap(
        deleting
          ? commands.deleteMessage(scopeId, groupIdHex, entry.report.messageIdHex)
          : commands.dismissReports(scopeId, groupIdHex, [id], ""),
      );
      const disposition: SendAcceptDisposition = summary.acceptDisposition;
      setStatus(groupOutcome(disposition, t));
      if (disposition !== "published") setPending((before) => new Map(before).set(id, deleting));
    } catch (failure) {
      failed = true;
      setError(userFacingError(failure));
    }
    setActing(false);
    latest.current.acting = false;
    if (!failed) await load();
  };

  return { entries, nextCursor, loading, acting, error, status, pending, load, act };
}

/**
 * How many reports wait for an admin, as the first page counts them: "100+" when there are more. Null until known, and
 * for who is not an admin.
 */
function useWaitingReports({ scopeId, groupIdHex, isAdmin }: Place, revision: number): string | null {
  const { commands } = useBackend();
  const [count, setCount] = useState<string | null>(null);
  useEffect(() => {
    if (!isAdmin) {
      setCount(null);
      return;
    }
    let current = true;
    void (async () => {
      try {
        const page = await unwrap(commands.contentReports(scopeId, groupIdHex, null, null, pageSize));
        const waiting = page.reports.filter((report) => !report.dismissed).length;
        if (current) setCount(waiting === 0 ? null : `${waiting}${page.nextCursor === null ? "" : "+"}`);
      } catch {
        // The sheet says why; the row only goes without its count.
        if (current) setCount(null);
      }
    })();
    return () => {
      current = false;
    };
  }, [commands, scopeId, groupIdHex, isAdmin, revision]);
  return count;
}

/** For a group's details: the way to its reports, with how many wait (5.3.19), for its admins only. */
export function ReportsRow(props: Place & { nameOf: NameOf }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  // Read again once the sheet closes, where reports were dealt with.
  const [revision, setRevision] = useState(0);
  const count = useWaitingReports(props, revision);
  if (!props.isAdmin) return null;
  return (
    <>
      <ListRow
        icon="flag"
        label={t("safety.reports")}
        value={count ?? undefined}
        chevron
        data-testid="open-reports"
        onClick={() => setOpen(true)}
      />
      {open && (
        <GroupReportsSheet
          {...props}
          onClose={() => {
            setOpen(false);
            setRevision((before) => before + 1);
          }}
        />
      )}
    </>
  );
}

export function GroupReportsSheet({
  nameOf,
  onClose,
  ...place
}: Place & { nameOf: NameOf; onClose: () => void }) {
  const t = useT();
  return (
    <Sheet title={t("safety.moderation")} dismissible onClose={onClose} data-testid="group-reports">
      <GroupReports {...place} nameOf={nameOf} />
    </Sheet>
  );
}

export function GroupReports({ nameOf, ...place }: Place & { nameOf: NameOf }) {
  const t = useT();
  const reports = useGroupReports(place);
  const [deleting, setDeleting] = useState<Entry | null>(null);
  const { entries, loading, acting, error, status, pending, nextCursor } = reports;

  if (!place.isAdmin) {
    return (
      <p className="reports-note" role="status" data-testid="reports-admins-only">
        {t("safety.admins-only")}
      </p>
    );
  }
  return (
    <div className="reports" aria-busy={loading || acting || undefined} data-testid="reports">
      {status !== null && (
        <p className="reports-note" role="status" data-testid="reports-status">
          {status}
        </p>
      )}
      {error !== null && (
        <div className="safety-error" role="alert" data-testid="reports-error">
          <p>{error}</p>
          <Button size="compact" emphasis="secondary" data-testid="reports-retry" onClick={() => void reports.load()}>
            {t("safety.retry")}
          </Button>
        </div>
      )}
      {entries.length === 0 && !loading && nextCursor === null && error === null && (
        <p className="reports-note" role="status" data-testid="no-reports">
          {t("safety.no-reports")}
        </p>
      )}
      {entries.length > 0 && (
        <ul className="report-list" aria-label={t("safety.reports")}>
          {entries.map((entry) => (
            <ReportCard
              key={entry.report.reportIdHex}
              entry={entry}
              nameOf={nameOf}
              pending={pending.has(entry.report.reportIdHex)}
              disabled={acting || pending.has(entry.report.reportIdHex)}
              onDismiss={() => void reports.act(entry, false)}
              onDelete={() => setDeleting(entry)}
            />
          ))}
        </ul>
      )}
      {(loading || acting) && (
        <div className="reports-progress" role="status" aria-label={t("ui.loading")} data-testid="reports-loading">
          <Spinner />
        </div>
      )}
      {nextCursor !== null && (
        <Button
          size="standard"
          emphasis="secondary"
          disabled={loading || acting}
          data-testid="reports-more"
          onClick={() => void reports.load(true)}
        >
          {t("safety.load-more")}
        </Button>
      )}
      {deleting && (
        <ConfirmDialog
          title={t("safety.delete-title")}
          message={t("safety.delete-explained")}
          action={{ label: t("safety.delete-message"), destructive: true }}
          onConfirm={() => void reports.act(deleting, true)}
          onClose={() => setDeleting(null)}
          data-testid="delete-reported"
        />
      )}
    </div>
  );
}

function ReportCard({
  entry: { report, message },
  nameOf,
  pending,
  disabled,
  onDismiss,
  onDelete,
}: {
  entry: Entry;
  nameOf: NameOf;
  pending: boolean;
  disabled: boolean;
  onDismiss: () => void;
  onDelete: () => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const when = (seconds: number, options: Intl.DateTimeFormatOptions) =>
    new Date(seconds * 1000).toLocaleString(locale, options);
  const reason = t(`safety.reason-${report.reason}`);
  // Somebody the chat does not know is a short key, never a hex one.
  const named = (accountIdHex: string) => personLines(nameOf(accountIdHex), npubOf(accountIdHex)).title;
  return (
    <li className="report-card" data-testid="report">
      <div className="report-head">
        <span className="report-reason">
          <Icon name="flag" size={18} />
          <span>{reason}</span>
        </span>
        <time className="report-time" dateTime={new Date(report.reportedAt * 1000).toISOString()}>
          {when(report.reportedAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
        </time>
      </div>
      <p className="report-by">{t("safety.reported-by", { name: named(report.reporter) })}</p>
      {report.explanation !== "" && <p className="report-explanation">{[...report.explanation].slice(0, 1000).join("")}</p>}
      <div className="report-message" data-testid="reported-message">
        {message === null ? (
          <p className="report-unavailable">{t("safety.message-unavailable")}</p>
        ) : (
          <>
            <p className="report-sender">{named(message.sender)}</p>
            <p className={message.deleted ? "report-unavailable" : "report-text"}>
              {message.deleted ? t("safety.message-deleted") : message.plaintext}
            </p>
            <time className="report-time" dateTime={new Date(message.timelineAt * 1000).toISOString()}>
              {when(message.timelineAt, { year: "numeric", month: "short", day: "numeric" })}
            </time>
          </>
        )}
      </div>
      {pending && <p className="report-time">{t("safety.delivery-pending")}</p>}
      <div className="report-actions">
        <Button size="compact" emphasis="secondary" icon="tick" disabled={disabled} data-testid="report-dismiss" onClick={onDismiss}>
          {t("safety.dismiss")}
        </Button>
        <Button
          size="compact"
          emphasis="danger"
          icon="trash"
          disabled={disabled || message === null || message.deleted}
          data-testid="report-delete"
          onClick={onDelete}
        >
          {t("safety.delete")}
        </Button>
      </div>
    </li>
  );
}
