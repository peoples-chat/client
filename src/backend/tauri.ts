// SPDX-License-Identifier: AGPL-3.0-only
// The real back end: the Rust side, through Tauri.
import type { Backend, EventName, EventPayload } from "./backend";
import { commands, events } from "./bindings";

export function createTauriBackend(): Backend {
  return {
    commands,
    listen<Name extends EventName>(name: Name, handler: (payload: EventPayload<Name>) => void) {
      return events[name].listen((event) => handler(event.payload as EventPayload<Name>));
    },
  };
}
