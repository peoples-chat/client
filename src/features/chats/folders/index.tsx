// SPDX-License-Identifier: AGPL-3.0-only
// What the rest of the app uses of the chat folders: the chips on the chat list, the settings page, and forgetting an
// account's folders when it leaves (ChatFolderPreferences.clearAllForAccount).
import { useMemo } from "react";
import { useApp } from "../../../app/context";
import type { ChatScope } from "../useChats";
import { FolderChips } from "./FolderChips";
import { type FolderEntry, folderEntries, requestFolderEditor } from "./folders";
import { folderStore, useFolderState } from "./store";

export { FolderEmpty } from "./FolderEmpty";
export { FoldersPage } from "./FoldersPage";
export type { FolderEntry };

/** The settings page's id. */
export const foldersPageId = "folders";

/** The account's folders in order, each with its query. */
export function useChatFolders(accountIdHex: string): FolderEntry[] {
  const state = useFolderState(accountIdHex);
  return useMemo(() => folderEntries(state), [state]);
}

/** The chips; Manage folders and a chip's long press open the settings' Folders. */
export function ChatFolders({
  scope,
  entries,
  selected,
  onSelect,
}: {
  scope: ChatScope;
  entries: readonly FolderEntry[];
  selected: string | null | undefined;
  onSelect: (folderId: string | null) => void;
}) {
  const { navigation } = useApp();
  const open = () => {
    navigation.showSection("settings");
    navigation.select(foldersPageId);
  };
  return (
    <FolderChips
      scopeId={scope.scopeId}
      entries={entries}
      selected={selected}
      onSelect={onSelect}
      onEdit={(folderId) => {
        requestFolderEditor(folderId);
        open();
      }}
      onManage={open}
    />
  );
}

/** The account left the device. */
export function forgetFolders(accountIdHex: string) {
  folderStore.clear(accountIdHex);
}
