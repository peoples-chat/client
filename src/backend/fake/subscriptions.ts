// SPDX-License-Identifier: AGPL-3.0-only
// Subscriptions and the account scope, as core/crates/marmot/src/subscriptions/ and scope/ keep them.
import type { AccountScopeInfo, ChannelId, CommandError, OpenResult, SubscriptionMessage } from "../backend";
import type { FakeRuntime } from "./runtime";

/**
 * An update, or for a window one that is read when it goes out: what waits behind an unanswered one is replaced by the
 * next, as MDK coalesces a window to the latest.
 */
export type FakeUpdate<T> = T | { latest: () => T };

/** As `WINDOW_IN_FLIGHT` in core/crates/marmot/src/subscriptions/source.rs: a window's next update waits for the last answer. */
export const WINDOW_IN_FLIGHT = 1;

/** What tests and the areas' fake open commands do with subscriptions. */
export interface FakeSubscriptions {
  /**
   * For an area's fake open command: opens a subscription in the scope, as Rust would. `scopeId` is null for what belongs
   * to no account. `inFlight`: how many updates may wait for an answer at once, as the source's `IN_FLIGHT` in Rust (1
   * for a window); the next waits until one is answered. `closed` runs once it is gone, as a source is dropped in Rust.
   */
  openSubscription<T>(
    scopeId: string | null,
    channel: ChannelId,
    snapshot: T,
    inFlight?: number,
    closed?: () => void,
  ): OpenResult<T>;
  /** Sends an update over an open subscription, as Rust would. */
  sendUpdate<T>(subId: string, data: FakeUpdate<T>): void;
  /** Tells an open subscription that a read failed. */
  failSubscription(subId: string, error: CommandError): void;
  /** Ends an open subscription from the back end's side. */
  endSubscription(subId: string, error?: CommandError): void;
  /** The open subscriptions, oldest first, with how many updates the front end has not answered and how many wait. */
  openSubscriptions(): { subId: string; scopeId: string | null; unanswered: number; waiting: number }[];
}

interface Open {
  scopeId: string | null;
  closed?: () => void;
  channel: ChannelId;
  inFlight: number;
  unanswered: number;
  /** Behind the unanswered ones, oldest first. */
  waiting: FakeUpdate<unknown>[];
}

const isLatest = <T>(update: FakeUpdate<T>): update is { latest: () => T } =>
  typeof update === "object" && update !== null && "latest" in update && typeof update.latest === "function";

export interface FakeSubscriptionState extends FakeSubscriptions {
  channel<T>(handler: (message: SubscriptionMessage<T>) => void): ChannelId;
  active(): AccountScopeInfo | null;
  activate(accountIdHex: string): AccountScopeInfo;
  /** The account of the active scope, when `scopeId` is the active one. */
  accountOf(scopeId: string): string | undefined;
  deactivate(): void;
  close(subId: string): void;
  acknowledge(subId: string): void;
  /** Rust ends them when the runtime stops running. */
  endAll(): void;
}

export function createFakeSubscriptions(runtime: FakeRuntime): FakeSubscriptionState {
  let scope: AccountScopeInfo | null = null;
  let lastId = 0;
  const channels = new Map<ChannelId, (message: SubscriptionMessage<never>) => void>();
  const open = new Map<string, Open>();

  const newId = () => {
    lastId += 1;
    return String(lastId);
  };
  const send = <T>(subId: string, message: SubscriptionMessage<T>) => {
    const subscription = open.get(subId);
    if (!subscription) return;
    if (message.type === "update") subscription.unanswered += 1;
    (channels.get(subscription.channel) as ((message: SubscriptionMessage<T>) => void) | undefined)?.(message);
  };
  /** Sends what waits, as far as answers allow. */
  const flush = (subId: string) => {
    for (;;) {
      const subscription = open.get(subId);
      if (!subscription || subscription.unanswered >= subscription.inFlight) return;
      const next = subscription.waiting.shift();
      if (next === undefined) return;
      send(subId, { type: "update", subId, data: isLatest(next) ? next.latest() : next });
    }
  };
  const update = <T>(subId: string, data: FakeUpdate<T>) => {
    const subscription = open.get(subId);
    if (!subscription) return;
    // A window's newer state replaces what waits of it.
    if (isLatest(data)) subscription.waiting = subscription.waiting.filter((waiting) => !isLatest(waiting));
    subscription.waiting.push(data);
    flush(subId);
  };

  const drop = (subId: string) => {
    const closed = open.get(subId)?.closed;
    open.delete(subId);
    closed?.();
  };

  const state: FakeSubscriptionState = {
    channel(handler) {
      const channel = `__CHANNEL__:${newId()}`;
      channels.set(channel, handler as (message: SubscriptionMessage<never>) => void);
      return channel;
    },
    active: () => scope,
    activate(accountIdHex) {
      if (scope?.accountIdHex === accountIdHex) return scope;
      state.deactivate();
      scope = { scopeId: newId(), accountIdHex };
      return scope;
    },
    accountOf: (scopeId) => (scope?.scopeId === scopeId ? scope.accountIdHex : undefined),
    deactivate() {
      if (!scope) return;
      for (const [subId, { scopeId }] of open) if (scopeId === scope.scopeId) drop(subId);
      scope = null;
    },
    close: (subId) => drop(subId),
    acknowledge(subId) {
      const subscription = open.get(subId);
      if (!subscription) return;
      subscription.unanswered = Math.max(0, subscription.unanswered - 1);
      flush(subId);
    },
    endAll() {
      for (const subId of [...open.keys()]) state.endSubscription(subId);
    },
    openSubscription(scopeId, channel, snapshot, inFlight = Number.POSITIVE_INFINITY, closed) {
      if (scopeId !== null && scopeId !== scope?.scopeId) return { status: "error", error: { code: "scopeClosed" } };
      if (runtime.state().phase !== "running") return { status: "error", error: { code: "runtimeUnavailable" } };
      const subId = newId();
      open.set(subId, { scopeId, closed, channel, inFlight, unanswered: 0, waiting: [] });
      return { status: "ok", data: { subId, snapshot } };
    },
    sendUpdate: update,
    failSubscription: (subId, error) => send(subId, { type: "failed", subId, error }),
    endSubscription(subId, error) {
      if (error) state.failSubscription(subId, error);
      send(subId, { type: "ended", subId });
      drop(subId);
    },
    openSubscriptions: () =>
      [...open].map(([subId, { scopeId, unanswered, waiting }]) => ({
        subId,
        scopeId,
        unanswered,
        waiting: waiting.length,
      })),
  };
  return state;
}
