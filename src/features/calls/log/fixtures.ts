// SPDX-License-Identifier: AGPL-3.0-only
// The calls of boards 1.7.1 and 2.1.6 over the design's chats (chats/fixtures.ts: designChats), for tests and the browser
// build. Mor of the board is not one of those chats; Lars Bak takes her row.
import type { CallLogEntry } from "../../../backend/backend";
import { chatId } from "../../chats/fixtures";

const MINUTE = 60;

/** The other person of the design's chat number `number`, as `fakeChat` makes them. */
export const designPeer = (number: number) => number.toString(16).padStart(64, "0");

/** `days` before `now`, at the hour and minute. */
function at(now: Date, days: number, hours: number, minutes: number): number {
  const day = new Date(now);
  day.setDate(now.getDate() - days);
  day.setHours(hours, minutes, 0, 0);
  return day.getTime();
}

function call(
  number: number,
  id: string,
  startedAtMs: number,
  change: Partial<CallLogEntry>,
): CallLogEntry {
  return {
    callId: id,
    groupIdHex: chatId(number),
    direction: "outgoing",
    video: false,
    outcome: "answered",
    startedAtMs,
    durationSecs: null,
    peerAccountIdHex: designPeer(number),
    ...change,
  };
}

/** m-calls' rows, newest first, and the Recent calls of d-calls for Astrid Holm. `now` is a Saturday in the tests. */
export function designCallLog(now = new Date()): CallLogEntry[] {
  return [
    call(1, "astrid-today", at(now, 0, 13, 10), { durationSecs: 12 * MINUTE }),
    call(2, "familien-yesterday", at(now, 1, 18, 30), {
      direction: "incoming",
      video: true,
      durationSecs: 25 * MINUTE,
      peerAccountIdHex: null,
    }),
    call(4, "jonas-monday", at(now, 5, 17, 45), { direction: "incoming", outcome: "missed" }),
    call(6, "sofie-monday", at(now, 5, 9, 20), { direction: "incoming", durationSecs: 4 * MINUTE + 10 }),
    call(1, "astrid-18-nov", at(now, 17, 19, 2), { direction: "incoming", video: true, durationSecs: 41 * MINUTE }),
    call(1, "astrid-15-nov", at(now, 20, 8, 15), { direction: "incoming", outcome: "missed" }),
    call(5, "lars-14-nov", at(now, 21, 11, 0), { video: true, durationSecs: 7 * MINUTE }),
  ];
}
