// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/ConversationWindowIntent.swift
// What the reader wants of the window, and running the window's commands.
import type {
  Commands,
  ConversationPageDirection,
  ConversationWindowRevision,
} from "../../../backend/backend";
import { hasCode } from "../../../backend/call";

/** Pixel offsets belong to the screen; these change which messages MDK keeps in the window. */
export type ViewportIntent = { type: "followingLatest" } | { type: "history"; messageIdHex: string | null };

/**
 * Whether following the tail still needs a command. A redundant one competes with the update that carries a message just
 * sent.
 */
export function needsLatestCommand(now: {
  hasWindow: boolean;
  intent: ViewportIntent;
  hasMoreAfter: boolean;
  pendingAnchor: string | null;
  navigationFailed: boolean;
}): boolean {
  if (!now.hasWindow) return true;
  if (now.intent.type !== "followingLatest") return true;
  return now.hasMoreAfter || now.pendingAnchor !== null || now.navigationFailed;
}

export type WindowCommand =
  | { type: "anchor"; messageIdHex: string }
  | { type: "latest" }
  | { type: "jump"; messageIdHex: string }
  | { type: "page"; direction: ConversationPageDirection };

export const pageSize = 50;

export function executeCommand(
  commands: Commands,
  subId: string,
  command: WindowCommand,
  revision: ConversationWindowRevision,
) {
  switch (command.type) {
    case "anchor":
      return commands.setConversationWindowAnchor(subId, revision, command.messageIdHex, 0);
    case "latest":
      return commands.returnConversationWindowToLatest(subId, revision, 0);
    case "jump":
      return commands.jumpConversationWindowToMessage(subId, revision, command.messageIdHex, 0);
    case "page":
      return commands.pageConversationWindow(subId, revision, command.direction, pageSize, 0);
  }
}

/** A command that timed out or was not ready may still happen; only a stale one is certain not to have. */
export type CommandResolution<Value> =
  | { type: "applied"; value: Value }
  | { type: "rejected"; error: unknown }
  | { type: "awaitingProjection"; error: unknown }
  | { type: "superseded" };

const attempts = 3;

export async function runCommand<Value>(steps: {
  isCurrent(): boolean;
  revision(): ConversationWindowRevision | null;
  waitForUpdate(revision: ConversationWindowRevision): Promise<void>;
  execute(revision: ConversationWindowRevision): Promise<Value>;
}): Promise<CommandResolution<Value>> {
  for (let attempt = 1; ; attempt += 1) {
    const current = steps.revision();
    if (!steps.isCurrent() || current === null) return { type: "superseded" };
    try {
      const value = await steps.execute(current);
      return steps.isCurrent() ? { type: "applied", value } : { type: "superseded" };
    } catch (error) {
      if (hasCode(error, "ConversationWindowTimedOut", "ConversationWindowNotReady")) {
        return { type: "awaitingProjection", error };
      }
      if (!hasCode(error, "ConversationWindowStale") || attempt === attempts) return { type: "rejected", error };
      await steps.waitForUpdate(current);
    }
  }
}

/** Whether `revision` is of the same window as `earlier`, and after it (or, with `orSame`, the same). */
export function isAfter(revision: ConversationWindowRevision, earlier: ConversationWindowRevision, orSame = false) {
  if (revision.generation !== earlier.generation) return false;
  const difference = BigInt(revision.sequence) - BigInt(earlier.sequence);
  return difference > 0n || (orSame && difference === 0n);
}

/** A page can finish after its call timed out: no other one until the window has a later revision. */
export function createPageAdmission() {
  let unresolved: ConversationWindowRevision | null = null;
  return {
    isAwaiting: () => unresolved !== null,
    awaitCompletion(attempted: ConversationWindowRevision, installed: ConversationWindowRevision | null) {
      if (installed === null || !isAfter(installed, attempted)) unresolved = attempted;
    },
    observe(revision: ConversationWindowRevision) {
      if (unresolved !== null && isAfter(revision, unresolved)) unresolved = null;
    },
    /** The window was opened again: what its predecessor was asked is void. */
    reset() {
      unresolved = null;
    },
  };
}
