// SPDX-License-Identifier: AGPL-3.0-only
// Subscriptions and the account scope, as src-tauri/src/subscriptions/ and scope/ keep them.
import type { AccountScopeInfo, ChannelId, CommandError, OpenResult, SubscriptionMessage } from "../backend";
import type { FakeRuntime } from "./runtime";

/** What tests and the areas' fake open commands do with subscriptions. */
export interface FakeSubscriptions {
  /**
   * For an area's fake open command: opens a subscription in the scope, as Rust would. `scopeId` is null for what belongs
   * to no account.
   */
  openSubscription<T>(scopeId: string | null, channel: ChannelId, snapshot: T): OpenResult<T>;
  /** Sends an update over an open subscription, as Rust would. */
  sendUpdate<T>(subId: string, data: T): void;
  /** Tells an open subscription that a read failed. */
  failSubscription(subId: string, error: CommandError): void;
  /** Ends an open subscription from the back end's side. */
  endSubscription(subId: string, error?: CommandError): void;
  /** The open subscriptions, oldest first, with how many updates the front end has not answered. */
  openSubscriptions(): { subId: string; scopeId: string | null; unanswered: number }[];
}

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
  const open = new Map<string, { scopeId: string | null; channel: ChannelId; unanswered: number }>();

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
      for (const [subId, { scopeId }] of open) if (scopeId === scope.scopeId) open.delete(subId);
      scope = null;
    },
    close: (subId) => void open.delete(subId),
    acknowledge(subId) {
      const subscription = open.get(subId);
      if (subscription) subscription.unanswered = Math.max(0, subscription.unanswered - 1);
    },
    endAll() {
      for (const subId of [...open.keys()]) state.endSubscription(subId);
    },
    openSubscription(scopeId, channel, snapshot) {
      if (scopeId !== null && scopeId !== scope?.scopeId) return { status: "error", error: { code: "scopeClosed" } };
      if (runtime.state().phase !== "running") return { status: "error", error: { code: "runtimeUnavailable" } };
      const subId = newId();
      open.set(subId, { scopeId, channel, unanswered: 0 });
      return { status: "ok", data: { subId, snapshot } };
    },
    sendUpdate: (subId, data) => send(subId, { type: "update", subId, data }),
    failSubscription: (subId, error) => send(subId, { type: "failed", subId, error }),
    endSubscription(subId, error) {
      if (error) state.failSubscription(subId, error);
      send(subId, { type: "ended", subId });
      open.delete(subId);
    },
    openSubscriptions: () => [...open].map(([subId, { scopeId, unanswered }]) => ({ subId, scopeId, unanswered })),
  };
  return state;
}
