// SPDX-License-Identifier: AGPL-3.0-only
// White Noise has no calls. Design audit P3 (boards 1.7.2 and 1.8.8): the account's "Notify me about calls". The core
// keeps it and decides with it (core/crates/domain/src/notify/calls.rs): what the system tells of a call that rings
// while a computer's window is not in front, and of a missed call. The page reads it for the switch, and to ring in the
// app when a phone's system does not.
import type { Backend } from "../../backend/backend";

/** Whether the account lets the system tell of its calls. A choice that can't be read is on, as the back end reads it. */
export async function callNotificationsOn(backend: Backend, scopeId: string): Promise<boolean> {
  try {
    const answer = await backend.commands.callNotifications(scopeId);
    return answer.status === "error" || answer.data;
  } catch {
    return true;
  }
}
