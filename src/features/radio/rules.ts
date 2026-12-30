// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/core/radio.ts (presetText) and
// src/screens/RadioSettings.tsx (connectionText, MeshRow). Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
// What the Radio settings say about the radio and the contacts, without React.
import type {
  AirtimeView,
  PhoneSystem,
  RadioContactsView,
  RadioLinkView,
  RadioView,
  TimelineMessageRecord,
} from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";
import { kindOf } from "../media/rules";

/** The longest text that goes by radio, in UTF-8 bytes: `MAX_RADIO_TEXT_BYTES` in core/crates/meshcore/src/format.rs. */
export const RADIO_TEXT_BYTES = 96;

const encoder = new TextEncoder();

/** The size of `text` as the radio counts it (the earlier client's radioBytes): the UTF-8 bytes of the text, trimmed. */
export const radioBytes = (text: string): number => encoder.encode(text.trim()).length;

/**
 * A Heard recently row's second line (m-radio, #1070): when, then the route the paired radio knows to the contact's radio,
 * "5 minutes ago, 2 hops" or "12 minutes ago, direct"; just when without a route (`null`), when messages flood.
 */
export function heardText(when: string, hops: number | null, t: Translate): string {
  if (hops === null) return when;
  return hops === 0 ? t("radio.heard-direct", { when }) : t("radio.heard-hops", { when, count: hops });
}

/** What a message of media that waits for the internet says (m-chat-radio: "Photo waits for internet"). */
export function waitingKey(media: TimelineMessageRecord["media"]): MessageKey {
  const [first] = media;
  if (media.length !== 1 || first?.type !== "accepted") return "radio.waits-file";
  switch (kindOf(first.reference.mediaType, first.reference.fileName)) {
    case "image":
      return "radio.waits-photo";
    case "video":
      return "radio.waits-video";
    case "audio":
      return "radio.waits-voice";
    default:
      return "radio.waits-file";
  }
}

/** A radio's preset as the Radio settings show it: "EU/UK (Narrow)" for the one the app expects, else its settings. */
export function presetText(radio: RadioView, t: Translate): string {
  if (radio.expectedPreset) return t("radio.preset-expected");
  return t("radio.preset-other", {
    frequency: String(radio.frequencyKhz / 1000),
    bandwidth: String(radio.bandwidthHz / 1000),
    spreadingFactor: String(radio.spreadingFactor),
    codingRate: String(radio.codingRate),
  });
}

/** How the radio is connected, as the design says it: "Connected by USB", "Connected by Bluetooth" (m-radio). */
export function connectionKey(radio: RadioView): MessageKey {
  const bluetooth = radio.link === "bluetooth";
  switch (radio.connection) {
    case "connected":
      if (bluetooth) return "radio.connected-bluetooth";
      return radio.port ? "radio.connected-usb" : "radio.connected";
    case "connecting":
      return bluetooth ? "radio.connecting-bluetooth" : "radio.connecting";
    case "disconnected":
      return "radio.disconnected";
  }
}

/** Seconds of airtime, from milliseconds, with at most one decimal: "1.2", "36". */
export const airtimeSeconds = (ms: number, locale: string): string =>
  new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(Math.round(ms / 100) / 10);

/** This radio's battery line (#1071): "92% (3.86 V)"; over USB, where the link isn't checked, it says so. */
export function batteryText(radio: RadioView, locale: string, t: Translate): string {
  if (radio.battery) {
    const volts = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
      radio.battery.millivolts / 1000,
    );
    return t("radio.battery-value", { percent: String(radio.battery.percent), volts });
  }
  return t(radio.link === "usb" && radio.connected ? "radio.battery-usb" : "radio.not-known");
}

/**
 * The hour's airtime as This radio shows it: used and cap in seconds, how full in per cent, and when the oldest of what
 * was used frees up, while any is used.
 */
export function airtimeRows(
  airtime: AirtimeView,
  locale: string,
): { used: string; cap: string; percent: number; freesAt: string | null } {
  const percent = airtime.capMs === 0 ? 100 : Math.min(100, Math.round((100 * airtime.usedMs) / airtime.capMs));
  const freesAt =
    airtime.usedMs > 0 && airtime.freesAtMs !== null && airtime.freesAtMs !== undefined
      ? new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(Number(airtime.freesAtMs))
      : null;
  return { used: airtimeSeconds(airtime.usedMs, locale), cap: airtimeSeconds(airtime.capMs, locale), percent, freesAt };
}

/** How strongly a Bluetooth scan heard a radio, in words: strong from −70 dBm, fair from −85 dBm, else weak. */
export function signalKey(signalDbm: number): MessageKey {
  if (signalDbm >= -70) return "radio.signal-strong";
  if (signalDbm >= -85) return "radio.signal-fair";
  return "radio.signal-weak";
}

/**
 * The lists Pair a radio shows, in their order: the radios nearby first (m-radio-pair), then the USB ports. A Mac shows
 * both at once (`mac`, #1045). An Android phone pairs by both too (#1072), but shows one: Nearby, with "Connect with a
 * USB cable instead" (`cableInstead`), or the USB port.
 */
export function pairingLinks(
  pairsBy: readonly RadioLinkView[],
  phone: PhoneSystem | null = null,
): { links: RadioLinkView[]; mac: boolean; cableInstead: boolean } {
  const links = (["bluetooth", "usb"] as const).filter((link) => pairsBy.includes(link));
  const both = links.length === 2;
  return { links, mac: both && phone === null, cableInstead: both && phone !== null };
}

/** Windows and Linux pair over USB alone: the Radio settings say so (#1045). */
export const pairsByUsbOnly = (pairsBy: readonly RadioLinkView[]): boolean => pairsBy.length === 1 && pairsBy[0] === "usb";

/** What a radio a Bluetooth scan found says under its name: "MeshCore, Bluetooth, strong signal". */
export function nearbySubtitle(signalDbm: number | null | undefined, t: Translate): string {
  if (signalDbm === null || signalDbm === undefined) return t("radio.nearby-kind");
  return t("radio.nearby-subtitle", { signal: t(signalKey(signalDbm)) });
}

export interface MeshRow {
  /** `meshcore`, `meshtastic`, or `several` for the contacts on more than one. */
  mesh: string;
  label: MessageKey;
  count: number;
  /** Of all contacts, 0 to 100. */
  percent: number;
}

const meshLabels: Record<string, MessageKey> = {
  meshcore: "radio.meshcore",
  meshtastic: "radio.meshtastic",
};

/** "Your contacts by mesh": a row per mesh the back end counts, then "Both" when anybody is on more than one. */
export function meshRows(contacts: RadioContactsView): MeshRow[] {
  const total = contacts.directContacts;
  const percent = (count: number) => (total === 0 ? 0 : Math.min(100, Math.round((100 * count) / total)));
  const rows: MeshRow[] = contacts.byMesh.flatMap(({ mesh, contacts: count }) => {
    const label = meshLabels[mesh];
    return label ? [{ mesh, label, count, percent: percent(count) }] : [];
  });
  if (contacts.onSeveralMeshes > 0) {
    rows.push({
      mesh: "several",
      label: "radio.several-meshes",
      count: contacts.onSeveralMeshes,
      percent: percent(contacts.onSeveralMeshes),
    });
  }
  return rows;
}

/** "What your contacts use" on the pairing page: nothing to say while nobody has a radio. */
export function contactsUse(contacts: RadioContactsView): { meshcore: number; meshtastic: number; expected: boolean } | null {
  const count = (mesh: string) => contacts.byMesh.find((row) => row.mesh === mesh)?.contacts ?? 0;
  const meshcore = count("meshcore");
  const meshtastic = count("meshtastic");
  if (meshcore + meshtastic === 0) return null;
  // "Most": more than half of those on MeshCore.
  return { meshcore, meshtastic, expected: meshcore > 0 && contacts.onExpectedPreset * 2 > meshcore };
}
