// SPDX-License-Identifier: AGPL-3.0-only
// A back end in memory with the same interface, so every screen runs in a plain browser and in tests.
import type {
  Backend,
  CommandError,
  CommandResult,
  Commands,
  EventName,
  EventPayload,
  MemberRef,
  RuntimeError,
  RuntimePhase,
  RuntimeState,
} from "./backend";

export interface FakeBackend extends Backend {
  /** Sends an event to the listeners, as the Rust side would. */
  emit<Name extends EventName>(name: Name, payload: EventPayload<Name>): void;
  /** Moves the runtime to `phase` and tells the listeners. `error` is why it is `failed`. */
  setRuntimePhase(phase: RuntimePhase, error?: RuntimeError): void;
  /** Makes the next `startRuntime` fail with `error`. */
  failNextStart(error: RuntimeError): void;
}

/** A command's success. */
export const ok = <Data>(data: Data): CommandResult<Data> => ({ status: "ok", data });

/** A command's failure: `fail({ code: "RuntimeBusy" })`. */
export const fail = (error: CommandError): { status: "error"; error: CommandError } => ({ status: "error", error });

/** The people the fake knows. */
export const fakePeople: MemberRef[] = [
  person(
    "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
    "npub10xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqpkge6d",
  ),
];

function person(accountIdHex: string, npub: string): MemberRef {
  return { memberRef: accountIdHex, accountIdHex, npub };
}

/** As `canonical_member_ref` in src-tauri/src/ids.rs. */
function canonicalMemberRef(memberRef: string): string {
  const [bare = ""] = memberRef
    .trim()
    .replace(/^nostr:/, "")
    .replace(/^marmot:\/\/profile\//, "")
    .split(/[?#]/);
  return bare.replace(/^\/+|\/+$/g, "").trim();
}

/** Its runtime runs from the start. */
export function createFakeBackend(overrides: Partial<Commands> = {}): FakeBackend {
  const listeners = new Map<EventName, Set<(payload: never) => void>>();
  let runtime: RuntimeState = { phase: "running", generation: 1, error: null };
  let startFailure: RuntimeError | null = null;

  const backend: FakeBackend = {
    commands: {
      appInfo: async () => ({ version: "0.1.0", mdkVersion: "0.19.0", mdkCommit: "0".repeat(40) }),
      runtimeState: async () => runtime,
      startRuntime: async () => {
        if (runtime.phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
        if (runtime.phase === "running") return { status: "ok", data: runtime };
        backend.setRuntimePhase("starting");
        const failure = startFailure;
        startFailure = null;
        if (failure) {
          backend.setRuntimePhase("failed", failure);
          return { status: "error", error: failure };
        }
        backend.setRuntimePhase("running");
        return { status: "ok", data: runtime };
      },
      normalizeMemberRef: async (memberRef) => {
        const canonical = canonicalMemberRef(memberRef);
        const known = fakePeople.find((p) => p.npub === canonical || p.accountIdHex === canonical.toLowerCase());
        return known ? ok(known) : fail({ code: "InvalidIdentity", details: "invalid Nostr public key" });
      },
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
    setRuntimePhase(phase, error) {
      const started = runtime.phase === "starting" && phase === "running";
      runtime = { phase, generation: runtime.generation + (started ? 1 : 0), error: error ?? null };
      backend.emit("runtimeStateChanged", { state: runtime });
    },
    failNextStart(error) {
      startFailure = error;
    },
  };
  return backend;
}
