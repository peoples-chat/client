// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/ChatFoldersScreen.kt
// (ChatFoldersContent, FolderManageRow, ChatFolderRestoreDefaults, ChatFolderDeleteDialog)
// Folders in the settings: each folder with its chat count and an actions menu (Edit, Move Up, Move Down, Delete), New
// Folder, and Restore Default Folders while a default is missing. The editor takes the page's place. The design draws no
// such page: it is made of the settings' rows.
import { useState } from "react";
import { useT } from "../../../i18n";
import { EmptyState, ListRow, Menu, type MenuItem } from "../../../ui";
import { Footer } from "../../settings/system/Subpage";
import { Scoped } from "../../settings/system/Scoped";
import type { ChatScope } from "../useChats";
import { useTotals } from "./counts";
import { DeleteFolderDialog } from "./DeleteFolderDialog";
import { FolderEditor } from "./FolderEditor";
import { folderEntries, folderLabel, takeFolderEditorRequest } from "./folders";
import { missingDefaults } from "./model";
import { type FolderStore, folderStore, useFolderState } from "./store";
import "./folders.css";

export function FoldersPage() {
  return <Scoped>{(scope) => <Folders scope={scope} />}</Scoped>;
}

/** `null` is a new folder. */
type Editing = { folderId: string | null } | null;

export function Folders({ scope, store = folderStore }: { scope: ChatScope; store?: FolderStore }) {
  const t = useT();
  const account = scope.accountIdHex;
  const state = useFolderState(account, store);
  const [editing, setEditing] = useState<Editing>(() => {
    const requested = takeFolderEditorRequest();
    return requested === null ? null : { folderId: requested };
  });
  const [deleting, setDeleting] = useState<string | null>(null);
  const entries = folderEntries(state);
  const totalOf = useTotals(
    scope.scopeId,
    entries.map(({ folder, query }) => ({ id: folder.id, query: query.chats })),
  );

  if (editing) {
    return (
      <FolderEditor
        scope={scope}
        store={store}
        folderId={editing.folderId}
        onClose={() => setEditing(null)}
      />
    );
  }

  const target = state.folders.find((folder) => folder.id === deleting);
  const canRestore = missingDefaults(state.folders).length > 0;

  return (
    <div className="system-page folders-page" data-testid="folders">
      <ListRow
        icon="plus"
        iconTone="accent"
        label={t("folders.new-title")}
        data-testid="folder-new"
        onClick={() => setEditing({ folderId: null })}
      />
      {entries.length === 0 ? (
        <div className="folders-empty" data-testid="folders-empty">
          <EmptyState icon="folder" title={t("folders.none")}>
            {t("folders.none-detail")}
          </EmptyState>
        </div>
      ) : (
        <ul className="folders-list" aria-label={t("folders.title")}>
          {entries.map(({ folder }, index) => {
            const name = folderLabel(folder, t);
            const total = totalOf(folder.id);
            const count = total.status === "ready" ? t("folders.chat-count", { count: total.count }) : null;
            const subtitle = [count, folder.description.trim() || null].filter(Boolean).join(" · ");
            const items: MenuItem<"edit" | "up" | "down" | "delete">[] = [
              { id: "edit", label: t("folders.edit"), icon: "pencil" },
              ...(index > 0 ? [{ id: "up" as const, label: t("folders.move-up") }] : []),
              ...(index < entries.length - 1 ? [{ id: "down" as const, label: t("folders.move-down") }] : []),
              { id: "delete", label: t("folders.delete"), icon: "trash", danger: true },
            ];
            return (
              <li key={folder.id} className="folder-row" data-testid={`folder-row-${folder.id}`}>
                <ListRow
                  icon="folder"
                  label={name}
                  subtitle={subtitle || undefined}
                  data-testid={`folder-open-${folder.id}`}
                  onClick={() => setEditing({ folderId: folder.id })}
                />
                <Menu
                  label={t("folders.actions", { name })}
                  items={items}
                  data-testid={`folder-menu-${folder.id}`}
                  onSelect={(action) => {
                    if (action === "edit") setEditing({ folderId: folder.id });
                    else if (action === "up") store.move(account, folder.id, -1);
                    else if (action === "down") store.move(account, folder.id, 1);
                    else setDeleting(folder.id);
                  }}
                />
              </li>
            );
          })}
        </ul>
      )}
      <ListRow
        icon="clock"
        label={t("folders.restore")}
        disabled={!canRestore}
        data-testid="folder-restore"
        onClick={() => store.restoreDefaults(account)}
      />
      <Footer>{t("folders.restore-hint")}</Footer>
      {target && (
        <DeleteFolderDialog
          name={folderLabel(target, t)}
          onClose={() => setDeleting(null)}
          onConfirm={() => store.delete(account, target.id)}
        />
      )}
    </div>
  );
}
