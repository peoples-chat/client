// SPDX-License-Identifier: AGPL-3.0-only
// What the fake's commands that name a scope have in common, as core/crates/domain/src/api/messages.rs has for Rust's.
import type { CommandError, OpenCommandResult, OpenError, SendSummary } from "../backend";
import { type FakeContext, fail } from "./context";
import type { FakeConversation } from "./conversations";

export const refused = (error: OpenError): { status: "error"; error: OpenError } => ({ status: "error", error });
export const runtimeError = (details: string) => fail({ code: "Runtime", details });
export const bytes = (text: string) => new TextEncoder().encode(text).length;

export const summaryOf = (messageIdHex: string): SendSummary => ({
  published: 1,
  messageIds: [messageIdHex],
  acceptDisposition: "published",
  maintenanceDisposition: "ready",
});

export function scopedCommands({ subscriptions, runtime, conversations }: FakeContext) {
  /** Runs `work` for the scope's account. `userAction`: it brings a suspended runtime back in Rust, so it works then. */
  function inScope<Data>(
    scopeId: string,
    userAction: boolean,
    work: (accountIdHex: string) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const { phase } = runtime.state();
    const available = phase === "running" || (userAction && phase === "suspended");
    if (userAction && !available) return refused({ code: "runtimeUnavailable" });
    const accountIdHex = subscriptions.accountOf(scopeId);
    if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
    return available ? work(accountIdHex) : refused({ code: "runtimeUnavailable" });
  }

  /** The same for one of the account's conversations. */
  function inChat<Data>(
    scopeId: string,
    groupIdHex: string,
    userAction: boolean,
    work: (accountIdHex: string, groupIdHex: string, known: FakeConversation | undefined) => OpenCommandResult<Data>,
  ): OpenCommandResult<Data> {
    const group = groupIdHex.trim().toLowerCase();
    if (!/^([0-9a-f]{2}){1,1024}$/.test(group)) return refused({ code: "InvalidHex", details: "invalid hex" });
    return inScope(scopeId, userAction, (accountIdHex) => work(accountIdHex, group, conversations.of(accountIdHex, group)));
  }

  return { inScope, inChat };
}

/** As `validate_message_tags`; `owned` are the tags MDK makes itself. */
export function badTags(tags: string[][], owned: string[] = []): { error: OpenError } | undefined {
  const bad = (details: string): { error: OpenError } => ({ error: { code: "Runtime", details } });
  if (tags.length > 64 || bytes(tags.flat().join("")) > 16 * 1024) return bad("message tags exceed limits");
  for (const [name, target] of tags) {
    if (!name || name === "imeta") return bad("invalid additional message tag");
    if (name === "e" || name === "q") {
      if (target === undefined) return bad("missing message reference");
      if (target.trim() === "") return bad("target message id cannot be empty");
    }
    if (owned.includes(name)) return bad("additional tags cannot replace the event's own reference tags");
  }
  return undefined;
}

/** As `message_id` in core/crates/domain/src/api/messages.rs. */
export function parsedId(messageIdHex: string): string | CommandError {
  const id = messageIdHex.trim().toLowerCase();
  if (id === "") return { code: "InvalidHex", details: "message id is required" };
  if (!/^([0-9a-f]{2})+$/.test(id)) return { code: "InvalidHex", details: "invalid hex" };
  if (id.length !== 64) return { code: "InvalidHex", details: `expected 32-byte message id, got ${id.length / 2} bytes` };
  return id;
}
