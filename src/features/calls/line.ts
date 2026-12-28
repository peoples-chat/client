// SPDX-License-Identifier: AGPL-3.0-only
// The line a call that is over leaves in its chat (#997, design audit P6), from what the back end's window says of it
// (core/crates/calls/src/line.rs). White Noise has no calls and the design draws no such line: the words follow the call
// log of m-calls (1.7.1), where a missed call is red.
import type { CallLine } from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";
import { formatDuration } from "./machine";

export interface CallLineView {
  text: string;
  /** A call the user missed is marked, as in the call log. */
  missed: boolean;
}

/** As the user sees it: the caller sees "not answered" and "declined" where the other person sees "Missed" and "Declined". */
export function callLineView(line: CallLine, ownAccountIdHex: string | null, t: Translate): CallLineView {
  const outgoing = ownAccountIdHex !== null && line.caller.toLowerCase() === ownAccountIdHex.toLowerCase();
  const media = line.video ? "video" : "voice";
  if (line.outcome === "answered") {
    return {
      text: t(`calls.line-answered-${media}`, { duration: formatDuration((line.durationSecs ?? 0) * 1000) }),
      missed: false,
    };
  }
  const word = {
    missed: outgoing ? "unanswered" : "missed",
    declined: outgoing ? "refused" : "declined",
  }[line.outcome];
  return { text: t(`calls.line-${word}-${media}` as MessageKey), missed: line.outcome === "missed" && !outgoing };
}
