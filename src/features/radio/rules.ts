// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from the earlier peoples.chat client (origin/main): src/core/radio.ts (presetText) and
// src/screens/RadioSettings.tsx (connectionText, MeshRow). Brian allowed taking the radio code from main (2026-12-03).
// White Noise has no radio.
// What the Radio settings say about the radio and the contacts, without React.
import type { RadioContactsView, RadioView } from "../../backend/backend";
import type { MessageKey, Translate } from "../../i18n";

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
