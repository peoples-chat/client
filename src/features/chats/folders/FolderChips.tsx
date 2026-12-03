// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/chats/ChatFolderPills.kt
// (the row: All chats unless Chats is the unfiltered home, the folders, Manage folders; a long press edits) and
// ui/chats/ChatFolderChipModel.kt (chatFolderChipModels: order, hidden while empty unless kept or selected)
// The folders above the chat list. The design draws no folders: the chips are its filter chips.
import { type MouseEvent, useEffect, useRef } from "react";
import { useT } from "../../../i18n";
import { classes, IconButton } from "../../../ui";
import { visibleCount, useChipCounts } from "./counts";
import { type FolderEntry, folderLabel } from "./folders";
import { isUnfilteredHome } from "./model";
import "./folders.css";

export interface Chip {
  /** `null` for All chats. */
  id: string | null;
  label: string;
  unread: number | null;
}

/**
 * The chips, in the folders' order. A folder that holds nothing is left out unless it is kept while empty or it is the
 * one selected; one whose count is not known yet stays. The unchanged Chats default stands for the whole list, so there
 * is no All chats chip while it is there.
 */
export function chipsOf(
  entries: readonly FolderEntry[],
  counts: ReadonlyMap<string, { some: boolean | null; unread: number | null }>,
  selected: string | null | undefined,
  allChats: string,
  label: (entry: FolderEntry) => string,
): { chips: Chip[]; home: string | null } {
  const home = entries.find(({ folder, rule }) => isUnfilteredHome(folder, rule))?.folder.id ?? null;
  const shown = entries.filter(({ folder }) => {
    const some = counts.get(folder.id)?.some;
    const current = folder.id === selected || (selected === null && folder.id === home);
    return some !== false || folder.showWhenEmpty || current;
  });
  const chips: Chip[] = shown.map((entry) => ({
    id: entry.folder.id,
    label: label(entry),
    unread: counts.get(entry.folder.id)?.unread ?? null,
  }));
  return { chips: home === null ? [{ id: null, label: allChats, unread: null }, ...chips] : chips, home };
}

export function FolderChips({
  scopeId,
  entries,
  selected,
  onSelect,
  onEdit,
  onManage,
}: {
  scopeId: string;
  entries: readonly FolderEntry[];
  /** `null`: the whole list; `undefined`: none, while another filter is kept. */
  selected: string | null | undefined;
  onSelect: (folderId: string | null) => void;
  onEdit: (folderId: string) => void;
  onManage: () => void;
}) {
  const t = useT();
  const counts = useChipCounts(
    scopeId,
    entries.map(({ folder, query }) => ({ id: folder.id, query })),
  );
  const { chips, home } = chipsOf(entries, counts, selected, t("folders.all-chats"), ({ folder }) => folderLabel(folder, t));
  const row = useRef<HTMLDivElement>(null);
  const current = selected === null ? (home ?? null) : selected;

  // The selected chip is scrolled into the row when it is out of it.
  const currentIndex = chips.findIndex((chip) => chip.id === current);
  useEffect(() => {
    const chip = row.current?.querySelectorAll<HTMLElement>("[aria-pressed]")[currentIndex];
    chip?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [currentIndex]);

  return (
    <div className="folder-chips-row">
      <div ref={row} role="group" aria-label={t("folders.chips")} className="folder-chips" data-testid="folder-chips">
        {chips.map((chip) => {
          const count = visibleCount(chip.unread);
          const pressed = selected !== undefined && chip.id === current;
          const onContextMenu = (event: MouseEvent) => {
            if (chip.id === null) return;
            event.preventDefault();
            onEdit(chip.id);
          };
          return (
            <button
              key={chip.id ?? "all"}
              type="button"
              aria-pressed={pressed}
              aria-label={
                chip.unread ? t("folders.chip-label", { label: chip.label, count: chip.unread }) : chip.label
              }
              data-testid={chip.id === null ? "folder-chip-all" : `folder-chip-${chip.id}`}
              onClick={() => onSelect(chip.id === home ? null : chip.id)}
              onContextMenu={onContextMenu}
            >
              <span className={classes("folder-chip", pressed && "folder-chip-selected")}>
                <span className="folder-chip-label">{chip.label}</span>
                {count !== null && (
                  <span className="folder-chip-count" aria-hidden="true">
                    {count}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <IconButton icon="folder" size={20} label={t("folders.manage")} data-testid="manage-folders" onClick={onManage} />
    </div>
  );
}
