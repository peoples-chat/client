// SPDX-License-Identifier: AGPL-3.0-only
// In the app's own (hidden) web view: makes the front end's calls through Tauri's IPC, as the front end would there, and
// passes the answers and callbacks back. See docs/e2e.md.
import { type CarriedError, type ToClient, type ToHost, hostArguments } from "./protocol.ts";

interface Internals {
  invoke(cmd: string, args: unknown, options?: unknown): Promise<unknown>;
  transformCallback(callback: (payload: unknown) => void, once?: boolean): number;
}

const scope = window as unknown as {
  __TAURI_INTERNALS__: Internals;
  __TAURI_EVENT_PLUGIN_INTERNALS__?: { unregisterListener(event: string, eventId: number): void };
};
const internals = scope.__TAURI_INTERNALS__;
/** The hub itself: on iOS this page comes through Tauri's development proxy, which holds back the event stream. */
const hub = (window as unknown as { __e2eHub?: string }).__e2eHub ?? "";

function post(message: ToClient) {
  // A plain text body: from another origin a JSON one would need a preflight, and the answer is not read.
  void fetch(`${hub}/__e2e/from-host`, { method: "POST", mode: "no-cors", body: JSON.stringify(message) });
}

async function handle(message: ToHost) {
  if (message.t === "reload") {
    location.reload();
    return;
  }
  const { session, id, cmd } = message;
  const args = hostArguments(cmd, message.args, (clientId) =>
    internals.transformCallback((payload) => post({ t: "callback", session, id: clientId, payload })),
  ) as Record<string, unknown>;
  if (cmd === "plugin:event|unlisten") {
    scope.__TAURI_EVENT_PLUGIN_INTERNALS__?.unregisterListener(String(args.event), Number(args.eventId));
  }
  try {
    const value = await internals.invoke(cmd, args, message.options);
    post({ t: "result", session, id, ok: true, value });
  } catch (error) {
    const carried: unknown = error instanceof Error ? ({ bridgeError: error.message } satisfies CarriedError) : error;
    post({ t: "result", session, id, ok: false, error: carried });
  }
}

const stream = new EventSource(`${hub}/__e2e/to-host`);
stream.addEventListener("message", (event) => void handle(JSON.parse(event.data) as ToHost));
// The hub went away or let another page in: start again, as a new page.
stream.addEventListener("error", () => {
  stream.close();
  setTimeout(() => location.reload(), 500);
});
