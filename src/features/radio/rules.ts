// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/core/radio.ts (presetText) and
// src/screens/RadioSettings.tsx (connectionText, MeshRow). Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
// What the Radio settings say about the radio and the contacts, without React.
import type { RadioContactsView, RadioView, TimelineMessageRecord } from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";
import { kindOf } from "../media/rules";

/** The longest text that goes by radio, in UTF-8 bytes: `MAX_RADIO_TEXT_BYTES` in src-tauri/src/radio/format.rs. */
export const RADIO_TEXT_BYTES = 96;

const encoder = new TextEncoder();

/** The size of `text` as the radio counts it (the earlier client's radioBytes): the UTF-8 bytes of the text, trimmed. */
export const radioBytes = (text: string): number => encoder.encode(text.trim()).length;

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

/** How the radio is connected, as the design says it: "Connected by USB". */
export function connectionKey(radio: RadioView): MessageKey {
  switch (radio.connection) {
    case "connected":
      return radio.port ? "radio.connected-usb" : "radio.connected";
    case "connecting":
      return "radio.connecting";
    case "disconnected":
      return "radio.disconnected";
  }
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
