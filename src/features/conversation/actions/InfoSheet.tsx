// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDetailsSheets.swift (MessageInfoSheet). Drawn as
// m-message-details, as 5.2.19 revises it (#988), with its Route section for what came by radio (#1081).
// When a message was sent and received, how it travelled, when it disappears, and who can read it.
import { type ReactNode, useEffect, useState } from "react";
import { useT } from "../../../i18n";
import { Icon, ListRow, SectionHeading, Sheet } from "../../../ui";
import { useDisplayLocale } from "../messages/useMarkdown";
import type { TimelineRow } from "../timeline/Timeline";
import { type DetailFact, messageDetails } from "./details";
import { expiryText } from "./rules";
import type { Acting } from "./useActing";

export function InfoSheet({
  acting,
  row,
  renderMessage,
  onClose,
}: {
  acting: Acting;
  row: TimelineRow;
  renderMessage: (row: TimelineRow) => ReactNode;
  onClose: () => void;
}) {
  const t = useT();
  const locale = useDisplayLocale();
  // As it is now, or, when it left the window, as it was.
  const id = row.message.timeline.messageIdHex;
  const message = acting.open.state.window?.messages.find(({ timeline }) => timeline.messageIdHex === id) ?? row.message;
  const { timeline } = message;

  const disappears = expiryText(timeline, Date.now(), locale, t) !== null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!disappears) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [disappears]);

  // What is not known is left out, not called "Unknown".
  const { delivery, route } = messageDetails(message, acting.viewer.ownAccountIdHex, locale, t);
  const expiry = disappears ? expiryText(timeline, now, locale, t) : null;
  return (
    <Sheet title={t("messageActions.info-title")} onClose={onClose} data-testid="message-info">
      <div className="action-info-message" aria-hidden="true" inert>
        {renderMessage({ ...row, message, cluster: { startsCluster: true, endsCluster: true } })}
      </div>
      <SectionHeading>{t("messageActions.delivery")}</SectionHeading>
      <dl className="action-facts">
        {delivery.map((fact) => (
          <Fact key={fact.id} {...fact} />
        ))}
        {expiry && <Fact icon="timer" label={t("messageActions.disappears")} value={expiry} id="info-disappears" />}
      </dl>
      {route.length > 0 && (
        <>
          <SectionHeading>{t("messageActions.route")}</SectionHeading>
          <dl className="action-facts" data-testid="info-route">
            {route.map((fact) => (
              <Fact key={fact.id} {...fact} />
            ))}
          </dl>
        </>
      )}
      <ListRow
        icon="lock"
        label={t("messageActions.encrypted")}
        subtitle={t("messageActions.encrypted-who")}
        data-testid="info-encrypted"
      />
    </Sheet>
  );
}

export function PersonName({ name, isOwn }: { name: string; isOwn: boolean }) {
  const t = useT();
  return (
    <span className="action-person">
      <span>{name}</span>
      {isOwn && <span className="action-tag">{t("messageActions.you")}</span>}
    </span>
  );
}

function Fact({ icon, label, value, id }: DetailFact) {
  return (
    <div className="action-fact" data-testid={id}>
      <Icon name={icon} size={22} />
      <dt>{label}</dt>
      {value && <dd>{value}</dd>}
    </div>
  );
}
