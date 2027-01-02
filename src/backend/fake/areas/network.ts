// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/runtime/relay_liveness.rs and key_package_records.rs.
import type {
  AccountKeyPackage,
  AccountKeyPackageRelayEvent,
  AccountRelayLists,
  ChannelId,
  OpenCommandResult,
  RelayEndpointClassification,
  RelayHealth,
  RelayLiveness,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { WINDOW_IN_FLIGHT } from "../subscriptions";
import { fakeRelays, type RelayRole, retiredHost } from "../network";
import { refused, runtimeError, scopedCommands } from "../scoped";

function classify(endpoint: string): RelayEndpointClassification {
  const policy = (value: RelayEndpointClassification["policy"], normalizedEndpoint: string | null = null) => ({
    endpoint,
    normalizedEndpoint,
    policy: value,
  });
  if (!URL.canParse(endpoint.trim())) return policy("invalid");
  const url = new URL(endpoint.trim());
  if (!["ws:", "wss:"].includes(url.protocol) || url.hostname === "" || url.username !== "") return policy("invalid");
  if (url.hostname === retiredHost) return policy("retired");
  if (url.protocol === "ws:") return policy("unsafe");
  return policy("allowed", url.href.replace(/\/+$/, ""));
}

/** As `endpoints` in core/crates/marmot/src/ids.rs. */
const endpoints = (relays: string[]) => [...new Set(relays.map((relay) => relay.trim()).filter((relay) => relay !== ""))];

/** `LOSS_GRACE` in core/crates/domain/src/network/online.rs. */
const LOSS_GRACE_MS = 3000;

export const network = ((context: FakeContext) => {
  const { emit, network: state, runtime, subscriptions } = context;
  const { inScope } = scopedCommands(context);
  /** As network/online.rs: slow to say that the network is gone, quick to say that it is back. */
  let said: boolean | null = null;
  let offline = false;
  let losses = 0;

  // The fake's rule: a list with no relays is one the account has not published.
  const listsOf = (accountIdHex: string): AccountRelayLists => ({
    complete: state.missing(accountIdHex).length === 0,
    missing: state.missing(accountIdHex),
    defaultRelays: fakeRelays.nip65,
    bootstrapRelays: [],
    nip65: { kind: 10002, relays: state.relays(accountIdHex, "nip65") },
    inbox: { kind: 10050, relays: state.relays(accountIdHex, "inbox") },
  });

  async function setRelays(scopeId: string, role: RelayRole, relays: string[]) {
    return inScope<AccountRelayLists>(scopeId, true, (accountIdHex) => {
      const wanted = endpoints(relays);
      if (wanted.length === 0) return runtimeError("at least one default relay is required");
      state.setRelays(accountIdHex, role, wanted);
      return ok(listsOf(accountIdHex));
    });
  }

  function onDevice<Data>(work: () => Data): OpenCommandResult<Data> {
    return runtime.state().phase === "running" ? ok(work()) : refused({ code: "runtimeUnavailable" });
  }

  return {
    // The fake has no outbound queue and nothing to catch up on the network's return.
    async networkChanged(online: boolean) {
      context.networkHears.online?.(online);
      const before = said;
      said = online;
      if (online) {
        losses += 1;
        if (offline) {
          offline = false;
          emit("offlineChanged", { offline });
        }
      } else if (before !== false) {
        losses += 1;
        const loss = losses;
        setTimeout(() => {
          if (loss !== losses || offline) return;
          offline = true;
          emit("offlineChanged", { offline });
        }, LOSS_GRACE_MS);
      }
    },
    offline: async () => offline,
    retiredRelayHosts: async () => [retiredHost],
    classifyRelayEndpoints: async (asked: string[]) => onDevice(() => asked.map(classify)),

    async accountRelayLists(scopeId: string) {
      return inScope<AccountRelayLists>(scopeId, false, (accountIdHex) => ok(listsOf(accountIdHex)));
    },

    defaultRelayLists: async () => onDevice(() => fakeRelays),
    otherServers: async () => state.otherServers(),
    setAccountNip65Relays: async (scopeId: string, relays: string[]) => setRelays(scopeId, "nip65", relays),
    setAccountInboxRelays: async (scopeId: string, relays: string[]) => setRelays(scopeId, "inbox", relays),

    async relayHealth() {
      return onDevice((): RelayHealth => {
        const active = subscriptions.active()?.accountIdHex;
        const rows = active === undefined ? [] : state.liveness(active);
        const count = (status: RelayLiveness["status"]) => rows.filter((row) => row.status === status).length;
        return {
          sdkBacked: true,
          totalRelays: rows.length,
          initialized: count("unknown"),
          pending: 0,
          connecting: count("connecting"),
          connected: count("connected"),
          disconnected: count("offline"),
          terminated: 0,
          banned: 0,
          sleeping: 0,
          connectionAttempts: rows.length,
          connectionSuccesses: count("connected"),
          notificationForwarderRunning: true,
          notificationForwarderRestarts: 0,
          notificationForwarderLagIncidents: 0,
          notificationForwarderLaggedNotifications: 0,
          notificationForwarderPanics: 0,
          notificationForwarderUnexpectedExits: 0,
        };
      });
    },

    async accountRelayLiveness(scopeId: string) {
      return inScope<RelayLiveness[]>(scopeId, false, (accountIdHex) => ok(state.liveness(accountIdHex)));
    },

    async openRelayLiveness(scopeId: string, channel: ChannelId) {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      const opened = subscriptions.openSubscription(scopeId, channel, state.liveness(accountIdHex), WINDOW_IN_FLIGHT);
      if (opened.status === "ok") state.follow(accountIdHex, opened.data.subId);
      return opened;
    },

    async reconnectRelay(scopeId: string, url: string) {
      return inScope<RelayLiveness>(scopeId, true, (accountIdHex) => {
        const row = state.reconnect(accountIdHex, url);
        return row ? ok(row) : runtimeError("relay is not configured for this account");
      });
    },

    async localAccountKeyPackages(scopeId: string) {
      return inScope<AccountKeyPackage[]>(scopeId, false, (accountIdHex) => ok(state.packages(accountIdHex)));
    },

    async refreshAccountKeyPackages(scopeId: string) {
      return inScope<AccountKeyPackage[]>(scopeId, true, (accountIdHex) => {
        const published = state.events(accountIdHex).filter(({ isCurrent }) => isCurrent);
        const isPublished = (one: AccountKeyPackage) =>
          published.some(({ keyPackageEventId }) => keyPackageEventId === one.keyPackageEventId);
        return ok(state.packages(accountIdHex).map((one) => ({ ...one, relay: isPublished(one) })));
      });
    },

    async accountKeyPackageRelayEvents(scopeId: string) {
      return inScope<AccountKeyPackageRelayEvent[]>(scopeId, true, (accountIdHex) => ok(state.events(accountIdHex)));
    },

    async rotateKeyPackage(scopeId: string) {
      return inScope<number>(scopeId, true, (accountIdHex) => {
        state.rotate(accountIdHex);
        return ok(1);
      });
    },

    async republishKeyPackage(scopeId: string) {
      return inScope<number>(scopeId, true, (accountIdHex) => {
        state.republish(accountIdHex);
        return ok(1);
      });
    },

    async deleteAccountKeyPackage(scopeId: string, eventIdHex: string, _relays: string[]) {
      return inScope<number>(scopeId, true, (accountIdHex) => {
        const id = eventIdHex.trim();
        if (!/^([0-9a-f]{2})*$/i.test(id)) return fail({ code: "InvalidHex", details: "invalid hex" });
        if (id.length !== 64) {
          const details = `KeyPackage event id must be 32 bytes, got ${id.length / 2}`;
          return fail({ code: "InvalidKeyPackageEvent", details });
        }
        state.deletePublished(accountIdHex, id);
        return ok(1);
      });
    },
  };
}) satisfies FakeArea;
