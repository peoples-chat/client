// SPDX-License-Identifier: AGPL-3.0-only
// For code that wants a command's data or an exception, such as a chain of calls.
import { commandErrorOf, type ErrorCode, type InviteError, type OpenError } from "./backend";

/** The widest: it is a command's error, a runtime's or a scope's, or an invite command's refusal. */
type AnyError = OpenError | InviteError;

/** A command's error, thrown. Its text is the code: the error's data can be private, and exceptions end up in logs. */
export class BackendError extends Error {
  readonly #answered: AnyError;

  constructor(error: AnyError) {
    super(error.code);
    this.name = "BackendError";
    this.#answered = error;
  }

  /** What the command answered. */
  get answered(): AnyError {
    return this.#answered;
  }
}

type Result<Data> = { status: "ok"; data: Data } | { status: "error"; error: AnyError };

/** The data a command answers with; throws a `BackendError` when it failed. */
export async function unwrap<Data>(result: Promise<Result<Data>>): Promise<Data> {
  const answer = await result;
  if (answer.status === "error") throw new BackendError(answer.error);
  return answer.data;
}

/** Whether `error`, thrown or answered, has one of these codes: `hasCode(error, "ConversationWindowStale")`. */
export function hasCode(error: unknown, ...codes: ErrorCode[]): boolean {
  const code = commandErrorOf(error)?.code;
  return code !== undefined && codes.includes(code);
}
