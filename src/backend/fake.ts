// SPDX-License-Identifier: AGPL-3.0-only
// A back end in memory with the same interface, so every screen runs in a plain browser and in tests.
import type { Backend, Commands, EventName, EventPayload } from "./backend";

export interface FakeBackend extends Backend {
  /** Sends an event to the listeners, as the Rust side would. */
  emit<Name extends EventName>(name: Name, payload: EventPayload<Name>): void;
}

export function createFakeBackend(overrides: Partial<Commands> = {}): FakeBackend {
  const listeners = new Map<EventName, Set<(payload: never) => void>>();
  return {
    commands: {
      appInfo: async () => ({ version: "0.1.0", mdkVersion: "0.19.0", mdkCommit: "0".repeat(40) }),
      ...overrides,
    },
    async listen(name, handler) {
      const handlers = listeners.get(name) ?? new Set();
      listeners.set(name, handlers);
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit(name, payload) {
      for (const handler of listeners.get(name) ?? []) (handler as (value: typeof payload) => void)(payload);
    },
  };
}
