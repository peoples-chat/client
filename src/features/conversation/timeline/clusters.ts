// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Core/MessageClusterProjection.swift and
// whitenoise-ios/whitenoise-ios/Conversation/TimelineItem.swift (MessageClusterProjection)
// Where a message is in a run of messages from one person.
import type { ConversationMessage } from "../../../backend/backend";
import { groupSystemKind } from "./downArrow";
import { startOfDay, timestampOf } from "./days";

export interface ClusterPosition {
  startsCluster: boolean;
  endsCluster: boolean;
}

/** Seconds. A longer pause starts a new run. */
const longestGap = 5 * 60;
const agentOperationKind = 1202;

/** The line of a call that is over (#997). */
const callKind = 10;

const isGroupable = ({ timeline }: ConversationMessage) =>
  timeline.groupSystem === null &&
  timeline.kind !== groupSystemKind &&
  timeline.kind !== agentOperationKind &&
  timeline.kind !== callKind;

/** All own messages are from one author, also those of a linked device. */
const authorOf = ({ timeline }: ConversationMessage) =>
  timeline.direction === "sent" ? "" : timeline.sender.toLowerCase();

function continues(previous: ConversationMessage, next: ConversationMessage): boolean {
  if (authorOf(previous) !== authorOf(next)) return false;
  const [before, after] = [timestampOf(previous.timeline), timestampOf(next.timeline)];
  const gap = after - before;
  return gap >= 0 && gap <= longestGap && startOfDay(before * 1000) === startOfDay(after * 1000);
}

/** By message. `boundary` is the message with the unread divider above it, which separates it from the one before. */
export function clusterPositions(
  messages: readonly ConversationMessage[],
  boundary: string | null,
): ReadonlyMap<string, ClusterPosition> {
  const positions = new Map<string, ClusterPosition>();
  let previous: { message: ConversationMessage; position: ClusterPosition } | null = null;
  for (const message of messages) {
    const position: ClusterPosition = { startsCluster: true, endsCluster: true };
    const id = message.timeline.messageIdHex;
    positions.set(id, position);
    if (!isGroupable(message)) {
      previous = null;
      continue;
    }
    if (previous && id !== boundary && continues(previous.message, message)) {
      previous.position.endsCluster = false;
      position.startsCluster = false;
    }
    previous = { message, position };
  }
  return positions;
}
