// SPDX-License-Identifier: AGPL-3.0-only
// What core/crates/domain/src/conversation/read_marker.rs (`OrderKey::text`) says of a row's place in MDK's order: text that
// sorts as the rows do. The page compares it and never reads it.
import type { ConversationMessage, TimelineMessageRecord } from "../backend";

const wide = (value: string | number) => String(value).padStart(20, "0");

export function orderKeyOf(
  row: Pick<TimelineMessageRecord, "sourceMessageIdHex" | "sourceEpoch" | "content" | "timelineAt" | "messageIdHex">,
): string {
  const { sourceMessageIdHex, sourceEpoch, content, timelineAt, messageIdHex } = row;
  const rank = sourceEpoch !== null ? 1 : sourceMessageIdHex === null ? 2 : 0;
  const recorded = content.type === "system" && sourceMessageIdHex === null && sourceEpoch !== null;
  return `${rank}${wide(sourceEpoch ?? timelineAt)}${recorded ? 0 : 1}${wide(recorded ? 0 : timelineAt)}${messageIdHex}`;
}

/** The row with the key of its timeline as it is now. */
export function placed(message: ConversationMessage): ConversationMessage {
  const orderKey = orderKeyOf(message.timeline);
  return orderKey === message.orderKey ? message : { ...message, orderKey };
}
