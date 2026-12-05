// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/UnsupportedEventViews.swift
// An event of another app: a card that says so, and the event itself.
import { useState } from "react";
import type { TimelineMessageRecord } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, Icon, Sheet } from "../../../ui";
import { useCopy } from "../../../ui/Copy";
import { eventJson, unsupportedEvent } from "./rules";
import { useDisplayLocale } from "./useMarkdown";

export function UnsupportedEventCard({ row, senderName }: { row: TimelineMessageRecord; senderName: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const event = unsupportedEvent(row);
  return (
    <>
      <button type="button" className="message-event" data-testid="unsupported-event" onClick={() => setOpen(true)}>
        <span className="message-event-kind">
          <Icon name="file" size={16} />
          <strong>{t("messages.unsupported")}</strong> <span>{t("messages.kind", { kind: String(event.kind) })}</span>
        </span>
        {event.title && <span className="message-event-title">{event.title}</span>}
        {event.summary && <span className="message-event-summary">{event.summary}</span>}
        <span className="message-event-more">
          {t("messages.view-event-data")}
          <Icon name="chevron-right" size={14} />
        </span>
      </button>
      {open && <EventSheet row={row} senderName={senderName} onClose={() => setOpen(false)} />}
    </>
  );
}

function EventSheet({
  row,
  senderName,
  onClose,
}: {
  row: TimelineMessageRecord;
  senderName: string;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const event = unsupportedEvent(row);
  const json = eventJson(row);
  const { copied, copy } = useCopy(json);
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(row.timelineAt * 1000);
  return (
    <Sheet title={t("messages.event-data")} onClose={onClose} data-testid="event-sheet">
      <div className="message-sheet-body">
        <p className="message-event-kind">{t("messages.kind", { kind: String(event.kind) })}</p>
        {event.title && <p className="message-event-title">{event.title}</p>}
        {event.summary && <p className="message-event-summary">{event.summary}</p>}
        <p className="message-event-summary">{t("messages.by-at", { name: senderName, date })}</p>
        <Button emphasis="secondary" size="compact" data-testid="copy-json" onClick={() => void copy()}>
          {copied ? t("ui.copied") : t("messages.copy-json")}
        </Button>
        <pre className="message-json ui-mono" tabIndex={0} aria-label={t("messages.event-data")} data-testid="event-json">
          {json}
        </pre>
      </div>
    </Sheet>
  );
}
