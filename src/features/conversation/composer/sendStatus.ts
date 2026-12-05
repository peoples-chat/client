// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/TimelineItem.swift (a message's status)
import type { TimelineMessageRecord } from "../../../backend/backend";

export type SendStatus = "received" | "sending" | "sent" | "failed";

/** How far an own message got. `recipientConfirmed` is one that failed and arrived all the same. */
export function sendStatus(
  row: Pick<TimelineMessageRecord, "direction" | "sourceMessageIdHex" | "invalidationStatus" | "recipientConfirmed">,
): SendStatus {
  if (row.direction !== "sent") return "received";
  if (row.recipientConfirmed) return "sent";
  if (row.invalidationStatus != null) return "failed";
  return row.sourceMessageIdHex == null ? "sending" : "sent";
}
