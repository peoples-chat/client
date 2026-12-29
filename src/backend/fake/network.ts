// SPDX-License-Identifier: AGPL-3.0-only
// The fake's relays and key packages. Every account has its own.
import type { AccountKeyPackage, AccountKeyPackageRelayEvent, OtherServers, RelayLiveness } from "../backend";
import type { FakeSubscriptionState } from "./subscriptions";

export const fakeRelays = {
  nip65: ["wss://relay.one.example", "wss://relay.two.example", "wss://relay.three.example"],
  inbox: ["wss://relay.one.example", "wss://relay.two.example"],
};

/** The media servers of core/crates/marmot/src/runtime/deployment.rs (`media_servers`). */
export const fakeMediaServers: OtherServers["media"] = [
  { url: "https://blossom.divine.video", chatMedia: true, groupPictures: true, profilePictures: false },
  { url: "https://blossom.ditto.pub", chatMedia: true, groupPictures: false, profilePictures: false },
  { url: "https://blossom.primal.net", chatMedia: false, groupPictures: false, profilePictures: true },
];

/** The host the fake never contacts. */
export const retiredHost = "relay.retired.example";

/** What tests do with the network. It is about the active account. */
export interface FakeNetwork {
  /** A relay of the account's lists connects, or loses its connection. */
  setRelayStatus(url: string, status: RelayLiveness["status"]): void;
  /** The account has not published this list: it has no relays, until one is published. */
  unpublishRelayList(role: RelayRole): void;
  /** The build names a push server that reads from this relay; with null, none, as every build so far. */
  setPushServer(relay: string | null): void;
}

export type RelayRole = "nip65" | "inbox";

export interface FakeNetworkState extends FakeNetwork {
  otherServers(): OtherServers;
  relays(accountIdHex: string, role: RelayRole): string[];
  /** The lists the account has not published. */
  missing(accountIdHex: string): RelayRole[];
  setRelays(accountIdHex: string, role: RelayRole, relays: string[]): void;
  liveness(accountIdHex: string): RelayLiveness[];
  /** Connects to a relay of the lists again. */
  reconnect(accountIdHex: string, url: string): RelayLiveness | undefined;
  follow(accountIdHex: string, subId: string): void;
  packages(accountIdHex: string): AccountKeyPackage[];
  events(accountIdHex: string): AccountKeyPackageRelayEvent[];
  rotate(accountIdHex: string): void;
  /** Publishes the current one, if it is not. */
  republish(accountIdHex: string): void;
  deletePublished(accountIdHex: string, eventIdHex: string): void;
}

interface Account {
  nip65: string[];
  inbox: string[];
  statuses: Map<string, RelayLiveness["status"]>;
  packages: AccountKeyPackage[];
  events: AccountKeyPackageRelayEvent[];
  made: number;
}

export function createFakeNetwork(subscriptions: FakeSubscriptionState): FakeNetworkState {
  const accounts = new Map<string, Account>();
  const followers: { accountIdHex: string; subId: string }[] = [];
  let pushRelay: string | null = null;

  function account(id: string): Account {
    const known = accounts.get(id);
    if (known) return known;
    const created: Account = { ...fakeRelays, statuses: new Map(), packages: [], events: [], made: 0 };
    accounts.set(id, created);
    state.rotate(id);
    return created;
  }

  const hex = (id: string, number: number, kind: string) =>
    `${kind}${number.toString(16).padStart(6, "0")}${id.slice(0, 64)}`.slice(0, 64);

  function tell(id: string) {
    for (const { accountIdHex, subId } of followers) {
      if (accountIdHex === id) {
        const liveness = state.liveness(id);
        subscriptions.sendUpdate(subId, { latest: () => liveness });
      }
    }
  }

  const state: FakeNetworkState = {
    relays: (id, role) => account(id)[role],
    missing: (id) => (["nip65", "inbox"] as const).filter((role) => account(id)[role].length === 0),
    setRelays(id, role, relays) {
      account(id)[role] = relays;
      tell(id);
    },
    otherServers: () => ({ media: fakeMediaServers, push: pushRelay === null ? null : { relay: pushRelay } }),
    setPushServer(relay) {
      pushRelay = relay;
    },
    unpublishRelayList(role) {
      const id = subscriptions.active()?.accountIdHex;
      if (id === undefined) throw new Error("no account is active");
      account(id)[role] = [];
      tell(id);
    },
    liveness(id) {
      const { nip65, inbox, statuses } = account(id);
      return [...new Set([...nip65, ...inbox])].sort().map((url) => {
        const status = statuses.get(url) ?? "connected";
        return {
          url,
          status,
          lastAttemptUnix: status === "unknown" ? null : 1_800_000_000,
          lastError: status === "offline" ? "connection refused" : null,
        };
      });
    },
    reconnect(id, url) {
      const asked = url.trim().replace(/\/+$/, "").toLowerCase();
      const known = state.liveness(id).find((row) => row.url === asked);
      if (!known) return undefined;
      account(id).statuses.set(asked, "connected");
      tell(id);
      return state.liveness(id).find((row) => row.url === asked);
    },
    setRelayStatus(url, status) {
      const id = subscriptions.active()?.accountIdHex;
      if (id === undefined) throw new Error("no account is active");
      account(id).statuses.set(url, status);
      tell(id);
    },
    follow: (accountIdHex, subId) => void followers.push({ accountIdHex, subId }),
    packages: (id) => account(id).packages,
    events: (id) => account(id).events,
    rotate(id) {
      const known = account(id);
      known.made += 1;
      const made = {
        accountIdHex: id,
        keyPackageId: hex(id, 0, "1d"),
        keyPackageRefHex: hex(id, known.made, "4e"),
        keyPackageEventId: hex(id, known.made, "e0"),
        keyPackageBytes: 620,
        sourceRelays: known.nip65,
      };
      const at = 1_800_000_000 + known.made;
      known.packages = [
        { ...made, publishedAt: at, local: true, relay: false, localState: "current" },
        ...known.packages.map((older) => ({ ...older, localState: "retainedPrivateMaterial" as const })),
      ];
      known.events = [
        { ...made, createdAt: at, isCurrent: true },
        ...known.events.map((older) => ({ ...older, isCurrent: false })),
      ];
    },
    republish(id) {
      const known = account(id);
      const [current] = known.packages;
      if (!current || known.events.some(({ isCurrent }) => isCurrent)) return;
      const { localState: _, local: __, relay: ___, publishedAt, ...made } = current;
      known.events = [{ ...made, createdAt: publishedAt, isCurrent: true }, ...known.events];
    },
    deletePublished(id, eventIdHex) {
      const known = account(id);
      known.events = known.events.filter(({ keyPackageEventId }) => keyPackageEventId !== eventIdHex);
    },
  };
  return state;
}
