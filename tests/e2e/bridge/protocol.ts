// SPDX-License-Identifier: AGPL-3.0-only
// What the front end in Chromium, the hub and the host page in the app's web view say to each other: see docs/e2e.md.

/** From the front end: a page started, or a call of `__TAURI_INTERNALS__.invoke`. */
export type FromClient = { t: "hello"; session: string } | Invocation;

export interface Invocation {
  t: "invoke";
  /** The page that asked: each load of the front end is a new session, and answers to an old one are dropped. */
  session: string;
  id: number;
  cmd: string;
  args: unknown;
  options?: unknown;
}

/** To the host page: a call, or "start again", as a reloaded front end does to the app's own page. */
export type ToHost = Invocation | { t: "reload" };

/** From the host page to the front end: an answer, or a callback (an event, a channel message). */
export type ToClient =
  | { t: "result"; session: string; id: number; ok: true; value: unknown }
  | { t: "result"; session: string; id: number; ok: false; error: unknown }
  | { t: "callback"; session: string; id: number; payload: unknown };

/** A rejection that was an `Error` in the host page, which JSON cannot carry. */
export interface CarriedError {
  bridgeError: string;
}

const CHANNEL = /^__CHANNEL__:(\d+)$/;

/** Replaces the callback of every channel in a call's arguments (`__CHANNEL__:<id>`, as `Channel` serialises). */
export function mapChannels(value: unknown, replace: (id: number) => number): unknown {
  if (typeof value === "string") {
    const match = CHANNEL.exec(value);
    return match ? `__CHANNEL__:${replace(Number(match[1]))}` : value;
  }
  if (Array.isArray(value)) return value.map((item) => mapChannels(item, replace));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapChannels(item, replace)]));
  }
  return value;
}

/** The arguments with the callbacks of the host page instead of the front end's: channels, and an event's handler. */
export function hostArguments(cmd: string, args: unknown, replace: (id: number) => number): unknown {
  const mapped = mapChannels(args, replace);
  if (cmd === "plugin:event|listen" && mapped !== null && typeof mapped === "object" && "handler" in mapped) {
    return { ...mapped, handler: replace(Number(mapped.handler)) };
  }
  return mapped;
}

/** Bytes as arguments (a raw request body) cannot cross as JSON: such a call fails loudly instead of losing them. */
export function carriesBytes(args: unknown): boolean {
  return args instanceof ArrayBuffer || ArrayBuffer.isView(args);
}
