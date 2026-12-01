// SPDX-License-Identifier: AGPL-3.0-only
// The interface between the screens and the back end. It is derived from the generated bindings, so a command or event
// added in Rust is a type error in every implementation that lacks it.
import type { CommandError, commands, events } from "./bindings";

export type {
  AppFocusChanged,
  AppInfo,
  CommandError,
  MemberRef,
  MessageTag,
  RuntimeError,
  RuntimeErrorCode,
  RuntimePhase,
  SelfMembership,
  TimelineMessageQuery_Deserialize as TimelineMessageQuery,
} from "./bindings";
export { errorCodes } from "./bindings";

export type Commands = typeof commands;
export type RuntimeState = Awaited<ReturnType<Commands["runtimeState"]>>;

/** What a command that can fail answers: `{ status: "ok", data }` or `{ status: "error", error }`. It does not throw. */
export type CommandResult<Data> = { status: "ok"; data: Data } | { status: "error"; error: CommandError };

/** What the screens branch on. `Record<ErrorCode, …>` is complete or a type error. */
export type ErrorCode = CommandError["code"];

type Payloads = {
  [Name in keyof typeof events]: (typeof events)[Name] extends {
    listen(handler: (event: { payload: infer Payload }) => void): unknown;
  }
    ? Payload
    : never;
};

export type EventName = keyof Payloads;
export type EventPayload<Name extends EventName> = Payloads[Name];
export type Unlisten = () => void;

export interface Backend {
  /** Calls to the back end: `await backend.commands.appInfo()`. */
  commands: Commands;
  /** Runs `handler` for every event of that name until the returned function is called. */
  listen<Name extends EventName>(name: Name, handler: (payload: EventPayload<Name>) => void): Promise<Unlisten>;
}
