// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDetailsSheets.swift (MessageInfoSheet). Drawn as
// m-message-details.
// Who sent a message, when, and how far it got.
import { type ReactNode, useEffect, useState } from "react";
import { useT } from "../../../i18n";
import { Icon, type IconName, ListRow, SectionHeading, Sheet } from "../../../ui";
import { PersonAvatar } from "../../people/PersonAvatar";
import { npubOf } from "../messages/bech32";
import { deliveryState, isMine, nameOf } from "../messages/rules";
import { useDisplayLocale } from "../messages/useMarkdown";
import type { TimelineRow } from "../timeline/Timeline";
import { exactTime, expiryText, shortKey } from "./rules";
import type { Acting } from "./useActing";

const icons = { received: "download", sending: "clock", sent: "tick", failed: "info" } as const satisfies Record<string, IconName>;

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
  const own = acting.viewer.ownAccountIdHex;
  // As it is now, or, when it left the window, as it was.
  const id = row.message.timeline.messageIdHex;
  const message = acting.open.state.window?.messages.find(({ timeline }) => timeline.messageIdHex === id) ?? row.message;
  const { timeline } = message;
  const state = deliveryState(timeline, own);
  const name = nameOf(timeline.sender, row.identities, t);

  const disappears = expiryText(timeline, Date.now(), locale, t) !== null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!disappears) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [disappears]);

  const time = (seconds: number) => exactTime(seconds, locale) ?? t("messageActions.unknown");
  return (
    <Sheet title={t("messageActions.info-title")} onClose={onClose} data-testid="message-info">
      <div className="action-info-message" aria-hidden="true" inert>
        {renderMessage({ ...row, message, cluster: { startsCluster: true, endsCluster: true } })}
      </div>
      <SectionHeading>{t("messageActions.sender")}</SectionHeading>
      <ListRow
        avatar={<PersonAvatar accountIdHex={timeline.sender} name={name} size={44} />}
        label={<PersonName name={name} isOwn={isMine(timeline, own)} />}
        subtitle={<span className="ui-mono">{shortKey(npubOf(timeline.sender.toLowerCase()))}</span>}
        data-testid="info-sender"
      />
      <SectionHeading>{t("messageActions.delivery")}</SectionHeading>
      <dl className="action-facts">
        <Fact icon={icons[state]} label={t("messageActions.status")} value={t(`messageActions.status-${state}`)} danger={state === "failed"} />
        <Fact icon="arrow-up-right" label={t("messageActions.sent")} value={time(timeline.timelineAt)} />
        <Fact icon="download" label={t("messageActions.received")} value={time(timeline.receivedAt)} />
        {disappears && (
          <Fact icon="timer" label={t("messageActions.expires")} value={expiryText(timeline, now, locale, t) ?? t("messageActions.unknown")} />
        )}
      </dl>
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

function Fact({ icon, label, value, danger }: { icon: IconName; label: string; value: string; danger?: boolean }) {
  return (
    <div className="action-fact" data-testid="info-fact">
      <Icon name={icon} size={22} />
      <dt>{label}</dt>
      <dd className={danger ? "action-fact-danger" : undefined}>{value}</dd>
    </div>
  );
}
