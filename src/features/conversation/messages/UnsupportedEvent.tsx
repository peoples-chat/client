// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/UnsupportedEventViews.swift
// An event of another app: a card that says so, and the event itself.
import { useState } from "react";
import type { MessageContent, TimelineMessageRecord } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, Icon, Sheet } from "../../../ui";
import { useCopy } from "../../../ui/Copy";
import { useDisplayLocale } from "./useMarkdown";

type Unsupported = Extract<MessageContent, { type: "unsupported" }>;

/** The core's word on the event, or null for a message that is no event of another app. */
const eventOf = ({ content }: TimelineMessageRecord): Unsupported | null => (content.type === "unsupported" ? content : null);

export function UnsupportedEventCard({ row, senderName }: { row: TimelineMessageRecord; senderName: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const event = eventOf(row);
  if (!event) return null;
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
      {open && <EventSheet row={row} event={event} senderName={senderName} onClose={() => setOpen(false)} />}
    </>
  );
}

function EventSheet({
  row,
  event,
  senderName,
  onClose,
}: {
  row: TimelineMessageRecord;
  event: Unsupported;
  senderName: string;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  const { json } = event;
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
