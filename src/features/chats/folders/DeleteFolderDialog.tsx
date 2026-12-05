// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/ChatFoldersScreen.kt
// (ChatFolderDeleteDialog: the list and the editor ask the same)
import { useT } from "../../../i18n";
import { ConfirmDialog } from "../../../ui";

export function DeleteFolderDialog({ name, onClose, onConfirm }: { name: string; onClose: () => void; onConfirm: () => void }) {
  const t = useT();
  return (
    <ConfirmDialog
      title={t("folders.delete-title", { name })}
      message={t("folders.delete-detail")}
      action={{ label: t("folders.delete"), destructive: true }}
      onConfirm={onConfirm}
      onClose={onClose}
      data-testid="folder-delete-dialog"
    />
  );
}
