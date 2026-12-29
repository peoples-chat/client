// SPDX-License-Identifier: AGPL-3.0-only
// A back end that answers what a test gives it and nothing else, for a component that only shows what it is given
// (docs/core-split/dev-host.md, "Component tests"). It knows no area and has no rule: a command the test did not give
// rejects, and a subscription shows the snapshot the test gave until the test sends another. What it does itself is
// only what carries any subscription: a channel, an id, and which updates were answered.
import type { Backend, CommandError, CommandName, Commands, EventName, EventPayload, OpenedSubscription, SubscriptionMessage } from "../backend";
import { commands as generated } from "../bindings";
import type { WallBackend } from "../wall";

type Arguments<Name extends CommandName> = Parameters<Commands[Name]>;
type Answered<Name extends CommandName> = Awaited<ReturnType<Commands[Name]>>;

/** What a command answers, or what to make of a call's arguments. */
export type Stubbed<Name extends CommandName> = Answered<Name> | ((...args: Arguments<Name>) => Answered<Name> | Promise<Answered<Name>>);

/** What the subscription shows that a command opens; never, for a command that opens none. */
export type Shown<Name extends CommandName> =
  Answered<Name> extends infer Answer ? (Answer extends { status: "ok"; data: OpenedSubscription<infer Data> } ? Data : never) : never;

/** The commands that open a subscription. */
export type OpenName = { [Name in CommandName]: [Shown<Name>] extends [never] ? never : Name }[CommandName];

export interface StubOptions {
  /** The commands that answer. Every other rejects with "not stubbed: <name>". */
  commands?: { [Name in CommandName]?: Stubbed<Name> };
  /**
   * What the subscriptions show at first, by the command that opens each: the snapshot, or what to make of the call's
   * arguments. A command in `commands` is answered from there, so that is where an open that fails is given.
   */
  snapshots?: { [Name in OpenName]?: Shown<Name> | ((...args: Arguments<Name>) => Shown<Name>) };
  /** Where pictures are. Without it an address is `stub:<kind>/<path>`, which nothing answers. */
  addresses?: Partial<Pick<Backend, "avatarUrl" | "stickerUrl" | "attachmentUrl" | "remoteGif">>;
  wall?: WallBackend;
}

/** A subscription that is open. */
export interface StubSubscription<Data = unknown> {
  subId: string;
  /** The command that opened it, and the arguments of that call. */
  command: OpenName;
  args: unknown[];
  /** The updates that `ackSubscription` has not answered yet. */
  unanswered: number;
  update(data: Data): void;
  /** A read failed; the subscription goes on. */
  fail(error: CommandError): void;
  /** Nothing more comes, and it is open no longer. */
  end(): void;
}

export interface Stub extends Backend {
  /** The open subscriptions, in the order they were opened: all, or those one command opened. */
  subscriptions<Name extends OpenName>(command?: Name): StubSubscription<Shown<Name>>[];
  /** Sends an update to every open subscription that the command opened. */
  push<Name extends OpenName>(command: Name, data: Shown<Name>): void;
  /** Sends an event to whoever listens for it. */
  emit<Name extends EventName>(name: Name, payload: EventPayload<Name>): void;
}

export function stubBackend({ commands: given = {}, snapshots = {}, addresses = {}, wall }: StubOptions = {}): Stub {
  const channels = new Map<string, (message: SubscriptionMessage<never>) => void>();
  const listeners = new Map<string, Set<(payload: never) => void>>();
  let open: StubSubscription[] = [];
  let next = 1;

  /** What the test gave: itself, or what it makes of the call. */
  const made = (answer: unknown, args: unknown[]) => (typeof answer === "function" ? answer(...args) : answer);
  const closed = (subId: unknown) => {
    open = open.filter((subscription) => subscription.subId !== subId);
  };

  function opened(command: OpenName, args: unknown[], snapshot: unknown) {
    // The channel is the argument that is one: the stub does not know the arguments of any command.
    const channel = args.find((arg) => typeof arg === "string" && channels.has(arg));
    if (typeof channel !== "string") throw new Error(`${command} was called without a channel of this back end`);
    const subId = String(next++);
    const send = (message: unknown) => {
      if (open.includes(subscription)) channels.get(channel)?.(message as never);
    };
    const subscription: StubSubscription = {
      subId,
      command,
      args,
      unanswered: 0,
      update(data) {
        if (open.includes(subscription)) subscription.unanswered += 1;
        send({ type: "update", subId, data });
      },
      fail: (error) => send({ type: "failed", subId, error }),
      end() {
        const handler = open.includes(subscription) ? channels.get(channel) : undefined;
        closed(subId);
        handler?.({ type: "ended", subId } as never);
      },
    };
    open.push(subscription);
    return { status: "ok", data: { subId, snapshot: made(snapshot, args) } };
  }

  /** What carries any subscription, unless the test gave these commands itself. */
  const own: Record<string, (...args: unknown[]) => unknown> = {
    ackSubscription(subId) {
      const subscription = open.find((candidate) => candidate.subId === subId);
      if (subscription && subscription.unanswered > 0) subscription.unanswered -= 1;
    },
    closeSubscription(subId) {
      closed(subId);
      return { status: "ok", data: null };
    },
  };

  const answers = given as Record<string, unknown>;
  const shown = snapshots as Record<string, unknown>;
  const commands = Object.fromEntries(
    Object.keys(generated).map((name) => [
      name,
      async (...args: unknown[]) => {
        if (Object.hasOwn(answers, name)) return made(answers[name], args);
        if (Object.hasOwn(shown, name)) return opened(name as OpenName, args, shown[name]);
        const carried = own[name];
        if (carried) return carried(...args);
        throw new Error(`not stubbed: ${name}`);
      },
    ]),
  ) as unknown as Commands;

  return {
    commands,
    listen(name, handler) {
      const handlers = listeners.get(name) ?? new Set();
      listeners.set(name, handlers);
      handlers.add(handler);
      return Promise.resolve(() => {
        handlers.delete(handler);
      });
    },
    channel(handler) {
      const id = `stub-${next++}`;
      channels.set(id, handler);
      return id;
    },
    avatarUrl: (path) => `stub:avatar/${path}`,
    stickerUrl: (scopeId, pictureId) => `stub:sticker/${scopeId}/${pictureId}`,
    attachmentUrl: (scopeId, groupIdHex, { messageIdHex, attachmentIndex }) => `stub:attachment/${scopeId}/${groupIdHex}/${messageIdHex}/${attachmentIndex}`,
    remoteGif: () => Promise.reject(new Error("not stubbed: remoteGif")),
    ...addresses,
    ...(wall ? { wall } : {}),
    subscriptions: (command) => open.filter((subscription) => !command || subscription.command === command) as never,
    push(command, data) {
      for (const subscription of open.filter((candidate) => candidate.command === command)) subscription.update(data);
    },
    emit(name, payload) {
      for (const handler of listeners.get(name) ?? []) handler(payload as never);
    },
  };
}
