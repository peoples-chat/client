// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageDetailsSheets.swift (MessageInfoSheet's rows,
// MessageInfoPresentation.statusLabel). White Noise has no radio: the radio rows follow #1081 and docs/radio.md.
// What the message info says of how a message travelled (#1081), without a screen. What is not known is left out.
import type { ConversationMessage } from "../../../backend/backend";
import type { Translate } from "../../../i18n";
import type { IconName } from "../../../ui";
import { deliveryState, isMine } from "../messages/rules";
import { exactTime } from "./rules";

export interface DetailFact {
  /** Its `data-testid`. */
  id: string;
  icon: IconName;
  label: string;
  value: string | null;
}

export interface MessageDetails {
  /** When it was sent and received, and what came of the user's own. */
  delivery: DetailFact[];
  /** How a received radio message came: its hops and the last hop's signal. Empty when the radio told neither. */
  route: DetailFact[];
}

const seconds = (ms: number | null | undefined) => (ms ? ms / 1000 : 0);

export function messageDetails(
  { timeline, radio }: Pick<ConversationMessage, "timeline" | "radio">,
  own: string | null,
  locale: string,
  t: Translate,
): MessageDetails {
  const delivery: DetailFact[] = [];
  const add = (id: string, icon: IconName, label: string, value: string | null) => delivery.push({ id, icon, label, value });
  const at = (ms: number | null | undefined) => exactTime(seconds(ms), locale);

  // The sender's time: for a radio message the packet's, by the sender's clock.
  const sent = exactTime(timeline.timelineAt, locale);
  if (sent) add("info-sent", "tick", t("messageActions.sent"), sent);

  if (isMine(timeline, own)) {
    // What the bubble's mark says, as White Noise's status. The app keeps no time for it.
    const state = deliveryState(timeline, own);
    add("info-relays", "globe", t("messageActions.relays"), t(`messages.${state === "received" ? "sent" : state}`));
  }

  if (radio?.outgoing) {
    const confirmation = radio.confirmation ?? "awaiting";
    if (confirmation === "confirmed") add("info-radio", "radio", t("messageActions.radio-confirmed"), at(radio.confirmedAtMs));
    else
      add(
        "info-radio",
        "radio",
        t("messageActions.by-radio"),
        t(confirmation === "timedOut" ? "messageActions.radio-not-confirmed" : "radio.awaiting"),
      );
  }

  const byRadio = radio && !radio.outgoing ? radio : null;
  const relayed = exactTime(timeline.receivedAt, locale);
  if (byRadio) {
    // A received message MDK has came by relay too: MDK's rows always name the event that carried them.
    if (timeline.sourceMessageIdHex !== null && relayed) add("info-received", "download", t("messageActions.received-relay"), relayed);
    const radioAt = at(byRadio.receivedAtMs);
    if (radioAt) add("info-received-radio", "radio", t("messageActions.received-radio"), radioAt);
  } else if (relayed) {
    add("info-received", "download", t("messageActions.received"), relayed);
  }

  const route: DetailFact[] = [];
  const hops = byRadio?.hops ?? null;
  if (hops !== null)
    route.push({
      id: "info-hops",
      icon: "radio",
      label: t("messageActions.hops"),
      value: hops === 0 ? t("messageActions.hops-direct") : t("messageActions.hops-count", { count: hops }),
    });
  const snr = byRadio?.snrQuarterDb ?? null;
  if (snr !== null) {
    const db = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(snr / 4);
    route.push({ id: "info-snr", icon: "activity", label: t("messageActions.signal"), value: t("messageActions.snr", { snr: db }) });
  }
  return { delivery, route };
}
