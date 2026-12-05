// SPDX-License-Identifier: AGPL-3.0-only
// An empty folder on the chat list. A default with its own rule says what the old filter said
// (whitenoise-ios/whitenoise-ios/Chats/ChatsListView.swift's empty filters); any other folder says it is empty.
import { useT } from "../../../i18n";
import { EmptyState, type IconName } from "../../../ui";
import type { FolderEntry } from "./folders";
import { defaultRuleFor, sameRule, type SystemFolderKind } from "./model";

const defaults: Partial<Record<SystemFolderKind, { icon: IconName; hint: boolean }>> = {
  unread: { icon: "message", hint: true },
  groups: { icon: "users", hint: false },
  archived: { icon: "archive", hint: true },
};

export function FolderEmpty({ entry }: { entry: FolderEntry }) {
  const t = useT();
  const kind = entry.folder.systemKind;
  const known = kind !== null && sameRule(entry.rule, defaultRuleFor(kind)) ? defaults[kind] : undefined;
  return (
    <div className="chat-empty" data-testid="folder-empty">
      {known && kind !== "chats" && kind !== null ? (
        <EmptyState icon={known.icon} title={t(`chats.empty-${kind}`)}>
          {known.hint && kind !== "groups" && t(`chats.empty-${kind}-hint`)}
        </EmptyState>
      ) : (
        <EmptyState icon="folder" title={t("folders.empty")}>
          {t("folders.empty-hint")}
        </EmptyState>
      )}
    </div>
  );
}
