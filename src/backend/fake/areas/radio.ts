// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of src-tauri/src/radio/ (docs/radio.md: "Reach, path and confirmation" and "Pairing over USB").
// White Noise has no radio.
// A computer with two USB devices: a MeshCore radio on the EU/UK (Narrow) preset, and a serial adapter that is not a
// radio. Pairing the radio's port pairs it; a phone has no ports. Every chat still goes by the internet, and nothing
// travelled by radio. Tests can unplug the radio, plug in one on another preset, and have contacts heard.
import type {
  ChannelId,
  ChatReachView,
  MessageRadio,
  RadioChange,
  RadioContactsView,
  RadioPairingProblem,
  RadioPortView,
  RadioState,
  RadioView,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { fakePeople } from "../fixtures";
import { scopedCommands } from "../scoped";
import type { FakeSubscriptionState } from "../subscriptions";
import type { FakePhone } from "./phone";

/** The airtime the app may use for the user's messages in any hour, as `HOURLY_AIRTIME` in src-tauri/src/radio/airtime.rs. */
export const HOURLY_AIRTIME_MS = 36_000;
/** As `RadioChanges::IN_FLIGHT` in src-tauri/src/radio/scope.rs. */
const CHANGES_IN_FLIGHT = 16;
/** As `HEARD_RECENTLY_MS` in src-tauri/src/radio/pairing.rs. */
const HEARD_RECENTLY_MS = 24 * 60 * 60 * 1000;

export const FAKE_RADIO_PORT = "/dev/cu.usbmodem1101";
export const FAKE_OTHER_PORT = "/dev/cu.usbserial-0001";

interface FakeRadio {
  name: string;
  publicKey: string;
  frequencyKhz: number;
  bandwidthHz: number;
  spreadingFactor: number;
  codingRate: number;
}

/** A MeshCore companion radio on MeshCore's EU/UK (Narrow) preset. */
export const fakeRadio: FakeRadio = {
  name: "MeshCore-4F2A",
  publicKey: "4f2a".repeat(16),
  frequencyKhz: 869_618,
  bandwidthHz: 62_500,
  spreadingFactor: 8,
  codingRate: 8,
};

interface Plugged {
  description: string;
  radio: FakeRadio | null;
}

/** What tests can do to the fake's radio. */
export interface FakeRadioControl {
  /** Plugs `radio` (the fake's own by default) in at `path`; `null` plugs in a device that isn't a radio. */
  plug(path: string, radio: FakeRadio | null, description?: string): void;
  /** Pulls the cable at `path`: a radio paired there loses its link, and the app looks for it. */
  unplug(path: string): void;
  /** The paired radio heard the contact's radio `agoMs` ago. */
  hear(accountIdHex: string, agoMs: number): void;
}

const expected = (radio: FakeRadio) =>
  radio.frequencyKhz === 869_618 && radio.bandwidthHz === 62_500 && radio.spreadingFactor === 8 && radio.codingRate === 8;

/** Who has a radio, in the fake: the first three people on MeshCore, one of them also on Meshtastic. */
const onMeshCore = fakePeople.slice(0, 3).map(({ accountIdHex }) => accountIdHex);
const onMeshtastic = fakePeople.slice(2, 3).map(({ accountIdHex }) => accountIdHex);

export function createFakeRadio(subscriptions: FakeSubscriptionState, phone: FakePhone | null) {
  const computer = phone === null;
  const ports = new Map<string, Plugged>([
    [FAKE_RADIO_PORT, { description: "T1000-E", radio: fakeRadio }],
    [FAKE_OTHER_PORT, { description: "CP2102 USB to UART", radio: null }],
  ]);
  let paired: { port: string; radio: FakeRadio; connected: boolean } | null = null;
  const heard = new Map<string, number>([
    [onMeshCore[1] ?? "", Date.now() - 5 * 60_000],
    [onMeshCore[2] ?? "", Date.now() - 12 * 60_000],
  ]);
  const open = new Set<string>();

  const changed = () => {
    const live = new Set(subscriptions.openSubscriptions().map(({ subId }) => subId));
    for (const subId of open) {
      if (live.has(subId)) subscriptions.sendUpdate<RadioChange>(subId, { kind: "radio" });
      else open.delete(subId);
    }
  };

  const control: FakeRadioControl = {
    plug(path, radio = fakeRadio, description) {
      ports.set(path, { description: description ?? (radio ? "T1000-E" : "USB serial"), radio });
      // The paired radio is found again, on its port or another.
      if (paired && !paired.connected && radio?.publicKey === paired.radio.publicKey) {
        paired = { port: path, radio, connected: true };
      }
      changed();
    },
    unplug(path) {
      ports.delete(path);
      if (paired?.port === path) paired = { ...paired, connected: false };
      changed();
    },
    hear(accountIdHex, agoMs) {
      heard.set(accountIdHex.toLowerCase(), Date.now() - agoMs);
      changed();
    },
  };

  const view = (): RadioView | null =>
    paired && {
      mesh: "meshcore",
      name: paired.radio.name,
      publicKey: paired.radio.publicKey,
      connected: paired.connected,
      connection: paired.connected ? "connected" : "connecting",
      port: paired.port,
      frequencyKhz: paired.radio.frequencyKhz,
      bandwidthHz: paired.radio.bandwidthHz,
      spreadingFactor: paired.radio.spreadingFactor,
      codingRate: paired.radio.codingRate,
      expectedPreset: expected(paired.radio),
    };

  const problem = (problem: RadioPairingProblem) => fail({ code: "RadioPairing", problem });

  return {
    control,
    canPair: () => computer,
    state: (): RadioState => ({
      radio: view(),
      canPair: computer,
      sharing: true,
      airtime: { usedMs: 0, capMs: HOURLY_AIRTIME_MS, left: true, freesAtMs: null },
      transmissions: [],
    }),
    ports: (): RadioPortView[] =>
      [...ports.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, { description }]) => ({ path, description })),
    pair(path: string) {
      if (paired?.port === path && paired.connected) return ok(null);
      const plugged = ports.get(path);
      if (!plugged) return problem("portGone");
      if (!plugged.radio) return problem("noAnswer");
      paired = { port: path, radio: plugged.radio, connected: true };
      changed();
      return ok(null);
    },
    forget() {
      paired = null;
      changed();
      return ok(null);
    },
    contacts: (accountIdHex: string): RadioContactsView => {
      const others = fakePeople.filter((person) => person.accountIdHex !== accountIdHex).map((p) => p.accountIdHex);
      const meshcore = onMeshCore.filter((contact) => others.includes(contact));
      const meshtastic = onMeshtastic.filter((contact) => others.includes(contact));
      const now = Date.now();
      return {
        directContacts: others.length,
        byMesh: [
          { mesh: "meshcore", contacts: meshcore.length },
          ...(meshtastic.length > 0 ? [{ mesh: "meshtastic", contacts: meshtastic.length }] : []),
        ],
        onSeveralMeshes: meshtastic.filter((contact) => meshcore.includes(contact)).length,
        onExpectedPreset: meshcore.length,
        heard: paired
          ? [...heard.entries()]
              .filter(([contact, at]) => others.includes(contact) && at + HEARD_RECENTLY_MS > now)
              .sort(([, a], [, b]) => b - a)
              .map(([accountIdHex, atMs]) => ({ accountIdHex, atMs }))
          : [],
      };
    },
    follow: (subId: string) => open.add(subId),
  };
}

export type FakeRadioState = ReturnType<typeof createFakeRadio>;

export const radio = ((context: FakeContext) => {
  const { subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);
  const fake = context.radio;
  const cantPair = () => fail({ code: "RadioPairing", problem: "cantPair" });

  return {
    async radioState(scopeId: string) {
      return inScope<RadioState>(scopeId, false, () => ok(fake.state()));
    },
    async radioPorts(scopeId: string) {
      return inScope<RadioPortView[]>(scopeId, true, () => (fake.canPair() ? ok(fake.ports()) : cantPair()));
    },
    async pairRadio(scopeId: string, path: string) {
      return inScope<null>(scopeId, true, () => (fake.canPair() ? fake.pair(path) : cantPair()));
    },
    async forgetRadio(scopeId: string) {
      return inScope<null>(scopeId, true, () => (fake.canPair() ? fake.forget() : cantPair()));
    },
    async radioContacts(scopeId: string) {
      return inScope<RadioContactsView>(scopeId, false, (accountIdHex) => ok(fake.contacts(accountIdHex)));
    },
    async chatReach(scopeId: string, groupIdHex: string) {
      return inChat<ChatReachView>(scopeId, groupIdHex, false, () => ok({ reach: "internet", radioIssue: null }));
    },
    async radioMessages(scopeId: string, groupIdHex: string) {
      return inChat<MessageRadio[]>(scopeId, groupIdHex, false, () => ok([]));
    },
    async openRadioChanges(scopeId: string, channel: ChannelId) {
      const snapshot: RadioChange = { kind: "radio" };
      const opened = subscriptions.openSubscription(scopeId, channel, snapshot, CHANGES_IN_FLIGHT);
      if (opened.status === "ok") fake.follow(opened.data.subId);
      return opened;
    },
  };
}) satisfies FakeArea;
