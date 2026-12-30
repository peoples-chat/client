// SPDX-License-Identifier: AGPL-3.0-only
// The dev host as the back end: the real core in a program on this machine (core/crates/devhost), for a front end in a
// plain browser. As thin as tauri.ts: every command, event and subscription message is the core's own, carried over a
// WebSocket. It has no rule about any area. See docs/core-split/dev-host.md.
import type { Backend, EventName, EventPayload, SubscriptionMessage } from "./backend";
import { commands } from "./bindings";
import { remoteGif } from "./tauri";
import { interceptParameters } from "./testing/intercept";

/** Where the dev host listens, the page's world, and what to make the world of when there is none yet. */
export interface HostAddress {
  /** `http://127.0.0.1:<port>`. */
  origin: string;
  world: string;
  scenario: string;
  /**
   * The other parameters of the page's address, as they are: `/?phone=android` is `{ phone: "android" }`. The dev host
   * reads them (core/crates/devhost/src/host/platform), not the page: which device a world is, is the back end's.
   */
  options: Record<string, string>;
}

/** What the dev host sends: an answer to a call, an event, or a message of a subscription. */
type Frame =
  | { id: number; ok: unknown }
  | { id: number; error: unknown }
  | { event: string; payload: unknown }
  | { channel: string; message: unknown };

interface Call {
  resolve(value: unknown): void;
  reject(reason: unknown): void;
}

const hostParameter = "host";
const worldParameter = "world";
const scenarioParameter = "scenario";

/** The dev host a page is to use, and what its address needs so that loading it again finds the same world. */
export interface FoundHost {
  host: HostAddress;
  /** The address's query with the world in it, when the page chose the world itself; null when the address named it. */
  search: string | null;
}

/**
 * The dev host this page is to use, if any: `?host=<port>` in its address, or the port `npm run dev:host` built in. The
 * world is the address's `?world=`, which a test's fixture made or the page put there the first time. The page chooses
 * a new world's id itself: so it knows where its pictures are before the world is. The id is kept in the address and
 * not in the web view's storage, which is for looks only (guard G6 of docs/core-split/README.md).
 */
export function hostAddress(search: string, builtIn: string | undefined, newWorld: () => string = () => crypto.randomUUID()): FoundHost | null {
  const asked = new URLSearchParams(search);
  const port = asked.get(hostParameter) ?? builtIn ?? "";
  if (!/^\d{2,5}$/.test(port)) return null;
  const scenario = asked.get(scenarioParameter) ?? "new";
  const named = asked.get(worldParameter);
  const world = named || newWorld();
  // Not the world's either: what a test holds, refuses and fails in the page (testing/intercept.ts).
  const own = [hostParameter, worldParameter, scenarioParameter, ...interceptParameters];
  const options = Object.fromEntries([...asked].filter(([name]) => !own.includes(name)));
  if (!named) asked.set(worldParameter, world);
  return { host: { origin: `http://127.0.0.1:${port}`, world, scenario, options }, search: named ? null : `?${asked}` };
}

export function createHostBackend({ origin, world, scenario, options }: HostAddress): Backend {
  const calls = new Map<number, Call>();
  const listeners = new Map<string, Set<(payload: never) => void>>();
  const channels = new Map<string, (message: never) => void>();
  let next = 1;

  const base = `${origin}/worlds/${world}`;
  // The world first, which is made once however often the page loads; then the page's socket.
  const socket: Promise<WebSocket> = fetch(base, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ scenario, options }),
  }).then(async (made) => {
    if (!made.ok) throw new Error(`The dev host made no world: ${await made.text()}`);
    // For whoever tries the app by hand: the others in this world, whose profile IDs New chat finds on its relay.
    const { people = [] } = (await made.json()) as { people?: { name: string; npub: string | null }[] };
    for (const { name, npub } of people) if (npub) console.info(`In this world: ${name}, ${npub}`);
    return new Promise<WebSocket>((opened, failed) => {
      const socket = new WebSocket(base.replace(/^http/, "ws"));
      socket.addEventListener("open", () => opened(socket), { once: true });
      socket.addEventListener("error", () => failed(new Error("The dev host's socket did not open")), { once: true });
      socket.addEventListener("message", (event) => received(JSON.parse(String(event.data)) as Frame));
      socket.addEventListener("close", closed);
    });
  });
  // A call that finds no dev host is told so itself; nothing else is left to report it to.
  socket.catch(() => {});

  function received(frame: Frame) {
    if ("id" in frame) {
      const call = calls.get(frame.id);
      calls.delete(frame.id);
      if ("error" in frame) call?.reject(frame.error);
      else call?.resolve(frame.ok);
    } else if ("event" in frame) {
      for (const handler of listeners.get(frame.event) ?? []) handler(frame.payload as never);
    } else {
      channels.get(frame.channel)?.(frame.message as never);
    }
  }

  /** The dev host is gone: no answer will come. */
  function closed() {
    for (const call of calls.values()) call.reject(new Error("The dev host closed the connection"));
    calls.clear();
  }

  /** What Tauri's `invoke` is in the app: resolves with the command's answer, rejects with what it refused with. */
  async function invoke(command: string, args: unknown = {}): Promise<unknown> {
    const open = await socket;
    const id = next++;
    return new Promise((resolve, reject) => {
      calls.set(id, { resolve, reject });
      open.send(JSON.stringify({ id, command, args }));
    });
  }
  /** Where the world serves what a scheme of the app serves: the same path, written as Tauri's `convertFileSrc` writes it. */
  const served = (scheme: string, path: string) => `${base}/${scheme}/${encodeURIComponent(path)}`;

  // The generated functions of bindings.ts call Tauri's `invoke`, which calls this: so the names of the commands and of
  // their arguments, and how a refusal becomes an error, are the app's own and not written a second time.
  Object.assign(window, { __TAURI_INTERNALS__: { invoke } });

  return {
    commands,
    listen<Name extends EventName>(name: Name, handler: (payload: EventPayload<Name>) => void) {
      const handlers = listeners.get(name) ?? new Set();
      listeners.set(name, handlers);
      handlers.add(handler);
      return Promise.resolve(() => {
        handlers.delete(handler);
      });
    },
    channel<T>(handler: (message: SubscriptionMessage<T>) => void) {
      const id = `c${next++}`;
      channels.set(id, handler);
      return id;
    },
    avatarUrl: (path) => served("avatar", path),
    stickerUrl: (scopeId, pictureId) => served("sticker", `${scopeId}/${pictureId}`),
    attachmentUrl: (scopeId, groupIdHex, { messageIdHex, sourceMessageIdHex, attachmentIndex }, reference, mediaType) =>
      served("attachment", [scopeId, groupIdHex, messageIdHex, sourceMessageIdHex, attachmentIndex, reference, mediaType].join("/")),
    remoteGif,
  };
}
