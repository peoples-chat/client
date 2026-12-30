// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of core/crates/domain/src/radio/ (docs/radio.md: "Reach, path and confirmation" and "Pairing over USB").
// White Noise has no radio.
// A computer with two USB devices: a MeshCore radio on the EU/UK (Narrow) preset, and a serial adapter that is not a
// radio. Pairing the radio's port pairs it. A phone, Android (#1043) or iPhone (#1044), finds two MeshCore radios over
// Bluetooth instead, the nearer one the fake's own ("Radio over Bluetooth"); an Android phone also has the radio on its
// USB port (#1072). A Mac (#1045) has both, Windows and Linux the USB devices alone. Tests can unplug the radio (on a phone: it goes out of range), plug in one on another
// preset, and have contacts heard. While the internet is up every chat goes by it; without it (`setInternet`, or a browser
// gone offline) a direct chat whose contact has a radio is reachable by radio, a short text sent there travels by radio
// and is confirmed, and every send waits for a relay (#1032).
import type {
  AirtimeView,
  ApplyOutcomeView,
  ChannelId,
  ChatReachView,
  DesktopSystem,
  MessageRadio,
  RadioChange,
  RadioChannelMessageView,
  RadioChannelProblem,
  RadioChannelView,
  RadioContactsView,
  RadioLinkView,
  RadioPairingProblem,
  RadioPortView,
  RadioSettingsCheckView,
  RadioSettingsView,
  RadioState,
  RadioView,
  Reach,
} from "../../backend";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { checkSettings, mayApply } from "../radioSettings";
import type { FakeConversationState } from "../conversations";
import { fakePeople } from "../fixtures";
import { bytes, scopedCommands } from "../scoped";
import type { FakeSubscriptionState } from "../subscriptions";
import type { FakePhone } from "./phone";

/** The airtime the app may use for the user's messages in any hour, as `HOURLY_AIRTIME` in core/crates/meshcore/src/airtime.rs. */
export const HOURLY_AIRTIME_MS = 36_000;
/** As `RadioChanges::IN_FLIGHT` in core/crates/domain/src/radio/scope.rs. */
const CHANGES_IN_FLIGHT = 16;
/** As `HEARD_RECENTLY_MS` in core/crates/domain/src/radio/pairing.rs. */
const HEARD_RECENTLY_MS = 24 * 60 * 60 * 1000;
/** As `OUT_OF_RANGE_AFTER_MS` in core/crates/domain/src/radio/pairing.rs. */
export const OUT_OF_RANGE_AFTER_MS = 12 * 60 * 60 * 1000;

export const FAKE_RADIO_PORT = "/dev/cu.usbmodem1101";
export const FAKE_OTHER_PORT = "/dev/cu.usbserial-0001";
/** A radio on an Android phone's USB port (#1072): `usb:` and the name Android gives the device, as core/crates/meshcore/src/cable.rs. */
export const FAKE_PHONE_USB_PORT = "usb:/dev/bus/usb/001/002";

interface FakeRadio {
  name: string;
  publicKey: string;
  frequencyKhz: number;
  bandwidthHz: number;
  spreadingFactor: number;
  codingRate: number;
  /** In dBm, as the radio is set (#486). */
  txPowerDbm: number;
  /** What it says of itself on a device query (command 22). */
  model: string;
  firmware: string;
  /** What a link check reads of its battery (command 20). */
  battery: { millivolts: number; percent: number };
}

/** A MeshCore companion radio on MeshCore's EU/UK (Narrow) preset. */
export const fakeRadio: FakeRadio = {
  name: "MeshCore-4F2A",
  publicKey: "4f2a".repeat(16),
  frequencyKhz: 869_618,
  bandwidthHz: 62_500,
  spreadingFactor: 8,
  codingRate: 8,
  txPowerDbm: 22,
  model: "Seeed Tracker T1000-E",
  firmware: "v1.18.0",
  battery: { millivolts: 3_861, percent: 92 },
};

/** A second MeshCore radio near the phone, further away. */
export const fakeFarRadio: FakeRadio = { ...fakeRadio, name: "MeshCore-91C7", publicKey: "91c7".repeat(16) };

/** The phone's radios over Bluetooth: `ble:` and their addresses, as core/crates/meshcore/src/ble.rs names their ports. */
export const FAKE_BLUETOOTH_PORT = "ble:C8:2B:96:0A:4F:2A";
export const FAKE_FAR_BLUETOOTH_PORT = "ble:D4:11:7E:02:91:C7";

interface Plugged {
  description: string;
  radio: FakeRadio | null;
  /** How strongly a Bluetooth scan hears it. */
  signalDbm?: number;
}

/** As `PortLink::of` in core/crates/meshcore/src/ports.rs. */
const linkOf = (port: string): RadioLinkView => (port.startsWith("ble:") ? "bluetooth" : "usb");
/** As `KEPT_LINES` in core/crates/meshcore/src/radio_log.rs. */
export const RADIO_LOG_LINES = 2_000;

/** What tests can do to the fake's radio. */
export interface FakeRadioControl {
  /** Plugs `radio` (the fake's own by default) in at `path`; `null` plugs in a device that isn't a radio. */
  plug(path: string, radio: FakeRadio | null, description?: string): void;
  /** Pulls the cable at `path`: a radio paired there loses its link, and the app looks for it. */
  unplug(path: string): void;
  /** The paired radio heard the contact's radio `agoMs` ago. */
  hear(accountIdHex: string, agoMs: number): void;
  /** The paired radio knows a route of `hops` to the contact's radio (0 in direct range), or none (`null`, #1070). */
  setRoute(accountIdHex: string, hops: number | null): void;
  /** The radio at `path` (the fake's own by default) is paired, as `pairRadio` does. */
  pairNow(path?: string): void;
  /**
   * No relay is reachable (`false`), or one is again (#1032). Without one a direct chat whose contact has a radio goes by
   * radio, if the paired radio is connected; what was sent meanwhile is published once a relay is back. A browser that
   * goes offline does the same.
   */
  setInternet(up: boolean): void;
  /** The contact's record in their direct chats names a MeshCore radio on the expected preset, or no longer does. */
  setContactRadio(accountIdHex: string, has: boolean): void;
  /** What comes of the next texts sent by radio: the other radio confirms them (at first), or doesn't. */
  setOutcome(outcome: "confirmed" | "timedOut" | "awaiting"): void;
  /** On an Android phone, the user taps Deny in the system's USB dialog when pairing a radio on the cable (#1072). */
  denyUsb(deny: boolean): void;
  /** The airtime the app used in the last hour, and when the oldest of it frees up (#1071). */
  setAirtime(usedMs: number, freesAtMs: number | null): void;
  /**
   * The contact's text comes by radio into the active account's direct chat, before its relay copy, as `how` tells (by
   * default over the route the paired radio knows to them, at 9.5 dB). Answers its id.
   */
  receiveByRadio(groupIdHex: string, text: string, how?: FakeArrival): string;
  /** The radio copy of a message MDK has already comes too, after its relay copy (#1081). */
  radioCopyOf(groupIdHex: string, messageIdHex: string, how?: FakeArrival): void;
  /** What the paired radio does when the app sets its settings (#486): takes them, refuses, or says yes and keeps its own. */
  onSettings(answer: "take" | "refuse" | "ignore"): void;
  /** The contacts' radios move to `preset` (EU/UK (Narrow) at first), as their records then say (#487). */
  setContactPreset(preset: Omit<RadioSettingsView, "txPowerDbm">): void;
  /** The radio's channels are these, by index, as set up with another app (#509): MeshCore's Public in slot 0 at first. */
  setChannels(channels: RadioChannelView[]): void;
  /** Someone's radio sends `text` on the paired radio's channel `index`, as MeshCore gives it: `sender` in front (#509). */
  receiveOnChannel(index: number, sender: string | null, text: string): void;
}

/** As `CHANNEL_HISTORY` in core/crates/domain/src/radio/store.rs (#509). */
export const RADIO_CHANNEL_HISTORY = 500;
/** As `MAX_TEXT_BYTES` in core/crates/meshcore/src/meshcore.rs: a channel message holds `Name: ` and its text in these. */
const RADIO_MESSAGE_BYTES = 160;

/** What the radio tells with a received message (#1081): `null` where it tells nothing. */
export interface FakeArrival {
  hops?: number | null;
  snrQuarterDb?: number | null;
}

/** A sent message's radio fields have none of a received one's. */
const noArrival = { receivedAtMs: null, hops: null, snrQuarterDb: null } as const;

/** As `MAX_RADIO_TEXT_BYTES` in core/crates/meshcore/src/format.rs. */
export const RADIO_TEXT_BYTES = 96;

const expected = (radio: FakeRadio) =>
  radio.frequencyKhz === 869_618 && radio.bandwidthHz === 62_500 && radio.spreadingFactor === 8 && radio.codingRate === 8;

/** Who has a radio, in the fake: the first three people on MeshCore, one of them also on Meshtastic. */
const onMeshCore = fakePeople.slice(0, 3).map(({ accountIdHex }) => accountIdHex);
const onMeshtastic = fakePeople.slice(2, 3).map(({ accountIdHex }) => accountIdHex);

export function createFakeRadio(
  subscriptions: FakeSubscriptionState,
  phone: FakePhone | null,
  conversations: FakeConversationState,
  emit: FakeContext["emit"] = () => {},
  computer: DesktopSystem = "macos",
  names: FakeContext["kept"]["names"] = new Map(),
) {
  // A phone pairs over Bluetooth: Android (#1043) and iPhone (#1044); an Android phone also by a USB cable (#1072). A Mac
  // over USB and Bluetooth (#1045); Windows and Linux over USB alone.
  const links: RadioLinkView[] =
    phone?.system === "android" ? ["usb", "bluetooth"] : phone !== null ? ["bluetooth"] : computer === "macos" ? ["usb", "bluetooth"] : ["usb"];
  const pairs = links.length > 0;
  const nearby: [string, Plugged][] = [
    [FAKE_BLUETOOTH_PORT, { description: fakeRadio.name, radio: fakeRadio, signalDbm: -58 }],
    [FAKE_FAR_BLUETOOTH_PORT, { description: fakeFarRadio.name, radio: fakeFarRadio, signalDbm: -84 }],
  ];
  // An Android phone lists only devices with a serial interface (`UsbSerial.kt`): the radio, not a CP2102 bridge.
  const cabled: [string, Plugged][] =
    phone !== null
      ? [[FAKE_PHONE_USB_PORT, { description: "T1000-E", radio: fakeRadio }]]
      : [
          [FAKE_RADIO_PORT, { description: "T1000-E", radio: fakeRadio }],
          [FAKE_OTHER_PORT, { description: "CP2102 USB to UART", radio: null }],
        ];
  /** The user taps Deny in the phone's USB dialog (#1072). */
  let usbDenied = false;
  const ports = new Map<string, Plugged>([
    ...(links.includes("usb") ? cabled : []),
    ...(links.includes("bluetooth") ? nearby : []),
  ]);
  let paired: { port: string; radio: FakeRadio; connected: boolean } | null = null;
  // The radio log (#498), as core/crates/meshcore/src/radio_log.rs keeps it: the last lines, each with its time in UTC, and the
  // lines the back end writes for what the fake does.
  const radioLog: string[] = [];
  const note = (...texts: string[]) => {
    for (const text of texts) radioLog.push(`${new Date().toISOString().replace("T", " ")} ${text}`);
    radioLog.splice(0, Math.max(0, radioLog.length - RADIO_LOG_LINES));
  };
  const noteConnect = (path: string, radio: FakeRadio) => {
    if (linkOf(path) === "bluetooth") {
      const address = path.slice("ble:".length);
      note(
        `connecting to ${address}, asking for an MTU of 512`,
        "bonded already",
        "connected over LE, asking for an MTU of 512",
        "MTU 512 granted (GATT status 0)",
        "services found: MeshCore's companion service",
        "notifications on",
        `connected to ${address}: MTU 512 granted`,
      );
    }
    note(
      "APP_START: SELF_INFO",
      "DEVICE_QUERY: DEVICE_INFO",
      `APP_START: SELF_INFO of ${radio.name}, ${(radio.frequencyKhz / 1000).toFixed(3)} MHz, ${radio.bandwidthHz / 1000} kHz, SF ${radio.spreadingFactor}, CR ${radio.codingRate}, ${radio.txPowerDbm} dBm; firmware ${radio.firmware}, ${radio.model}`,
      "SYNC_NEXT_MESSAGE: NO_MORE_MESSAGES",
    );
  };
  const heard = new Map<string, number>([
    [onMeshCore[1] ?? "", Date.now() - 5 * 60_000],
    [onMeshCore[2] ?? "", Date.now() - 12 * 60_000],
  ]);
  /** The hops of the routes the paired radio knows, by contact, as the design shows them (m-radio). */
  const routes = new Map<string, number>([
    [onMeshCore[1] ?? "", 2],
    [onMeshCore[2] ?? "", 0],
  ]);
  /** The subscriptions, by the account whose they are. */
  const open = new Map<string, string>();
  let internet = true;
  /** Sends that wait for a relay. */
  let waiting: (() => void)[] = [];
  const contactRadios = new Set(onMeshCore);
  /** The chats `chatReach` was asked about, by account, with what it answered last. */
  const asked = new Map<string, Map<string, Reach>>();
  /** What travelled by radio, by account and chat. */
  const travelled = new Map<string, MessageRadio[]>();
  let outcome: "confirmed" | "timedOut" | "awaiting" = "confirmed";
  let airtime: AirtimeView = { usedMs: 0, capMs: HOURLY_AIRTIME_MS, left: true, freesAtMs: null };
  /** The two switches of the settings, by account: "Share my radio address" and "A contact comes within radio range". */
  const switches = new Map<string, { sharing: boolean; inRangeNotices: boolean }>();
  const switchesOf = (accountIdHex: string) => switches.get(accountIdHex) ?? { sharing: true, inRangeNotices: false };

  const send = (accountIdHex: string, change: RadioChange) => {
    const live = new Set(subscriptions.openSubscriptions().map(({ subId }) => subId));
    for (const [subId, owner] of open) {
      if (!live.has(subId)) open.delete(subId);
      else if (owner === accountIdHex) subscriptions.sendUpdate<RadioChange>(subId, change);
    }
  };

  /** As `RadioReach::chat` in core/crates/meshcore/src/reach.rs. */
  function reachOf(accountIdHex: string, groupIdHex: string): ChatReachView {
    if (internet) return { reach: "internet", radioIssue: null };
    const conversation = conversations.of(accountIdHex, groupIdHex);
    const peer = conversation?.row.conversationKind === "direct" ? conversation.presentation.peerId : null;
    if (!peer) return { reach: "unreachable", radioIssue: null };
    if (!paired?.connected) return { reach: "unreachable", radioIssue: "noRadio" };
    if (!contactRadios.has(peer.toLowerCase())) return { reach: "unreachable", radioIssue: "noContactRadio" };
    if (!expected(paired.radio)) return { reach: "unreachable", radioIssue: "otherPreset" };
    return { reach: "radio", radioIssue: null };
  }

  const changed = () => {
    for (const accountIdHex of new Set(open.values())) {
      send(accountIdHex, { kind: "radio" });
      for (const [groupIdHex, before] of asked.get(accountIdHex) ?? []) {
        const reach = reachOf(accountIdHex, groupIdHex);
        if (reach.reach === before) continue;
        asked.get(accountIdHex)?.set(groupIdHex, reach.reach);
        send(accountIdHex, { kind: "reach", groupIdHex, reach });
      }
    }
  };

  const key = (accountIdHex: string, groupIdHex: string) => `${accountIdHex}:${groupIdHex}`;

  function mark(accountIdHex: string, groupIdHex: string, radio: MessageRadio) {
    const list = (travelled.get(key(accountIdHex, groupIdHex)) ?? []).filter((one) => one.messageIdHex !== radio.messageIdHex);
    travelled.set(key(accountIdHex, groupIdHex), [...list, radio]);
    conversations.changeMessage(accountIdHex, groupIdHex, radio.messageIdHex, { radio });
    send(accountIdHex, { kind: "message", groupIdHex, messageIdHex: radio.messageIdHex });
  }

  /**
   * A message MDK took while no relay is reachable, as `RadioPath::route` in core/crates/domain/src/radio/path.rs: a text that fits,
   * without a reply or mentions, goes by radio in a chat reachable by radio; it is published once a relay is back.
   */
  function sentOffline(accountIdHex: string, groupIdHex: string, messageIdHex: string, publish: () => void) {
    waiting.push(publish);
    const message = conversations.of(accountIdHex, groupIdHex)?.messages.find((one) => one.timeline.messageIdHex === messageIdHex);
    if (!message || reachOf(accountIdHex, groupIdHex).reach !== "radio") return;
    const { timeline, references } = message;
    const fits = timeline.kind === 9 && timeline.media.length === 0 && bytes(timeline.plaintext) <= RADIO_TEXT_BYTES;
    if (!fits || timeline.replyToMessageIdHex !== null || references.mentions.length > 0) return;
    const sent = { ...noArrival, messageIdHex, outgoing: true, sentAtMs: timeline.timelineAt * 1000, confirmedAtMs: null };
    mark(accountIdHex, groupIdHex, { ...sent, confirmation: "awaiting" });
    const result = outcome;
    if (result !== "awaiting")
      setTimeout(
        () =>
          mark(accountIdHex, groupIdHex, {
            ...sent,
            confirmation: result,
            confirmedAtMs: result === "confirmed" ? Date.now() : null,
          }),
        0,
      );
  }

  /** As `MessageRadio::from` in core/crates/domain/src/radio/view.rs: a received one, kept now, that came as `how` tells (#1081). */
  function received(groupIdHex: string, messageIdHex: string, how: FakeArrival = {}) {
    const accountIdHex = subscriptions.active()?.accountIdHex ?? "";
    const conversation = conversations.of(accountIdHex, groupIdHex);
    const message = conversation?.messages.find((one) => one.timeline.messageIdHex === messageIdHex);
    const peer = conversation?.presentation.peerId?.toLowerCase() ?? "";
    mark(accountIdHex, groupIdHex, {
      messageIdHex,
      outgoing: false,
      sentAtMs: (message?.timeline.timelineAt ?? 0) * 1000,
      confirmation: null,
      confirmedAtMs: null,
      receivedAtMs: Date.now(),
      // A packet flooded along the route the paired radio knows to the sender, heard at 9.5 dB as the mock radio's.
      hops: how.hops === undefined ? (routes.get(peer) ?? null) : how.hops,
      snrQuarterDb: how.snrQuarterDb === undefined ? 38 : how.snrQuarterDb,
    });
  }

  if (typeof window !== "undefined") {
    window.addEventListener("offline", () => control.setInternet(false));
    window.addEventListener("online", () => control.setInternet(true));
  }

  /** What the paired radio does when the app sets its settings (#486). */
  let settingsAnswer: "take" | "refuse" | "ignore" = "take";
  /** The preset of the contacts' radios (#487). */
  let contactPreset: Omit<RadioSettingsView, "txPowerDbm"> = {
    frequencyKhz: 869_618,
    bandwidthHz: 62_500,
    spreadingFactor: 8,
    codingRate: 8,
  };
  const settingsOf = (radio: FakeRadio): RadioSettingsView => ({
    frequencyKhz: radio.frequencyKhz,
    bandwidthHz: radio.bandwidthHz,
    spreadingFactor: radio.spreadingFactor,
    codingRate: radio.codingRate,
    txPowerDbm: radio.txPowerDbm,
  });

  /** The paired radio's channels (#509): MeshCore's Public in slot 0, as a radio comes. */
  let channels: RadioChannelView[] = [{ index: 0, name: "Public" }];
  /** Each radio's channel messages, by `radio/index`, oldest first, at most `RADIO_CHANNEL_HISTORY`, as the radio store. */
  const channelMessages = new Map<string, RadioChannelMessageView[]>([
    [
      `${fakeRadio.publicKey}/0`,
      [
        {
          channelIndex: 0,
          sender: "Hilltop-Rpt",
          text: "Repeater back up after the storm. Signal check anyone?",
          outgoing: false,
          sentAtMs: Date.now() - 42 * 60_000,
          keptAtMs: Date.now() - 42 * 60_000,
          hops: 1,
          snrQuarterDb: 26,
        },
        {
          channelIndex: 0,
          sender: "Sofie T1000",
          text: "Loud and clear from the harbour 👍",
          outgoing: false,
          sentAtMs: Date.now() - 39 * 60_000,
          keptAtMs: Date.now() - 39 * 60_000,
          hops: 2,
          snrQuarterDb: 14,
        },
      ],
    ],
  ]);
  /** As `RadioStore::add_channel_message`, and the `channelMessage` change of `RadioPath::keep_channel_message`. */
  function keepOnChannel(radio: FakeRadio, message: RadioChannelMessageView) {
    const key = `${radio.publicKey}/${message.channelIndex}`;
    channelMessages.set(key, [...(channelMessages.get(key) ?? []), message].slice(-RADIO_CHANNEL_HISTORY));
    for (const accountIdHex of new Set(open.values()))
      send(accountIdHex, { kind: "channelMessage", radioPublicKey: radio.publicKey, channelIndex: message.channelIndex });
  }

  const control: FakeRadioControl = {
    plug(path, radio = fakeRadio, description) {
      ports.set(path, { description: description ?? (radio ? "T1000-E" : "USB serial"), radio });
      // The paired radio is found again, on its port or another.
      if (paired && !paired.connected && radio?.publicKey === paired.radio.publicKey) {
        paired = { port: path, radio, connected: true };
        noteConnect(path, radio);
        note("reconnected: the paired radio is back");
      }
      changed();
    },
    unplug(path) {
      ports.delete(path);
      if (paired?.port === path) {
        paired = { ...paired, connected: false };
        note(
          linkOf(path) === "bluetooth"
            ? "link lost: the phone says the radio's Bluetooth link ended"
            : "link lost: the radio's cable was pulled",
          "the radio's link ended",
          "the paired radio's link dropped: reconnecting in 1s",
          "the paired radio isn't back yet (it isn't plugged in): reconnecting in 2s",
        );
      }
      changed();
    },
    hear(accountIdHex, agoMs) {
      const contact = accountIdHex.toLowerCase();
      const at = Date.now() - agoMs;
      const before = heard.get(contact);
      // Tests may set an earlier time, to make a contact not heard lately.
      heard.set(contact, at);
      changed();
      // As `RadioPath::hear` in core/crates/domain/src/radio/pairing.rs: once per arrival, only while no relay is reachable.
      const account = subscriptions.active()?.accountIdHex;
      const arrived = before === undefined || at - before >= OUT_OF_RANGE_AFTER_MS;
      if (!account || !paired || !arrived || internet || !switchesOf(account).inRangeNotices) return;
      // As the core on a computer (notify/desktop_follow.rs `contact_in_range`), by the name the account gave them. The
      // fake knows no other name, and does not ask the account's switch for notifications.
      if (phone !== null) return;
      emit("desktopNotificationDue", {
        identifier: `radio-in-range:${account.toLowerCase()}:${contact}`,
        title: { key: "contactInRange", name: names.get(account.toLowerCase())?.get(contact) ?? null },
        body: { key: "sendByRadio" },
      });
    },
    setRoute(accountIdHex, hops) {
      if (hops === null) routes.delete(accountIdHex.toLowerCase());
      else routes.set(accountIdHex.toLowerCase(), hops);
      changed();
    },
    pairNow(path = phone !== null ? FAKE_BLUETOOTH_PORT : links.includes("usb") ? FAKE_RADIO_PORT : FAKE_BLUETOOTH_PORT) {
      const radio = ports.get(path)?.radio;
      if (!radio) throw new Error(`no radio at ${path}`);
      paired = { port: path, radio, connected: true };
      noteConnect(path, radio);
      note("a radio was paired");
      changed();
    },
    setInternet(up) {
      if (internet === up) return;
      internet = up;
      if (up) {
        const sends = waiting;
        waiting = [];
        for (const publish of sends) publish();
      }
      changed();
    },
    setContactRadio(accountIdHex, has) {
      if (has) contactRadios.add(accountIdHex.toLowerCase());
      else contactRadios.delete(accountIdHex.toLowerCase());
      changed();
    },
    setOutcome(next) {
      outcome = next;
    },
    denyUsb(deny) {
      usbDenied = deny;
    },
    setAirtime(usedMs, freesAtMs) {
      // As `RadioPath::airtime_left`: room for the shortest message, whose airtime the fake puts at 1.5 s, roughly.
      airtime = { usedMs, capMs: HOURLY_AIRTIME_MS, left: HOURLY_AIRTIME_MS - usedMs >= 1_500, freesAtMs };
      changed();
    },
    receiveByRadio(groupIdHex, text, how) {
      const messageIdHex = conversations.receiveMessage(groupIdHex, text);
      const accountIdHex = subscriptions.active()?.accountIdHex ?? "";
      // A row of the radio's own: MDK doesn't have it yet. Its time of arrival is the radio's.
      conversations.changeMessage(accountIdHex, groupIdHex, messageIdHex, {
        timeline: { sourceMessageIdHex: null, receivedAt: Math.floor(Date.now() / 1000) },
      });
      received(groupIdHex, messageIdHex, how);
      return messageIdHex;
    },
    radioCopyOf(groupIdHex, messageIdHex, how) {
      received(groupIdHex, messageIdHex, how);
    },
    onSettings(answer) {
      settingsAnswer = answer;
    },
    setContactPreset(preset) {
      contactPreset = { ...preset };
      changed();
    },
    setChannels(next) {
      channels = next.map((channel) => ({ ...channel }));
    },
    receiveOnChannel(index, sender, text) {
      if (!paired?.connected || !channels.some((channel) => channel.index === index)) return;
      const now = Date.now();
      note(`fetched a message on channel ${index}: ${bytes(sender === null ? text : `${sender}: ${text}`)} bytes, SNR 9.5 dB, 0 hops`);
      keepOnChannel(paired.radio, {
        channelIndex: index,
        sender,
        text,
        outgoing: false,
        sentAtMs: Math.floor(now / 1000) * 1000,
        keptAtMs: now,
        hops: 0,
        snrQuarterDb: 38,
      });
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
      link: linkOf(paired.port),
      frequencyKhz: paired.radio.frequencyKhz,
      bandwidthHz: paired.radio.bandwidthHz,
      spreadingFactor: paired.radio.spreadingFactor,
      codingRate: paired.radio.codingRate,
      expectedPreset: expected(paired.radio),
      // As `RadioPath::status`: told when the link opened, so none while the app looks for it; the battery only from the
      // link checks, which run on Bluetooth and not on USB.
      model: paired.connected ? paired.radio.model : null,
      firmware: paired.connected ? paired.radio.firmware : null,
      battery: paired.connected && linkOf(paired.port) === "bluetooth" ? paired.radio.battery : null,
    };

  const problem = (problem: RadioPairingProblem) => fail({ code: "RadioPairing", problem });

  return {
    control,
    canPair: () => pairs,
    state: (accountIdHex: string): RadioState => ({
      radio: view(),
      canPair: pairs,
      pairsBy: links,
      ...switchesOf(accountIdHex),
      airtime,
      transmissions: [],
    }),
    // USB ports by path, then Bluetooth radios the strongest first, as `ComputerPorts::list` and `BluetoothPorts::list`;
    // those of `link` alone when it is given (a Mac lists each on its own, #1045).
    ports: (only: RadioLinkView | null = null): RadioPortView[] =>
      [...ports.entries()]
        .filter(([path]) => links.includes(linkOf(path)) && (only === null || linkOf(path) === only))
        .sort(
          ([a, one], [b, other]) =>
            Number(linkOf(a) === "bluetooth") - Number(linkOf(b) === "bluetooth") ||
            (other.signalDbm ?? 0) - (one.signalDbm ?? 0) ||
            a.localeCompare(b),
        )
        .map(([path, { description, signalDbm }]) => ({
          path,
          description,
          link: linkOf(path),
          signalDbm: signalDbm ?? null,
        })),
    pair(path: string) {
      if (paired?.port === path && paired.connected) return ok(null);
      const plugged = ports.get(path);
      if (!plugged) return problem("portGone");
      if (phone !== null && linkOf(path) === "usb" && usbDenied) return problem("usbRefused");
      if (!plugged.radio) return problem("noAnswer");
      paired = { port: path, radio: plugged.radio, connected: true };
      noteConnect(path, plugged.radio);
      note("a radio was paired");
      changed();
      return ok(null);
    },
    forget() {
      paired = null;
      note("the paired radio was forgotten");
      changed();
      return ok(null);
    },
    /** As `BluetoothPorts::list`: a scan, and what it found. */
    scanned() {
      const found = nearby.filter(([path]) => ports.has(path));
      note(
        "scan started, for 5 s",
        found.length === 0
          ? "scan found no radio"
          : `scan found ${found.length}: ${found
              .map(([path, { description, signalDbm }]) => `${description} (${path.slice("ble:".length)}, ${signalDbm} dBm)`)
              .join(", ")}`,
      );
    },
    /** The lines of the radio log, the newest first. */
    log: (): string[] => [...radioLog].reverse(),
    pairsBy: () => links,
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
              .filter(([contact, at]) => contact !== accountIdHex && at + HEARD_RECENTLY_MS > now)
              .sort(([, a], [, b]) => b - a)
              // As `RadioPath::heard_recently`: no hops while the paired radio is away.
              .map(([accountIdHex, atMs]) => ({
                accountIdHex,
                atMs,
                hops: paired?.connected ? (routes.get(accountIdHex) ?? null) : null,
              }))
          : [],
      };
    },
    /** As `RadioPath::check_settings`: the contacts' radios are on `contactPreset`, EU/UK (Narrow) at first. */
    checkSettings(accountIdHex: string, country: string | null): RadioSettingsCheckView | null {
      if (!paired) return null;
      const contacts = onMeshCore.filter((contact) => contact !== accountIdHex && contactRadios.has(contact));
      return checkSettings(
        settingsOf(paired.radio),
        country,
        contacts.map(() => contactPreset),
      );
    },
    /** As `RadioPath::apply_settings`. */
    applySettings(country: string | null, settings: RadioSettingsView): ApplyOutcomeView {
      if (!paired?.connected) return { kind: "noRadio" };
      if (!mayApply(country, settings)) return { kind: "notAllowed" };
      if (settingsAnswer === "refuse") return { kind: "failed", problem: "refused" };
      if (settingsAnswer === "ignore") return { kind: "notTaken", readBack: settingsOf(paired.radio) };
      paired = { ...paired, radio: { ...paired.radio, ...settings } };
      changed();
      return { kind: "applied", settings: settingsOf(paired.radio) };
    },
    setSwitch(accountIdHex: string, name: "sharing" | "inRangeNotices", on: boolean) {
      const now = switchesOf(accountIdHex);
      if (now[name] === on) return;
      switches.set(accountIdHex, { ...now, [name]: on });
      send(accountIdHex, { kind: "radio" });
    },
    follow: (subId: string, accountIdHex: string) => open.set(subId, accountIdHex),
    internet: () => internet,
    sentOffline,
    reach(accountIdHex: string, groupIdHex: string): ChatReachView {
      const reach = reachOf(accountIdHex, groupIdHex);
      const chats = asked.get(accountIdHex) ?? new Map<string, Reach>();
      chats.set(groupIdHex, reach.reach);
      asked.set(accountIdHex, chats);
      return reach;
    },
    travelled: (accountIdHex: string, groupIdHex: string) => travelled.get(key(accountIdHex, groupIdHex)) ?? [],
    /** As `RadioPath::channels` (#509). */
    channels() {
      if (!paired?.connected) return channelProblem("noRadio");
      return ok(channels.map((channel) => ({ ...channel })));
    },
    /** As `RadioPath::channel_messages`: the paired radio's, also while its link is down. */
    channelMessages: (index: number): RadioChannelMessageView[] =>
      paired ? [...(channelMessages.get(`${paired.radio.publicKey}/${index}`) ?? [])] : [],
    /** As `RadioPath::send_channel`: within the hour's airtime, which the fake puts at 0.6 s a channel message. */
    sendOnChannel(index: number, text: string) {
      if (text.trim() === "") return channelProblem("empty");
      if (text.includes("\0")) return channelProblem("invalidText");
      if (!paired?.connected) return channelProblem("noRadio");
      if (bytes(text) > RADIO_MESSAGE_BYTES - bytes(paired.radio.name) - 2) return channelProblem("tooLong");
      if (!channels.some((channel) => channel.index === index)) return channelProblem("unknownChannel");
      if (HOURLY_AIRTIME_MS - airtime.usedMs < 600) return channelProblem("airtimeUsed");
      const now = Date.now();
      airtime = { ...airtime, usedMs: airtime.usedMs + 600, freesAtMs: airtime.freesAtMs ?? now + 60 * 60_000 };
      note(`SEND_CHANNEL_TXT_MSG to channel ${index}: OK (${bytes(text)} bytes)`);
      const sent: RadioChannelMessageView = {
        channelIndex: index,
        sender: paired.radio.name,
        text,
        outgoing: true,
        sentAtMs: Math.floor(now / 1000) * 1000,
        keptAtMs: now,
        hops: null,
        snrQuarterDb: null,
      };
      keepOnChannel(paired.radio, sent);
      changed();
      return ok(sent);
    },
  };
}

const channelProblem = (problem: RadioChannelProblem) => fail({ code: "RadioChannel", problem });

export type FakeRadioState = ReturnType<typeof createFakeRadio>;

export const radio = ((context: FakeContext) => {
  const { subscriptions } = context;
  const { inScope, inChat } = scopedCommands(context);
  const fake = context.radio;
  const cantPair = () => fail({ code: "RadioPairing", problem: "cantPair" });

  return {
    async radioState(scopeId: string) {
      return inScope<RadioState>(scopeId, false, (accountIdHex) => ok(fake.state(accountIdHex)));
    },
    async setRadioSharing(scopeId: string, sharing: boolean) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        fake.setSwitch(accountIdHex, "sharing", sharing);
        return ok(null);
      });
    },
    async setRadioInRangeNotices(scopeId: string, enabled: boolean) {
      return inScope<null>(scopeId, true, (accountIdHex) => {
        fake.setSwitch(accountIdHex, "inRangeNotices", enabled);
        return ok(null);
      });
    },
    async radioPorts(scopeId: string, link: RadioLinkView | null) {
      return inScope<RadioPortView[]>(scopeId, true, () => {
        if (!fake.canPair()) return cantPair();
        if (link !== "usb" && fake.pairsBy().includes("bluetooth")) fake.scanned();
        return ok(fake.ports(link));
      });
    },
    async pairRadio(scopeId: string, path: string) {
      return inScope<null>(scopeId, true, () => (fake.canPair() ? fake.pair(path) : cantPair()));
    },
    async forgetRadio(scopeId: string) {
      return inScope<null>(scopeId, true, () => (fake.canPair() ? fake.forget() : cantPair()));
    },
    async radioLog(scopeId: string) {
      return inScope<string[]>(scopeId, false, () => ok(fake.log()));
    },
    async radioContacts(scopeId: string) {
      return inScope<RadioContactsView>(scopeId, false, (accountIdHex) => ok(fake.contacts(accountIdHex)));
    },
    async radioSettingsCheck(scopeId: string, country: string | null) {
      return inScope<RadioSettingsCheckView | null>(scopeId, false, (accountIdHex) => ok(fake.checkSettings(accountIdHex, country)));
    },
    async applyRadioSettings(scopeId: string, country: string | null, settings: RadioSettingsView) {
      return inScope<ApplyOutcomeView>(scopeId, true, () => ok(fake.applySettings(country, settings)));
    },
    async chatReach(scopeId: string, groupIdHex: string) {
      return inChat<ChatReachView>(scopeId, groupIdHex, false, (accountIdHex, group) => ok(fake.reach(accountIdHex, group)));
    },
    async radioMessages(scopeId: string, groupIdHex: string) {
      return inChat<MessageRadio[]>(scopeId, groupIdHex, false, (accountIdHex, group) => ok(fake.travelled(accountIdHex, group)));
    },
    async radioChannels(scopeId: string) {
      return inScope<RadioChannelView[]>(scopeId, false, () => fake.channels());
    },
    async radioChannelMessages(scopeId: string, channelIndex: number) {
      return inScope<RadioChannelMessageView[]>(scopeId, false, () => ok(fake.channelMessages(channelIndex)));
    },
    async sendRadioChannelMessage(scopeId: string, channelIndex: number, text: string) {
      return inScope<RadioChannelMessageView>(scopeId, true, () => fake.sendOnChannel(channelIndex, text));
    },
    async openRadioChanges(scopeId: string, channel: ChannelId) {
      const snapshot: RadioChange = { kind: "radio" };
      const opened = subscriptions.openSubscription(scopeId, channel, snapshot, CHANGES_IN_FLIGHT);
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (opened.status === "ok" && accountIdHex !== undefined) fake.follow(opened.data.subId, accountIdHex);
      return opened;
    },
  };
}) satisfies FakeArea;
