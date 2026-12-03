// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/ChatFoldersScreen.kt
// (chatFolderDisplayName) and ui/chats/ChatFolderHandoffState.kt (a chip's long press opens the editor in the settings)
// What the chat list and the settings share about folders.
import type { Translate } from "../../../i18n";
import type { ChatFolder, ChatFolderRule, FolderState } from "./model";
import { type FolderQuery, folderQuery } from "./query";

/** Its own name, or the label of the default it was seeded from. */
export function folderLabel(folder: Pick<ChatFolder, "name" | "systemKind">, t: Translate): string {
  if (folder.name.trim() !== "" || folder.systemKind === null) return folder.name;
  return t(`folders.kind-${folder.systemKind}`);
}

export interface FolderEntry {
  folder: ChatFolder;
  rule: ChatFolderRule | undefined;
  query: FolderQuery;
}

/** Every folder in order, with the query MDK answers for it. */
export const folderEntries = (state: FolderState): FolderEntry[] =>
  state.folders.map((folder) => {
    const rule = state.rules[folder.id];
    return { folder, rule, query: folderQuery(rule, state.membership[folder.id] ?? []) };
  });

/** The folder the settings should open, asked for from the chat list. */
let requestedEditor: string | null = null;

export function requestFolderEditor(folderId: string) {
  requestedEditor = folderId;
}

/** Once: the request is gone after it is read. */
export function takeFolderEditorRequest(): string | null {
  const id = requestedEditor;
  requestedEditor = null;
  return id;
}
