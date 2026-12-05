// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Features/Devices/ImportedHistoryViews.swift
// (ImportedHistoryDivider, ChatHistoryReceivingNotice)
// History another of the account's devices brought: the rule over the first live message after it, and while it comes, a
// note above the conversation. For the conversation to place.
import type { ChatHistoryImportState, LinkedDevice, TimelineMessageRecord } from "../../backend/backend";
import { type Translate, useT } from "../../i18n";
import { Spinner } from "../../ui";
import { deviceName } from "./presentation";
import { useWantDeviceLinks } from "./useDeviceLinks";
import "./devices.css";

/** What a message says of where it came from. */
export type ImportedRow = Partial<Pick<TimelineMessageRecord, "historyImportProvenance" | "importedFrom">>;

export type ImportSource = { type: "backup" } | { type: "device"; slotIdHex: string; label: string };

function sourceOf(row: ImportedRow): ImportSource | null {
  const provenance = row.historyImportProvenance;
  if (provenance?.type === "backup") return { type: "backup" };
  if (provenance?.type === "device" || row.importedFrom) {
    const slotIdHex = row.importedFrom?.deviceSlotIdHex ?? (provenance?.type === "device" ? provenance.deviceSlotIdHex : "");
    return { type: "device", slotIdHex, label: row.importedFrom?.deviceLabel ?? "" };
  }
  return null;
}

/**
 * Where the rule goes, in rows from the oldest: the index of the first live message after imported ones, with where those
 * came from. Null while no live message follows them.
 */
export function importBoundary(rows: readonly ImportedRow[]): { index: number; source: ImportSource } | null {
  let source: ImportSource | null = null;
  for (const [index, row] of rows.entries()) {
    const imported = sourceOf(row);
    if (imported) source = imported;
    else if (source) return { index, source };
  }
  return null;
}

/** "Messages above came from iPhone": the device's name now, else the one it had, else "another device". */
export function dividerText(source: ImportSource, devices: readonly LinkedDevice[], t: Translate): string {
  if (source.type === "backup") return t("devices.from-backup");
  const device = devices.find(({ slotIdHex }) => slotIdHex === source.slotIdHex);
  const name = device ? deviceName(device, t) : source.label.trim();
  return t("devices.from-device", { name: name === "" ? t("devices.another-device") : name });
}

export function ImportedHistoryDivider({ source }: { source: ImportSource }) {
  const t = useT();
  const { state } = useWantDeviceLinks();
  return (
    <div className="imported-divider" role="separator" data-testid="imported-divider">
      <span className="imported-divider-text">{dividerText(source, state.devices ?? [], t)}</span>
    </div>
  );
}

export function receivingText(state: ChatHistoryImportState | undefined, t: Translate): string | null {
  if (state?.type !== "receiving") return null;
  return t(state.retrying ? "devices.receiving-history-retrying" : "devices.receiving-history");
}

/** Progress, not a warning: another device sends this chat's earlier messages. Gone once they came; not dismissed. */
export function ChatHistoryReceivingNotice({ groupIdHex }: { groupIdHex: string }) {
  const t = useT();
  const { state } = useWantDeviceLinks();
  const text = receivingText(state.historyImports[groupIdHex], t);
  if (text === null) return null;
  return (
    <p className="receiving-history" role="status" data-testid="receiving-history">
      <Spinner size={16} />
      <span>{text}</span>
    </p>
  );
}
