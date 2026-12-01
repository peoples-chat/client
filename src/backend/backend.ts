// SPDX-License-Identifier: AGPL-3.0-only
// The interface between the screens and the back end. It is derived from the generated bindings, so a command or event
// added in Rust is a type error in every implementation that lacks it.
import type { commands, events } from "./bindings";

export type { AppFocusChanged, AppInfo } from "./bindings";

export type Commands = typeof commands;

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
