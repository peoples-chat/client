// SPDX-License-Identifier: AGPL-3.0-only
// In Chromium, before the front end: `__TAURI_INTERNALS__` as Tauri's web view has it, with every call passed through
// the hub to the host page in the app's own web view, which makes it there. See docs/e2e.md.
import { type CarriedError, type FromClient, type ToClient, carriesBytes } from "./protocol.ts";

type Callback = (payload: unknown) => void;

const session = crypto.randomUUID();
const callbacks = new Map<number, Callback>();
const pending = new Map<number, { cmd: string; resolve: (value: unknown) => void; reject: (error: unknown) => void }>();
let next = 1;
/** What the tests read: the account scope the front end opened last, which its screens use. */
const test: { scopeId: string | null } = { scopeId: null };

const stream = new EventSource("/__e2e/to-client");
// Nothing is sent before the answers can arrive; then in order, as the page made the calls.
let sent: Promise<unknown> = new Promise((opened) => stream.addEventListener("open", opened, { once: true }));

function send(message: FromClient) {
  sent = sent
    .then(() =>
      fetch("/__e2e/from-client", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message, toIpc),
      }),
    )
    // The hub is gone, at the end of a test: the call stays unanswered, and later ones are still tried.
    .catch(() => {});
}

/** What `@tauri-apps/api` sends for an object that says how it crosses (a `Channel`, a `Resource`). */
function toIpc(_key: string, value: unknown) {
  if (value !== null && typeof value === "object" && "__TAURI_TO_IPC_KEY__" in value) {
    const serialize = (value as Record<string, unknown>).__TAURI_TO_IPC_KEY__;
    if (typeof serialize === "function") return serialize.call(value);
  }
  return value;
}

stream.addEventListener("message", (event) => {
  const message = JSON.parse(event.data) as ToClient;
  if (message.session !== session) return;
  if (message.t === "callback") {
    callbacks.get(message.id)?.(message.payload);
    return;
  }
  const call = pending.get(message.id);
  pending.delete(message.id);
  if (!call) return;
  if (message.ok && call.cmd === "activate_account_scope") {
    test.scopeId = (message.value as { scopeId?: string } | null)?.scopeId ?? null;
  }
  if (message.ok) call.resolve(message.value);
  else {
    const error = message.error as Partial<CarriedError> | null;
    call.reject(typeof error?.bridgeError === "string" ? new Error(error.bridgeError) : message.error);
  }
});

function transformCallback(callback?: Callback, once = false): number {
  const id = next++;
  callbacks.set(id, (payload) => {
    if (once) callbacks.delete(id);
    callback?.(payload);
  });
  return id;
}

function invoke(cmd: string, args: unknown = {}, options?: unknown): Promise<unknown> {
  if (carriesBytes(args)) return Promise.reject(new Error(`The e2e bridge cannot send bytes (${cmd})`));
  const id = next++;
  return new Promise((resolve, reject) => {
    pending.set(id, { cmd, resolve, reject });
    send({ t: "invoke", session, id, cmd, args, options });
  });
}

const target = window as unknown as Record<string, unknown>;
target.isTauri = true;
target.__e2e = test;
target.__TAURI_INTERNALS__ = {
  invoke,
  transformCallback,
  unregisterCallback: (id: number) => callbacks.delete(id),
  runCallback: (id: number, payload: unknown) => callbacks.get(id)?.(payload),
  callbacks,
  // Files of the app's own protocols (avatars, stickers, attachments) are not served: see docs/e2e.md.
  convertFileSrc: (path: string, protocol = "asset") => `/__e2e/unserved/${protocol}/${encodeURIComponent(path)}`,
  metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  plugins: {},
};
// The host page drops its own listener when it passes `plugin:event|unlisten` on.
target.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };

send({ t: "hello", session });
