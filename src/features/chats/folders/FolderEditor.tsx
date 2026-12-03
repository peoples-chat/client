// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/ChatFolderEditScreen.kt
// (ChatFolderEditSession: the draft, autosave of an existing folder, Save and the discard question of a new one, Delete;
// ChatFolderEditContent: its rows in its order) and ui/settings/LegacyFolderRuleControls.kt (the keyword and the switches)
// One folder's editor. A new folder is kept only on Save, and Back asks before throwing a changed one away. An existing
// folder saves each change as it is made; a blank name keeps the last saved one.
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ChatListViewQuery, PresentedChatRow } from "../../../backend/backend";
import { useT } from "../../../i18n";
import {
  Button,
  CheckboxRow,
  ConfirmDialog,
  ErrorState,
  ListRow,
  LoadingState,
  SectionHeading,
  Sheet,
  SwitchRow,
  TextField,
} from "../../../ui";
import { Footer, Subpage } from "../../settings/system/Subpage";
import { ChatAvatar } from "../ChatRow";
import { titleOf } from "../preview";
import { useChatWindow, type ChatScope } from "../useChats";
import { useTotals } from "./counts";
import { DeleteFolderDialog } from "./DeleteFolderDialog";
import { folderLabel } from "./folders";
import { type ChatFolderRule, emptyRule } from "./model";
import { folderQuery } from "./query";
import { type FolderStore, useFolderState } from "./store";

interface Draft {
  name: string;
  description: string;
  chatIds: readonly string[];
  rule: ChatFolderRule;
  showWhenEmpty: boolean;
}

const sameDraft = (a: Draft, b: Draft) => JSON.stringify(a) === JSON.stringify(b);

type Picker = "chats" | "preview" | null;

export function FolderEditor({
  scope,
  store,
  folderId,
  onClose,
}: {
  scope: ChatScope;
  store: FolderStore;
  /** `null` for a new folder. */
  folderId: string | null;
  onClose: () => void;
}) {
  const t = useT();
  const account = scope.accountIdHex;
  const state = useFolderState(account, store);
  const existing = folderId === null ? undefined : state.folders.find((folder) => folder.id === folderId);
  const missing = folderId !== null && !existing;

  // What the editor opened with: an un-renamed default shows its label, so editing it asks for no name.
  const [initial] = useState<Draft>(() => ({
    name: existing ? folderLabel(existing, t) : "",
    description: existing?.description ?? "",
    chatIds: folderId === null ? [] : (state.membership[folderId] ?? []),
    rule: (folderId === null ? undefined : state.rules[folderId]) ?? emptyRule,
    showWhenEmpty: existing?.showWhenEmpty ?? false,
  }));
  const [draft, setDraft] = useState<Draft>(initial);
  const lastSaved = useRef(initial);
  const [failed, setFailed] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const [picker, setPicker] = useState<Picker>(null);
  const [describing, setDescribing] = useState(false);
  const description = useRef<HTMLDivElement>(null);
  // The button that revealed the field is gone: the focus goes into the field.
  useEffect(() => {
    if (describing) description.current?.querySelector<HTMLElement>("textarea, input")?.focus();
  }, [describing]);
  const isNew = folderId === null;
  const dirty = !sameDraft(draft, initial);

  const change = (part: Partial<Draft>) => setDraft((before) => ({ ...before, ...part }));
  const changeRule = (part: Partial<ChatFolderRule>) => setDraft((before) => ({ ...before, rule: { ...before.rule, ...part } }));

  // An existing folder saves each change. A blank name keeps the stored one; an untouched default's label is no rename.
  useEffect(() => {
    if (folderId === null || missing || sameDraft(draft, lastSaved.current)) return;
    const trimmed = draft.name.trim();
    const renamed = (existing?.name ?? "") !== "" || trimmed !== initial.name;
    const saved = store.commit(account, folderId, { ...draft, name: renamed && trimmed !== "" ? trimmed : null });
    setFailed(saved === null);
    if (saved) lastSaved.current = draft;
  }, [draft, folderId, missing, existing?.name, initial.name, store, account]);

  const save = () => {
    if (!isNew || draft.name.trim() === "") return;
    const saved = store.commit(account, null, draft);
    if (saved) onClose();
    else setFailed(true);
  };

  const back = () => {
    if (isNew && dirty) setDiscarding(true);
    else onClose();
  };

  const remove = () => {
    if (folderId !== null && store.delete(account, folderId)) onClose();
    else setDeleteFailed(true);
  };

  const query = folderQuery(draft.rule, draft.chatIds);
  const preview = useTotals(scope.scopeId, [{ id: "preview", query: query.chats }])("preview");

  const error = missing
    ? t("folders.unavailable")
    : deleteFailed
      ? t("folders.delete-failed")
      : failed
        ? t("folders.save-failed")
        : !isNew && draft.name.trim() === ""
          ? t("folders.name-required")
          : undefined;

  const { rule } = draft;
  const switches: { key: keyof ChatFolderRule; label: string; icon: Parameters<typeof SwitchRow>[0]["icon"] }[] = [
    { key: "unreadOnly", label: t("folders.unread-only"), icon: "message" },
    { key: "unreadMentionsOnly", label: t("folders.mentions-only"), icon: "bell" },
    { key: "pinnedOnly", label: t("folders.pinned-only"), icon: "pin" },
    { key: "groupsOnly", label: t("folders.groups-only"), icon: "users" },
    { key: "directChatsOnly", label: t("folders.direct-only"), icon: "user" },
    { key: "archivedOnly", label: t("folders.archived-only"), icon: "archive" },
    { key: "includeMuted", label: t("folders.include-muted"), icon: "bell-off" },
  ];

  return (
    <Subpage title={isNew ? t("folders.new-title") : t("folders.edit")} onBack={back} data-testid="folder-editor">
      <div className="system-page folder-editor">
        <div className="folder-field">
          <TextField
            label={t("folders.name")}
            value={draft.name}
            onChange={(name) => change({ name })}
            error={error}
            disabled={missing}
            autoCapitalize="sentences"
            data-testid="folder-name"
          />
        </div>
        <SwitchRow
          icon="message"
          label={t("folders.all-active")}
          checked={rule.includeAll}
          disabled={missing}
          onChange={(includeAll) => changeRule({ includeAll })}
          data-testid="folder-include-all"
        />
        <ListRow
          icon="tick"
          label={t("folders.included-chats")}
          value={String(draft.chatIds.length)}
          chevron
          disabled={missing}
          data-testid="folder-included-chats"
          onClick={() => setPicker("chats")}
        />
        <Footer>{t("folders.manual-hint")}</Footer>

        <section aria-labelledby="folder-rules">
          <SectionHeading id="folder-rules">{t("folders.rules")}</SectionHeading>
          <div className="folder-field">
            <TextField
              label={t("folders.keyword")}
              value={rule.keyword ?? ""}
              onChange={(keyword) => changeRule({ keyword })}
              helper={t("folders.keyword-hint")}
              disabled={missing}
              data-testid="folder-keyword"
            />
          </div>
          {switches.map(({ key, label, icon }) => (
            <SwitchRow
              key={key}
              icon={icon}
              label={label}
              checked={rule[key] === true}
              disabled={missing}
              onChange={(on) => {
                // Groups only and Direct chats only rule each other out.
                if (key === "groupsOnly") changeRule({ groupsOnly: on, ...(on && { directChatsOnly: false }) });
                else if (key === "directChatsOnly") changeRule({ directChatsOnly: on, ...(on && { groupsOnly: false }) });
                else changeRule({ [key]: on });
              }}
              data-testid={`folder-rule-${key}`}
            />
          ))}
          <Footer>{t("folders.rule-hint")}</Footer>
        </section>

        <section aria-labelledby="folder-preview">
          <SectionHeading id="folder-preview">{t("folders.preview")}</SectionHeading>
          <ListRow
            icon="eye"
            label={t("folders.preview")}
            subtitle={preview.status === "ready" ? t("folders.chat-count", { count: preview.count }) : undefined}
            chevron
            data-testid="folder-preview"
            onClick={() => setPicker("preview")}
          />
        </section>

        {/* Revealed only when it is wanted; a description that is there stays shown (folderDescription). */}
        {describing || draft.description !== "" ? (
          <div className="folder-field" ref={description}>
            <TextField
              label={t("folders.description")}
              value={draft.description}
              onChange={(description) => change({ description })}
              lines={[2, 4]}
              disabled={missing}
              data-testid="folder-description"
            />
          </div>
        ) : (
          <ListRow
            icon="plus"
            iconTone="accent"
            label={t("folders.add-description")}
            disabled={missing}
            data-testid="folder-add-description"
            onClick={() => setDescribing(true)}
          />
        )}
        <SwitchRow
          icon="folder"
          label={t("folders.show-when-empty")}
          checked={draft.showWhenEmpty}
          disabled={missing}
          onChange={(showWhenEmpty) => change({ showWhenEmpty })}
          data-testid="folder-show-when-empty"
        />

        {isNew ? (
          <div className="folder-actions">
            <Button disabled={draft.name.trim() === ""} data-testid="folder-save" onClick={save}>
              {t("folders.save")}
            </Button>
          </div>
        ) : (
          <div className="folder-delete">
            <ListRow
              icon="trash"
              danger
              label={t("folders.delete-action")}
              disabled={missing}
              data-testid="folder-delete"
              onClick={() => setDeleting(true)}
            />
          </div>
        )}
      </div>

      {picker === "chats" && (
        <ChoosePicker
          scope={scope}
          chosen={draft.chatIds}
          onToggle={(id) =>
            change({
              chatIds: draft.chatIds.includes(id) ? draft.chatIds.filter((each) => each !== id) : [...draft.chatIds, id],
            })
          }
          onClose={() => setPicker(null)}
        />
      )}
      {picker === "preview" && <Preview scope={scope} query={query.chats} onClose={() => setPicker(null)} />}
      {deleting && existing && (
        <DeleteFolderDialog name={folderLabel(existing, t)} onClose={() => setDeleting(false)} onConfirm={remove} />
      )}
      {discarding && (
        <ConfirmDialog
          title={t("folders.discard-title")}
          message={t("folders.discard-detail")}
          action={{ label: t("folders.discard"), destructive: true }}
          cancelLabel={t("folders.keep-editing")}
          onConfirm={onClose}
          onClose={() => setDiscarding(false)}
          data-testid="folder-discard-dialog"
        />
      )}
    </Subpage>
  );
}

/** One view's chats, as many as were read, with Show more while there are more. */
function useChats(scopeId: string, query: ChatListViewQuery) {
  const window = useChatWindow(scopeId, query, 50);
  const more = window.list?.hasMoreAfter === true;
  return { window, rows: window.list?.rows ?? [], more, showMore: () => window.page("forward") };
}

const chatsView: ChatListViewQuery = { view: "chats", filter: [] };
const archivedView: ChatListViewQuery = { view: "archived", filter: [] };

/** Every chat, active or archived, to keep in the folder by hand. */
function ChoosePicker({
  scope,
  chosen,
  onToggle,
  onClose,
}: {
  scope: ChatScope;
  chosen: readonly string[];
  onToggle: (groupIdHex: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const active = useChats(scope.scopeId, chatsView);
  const archived = useChats(scope.scopeId, archivedView);
  const rows = [...active.rows, ...archived.rows];
  const loading = active.window.list === null || archived.window.list === null;
  const failed = active.window.error !== undefined || archived.window.error !== undefined;
  return (
    <Sheet title={t("folders.included-chats")} onClose={onClose} data-testid="folder-chat-picker">
      <p className="folder-sheet-hint">{t("folders.manual-hint")}</p>
      <ChatChoices
        rows={rows}
        loading={loading && !failed}
        failed={failed && rows.length === 0}
        onRetry={() => {
          active.window.retry();
          archived.window.retry();
        }}
        render={(chat) => (
          <CheckboxRow
            key={chat.row.groupIdHex}
            label={titleOf(chat, t)}
            avatar={<ChatAvatar chat={chat} size={40} />}
            checked={chosen.includes(chat.row.groupIdHex.toLowerCase())}
            onChange={() => onToggle(chat.row.groupIdHex.toLowerCase())}
            data-testid={`folder-choice-${chat.row.groupIdHex}`}
          />
        )}
      />
      {(active.more || archived.more) && (
        <Button
          emphasis="secondary"
          size="standard"
          data-testid="folder-show-more"
          onClick={() => {
            if (active.more) active.showMore();
            else archived.showMore();
          }}
        >
          {t("folders.show-more")}
        </Button>
      )}
      <div className="folder-sheet-actions">
        <Button data-testid="folder-picker-done" onClick={onClose}>
          {t("folders.done")}
        </Button>
      </div>
    </Sheet>
  );
}

/** The chats the folder would show with the rules and chats set now, before they are saved. Read only. */
function Preview({ scope, query, onClose }: { scope: ChatScope; query: ChatListViewQuery; onClose: () => void }) {
  const t = useT();
  const chats = useChats(scope.scopeId, query);
  return (
    <Sheet title={t("folders.preview")} onClose={onClose} data-testid="folder-preview-sheet">
      <ChatChoices
        rows={chats.rows}
        loading={chats.window.list === null && chats.window.error === undefined}
        failed={chats.window.list === null && chats.window.error !== undefined}
        onRetry={chats.window.retry}
        render={(chat) => (
          <ListRow
            key={chat.row.groupIdHex}
            label={titleOf(chat, t)}
            avatar={<ChatAvatar chat={chat} size={40} />}
            data-testid={`folder-preview-${chat.row.groupIdHex}`}
          />
        )}
      />
      {chats.more && (
        <Button emphasis="secondary" size="standard" data-testid="folder-show-more" onClick={chats.showMore}>
          {t("folders.show-more")}
        </Button>
      )}
    </Sheet>
  );
}

function ChatChoices({
  rows,
  loading,
  failed,
  onRetry,
  render,
}: {
  rows: readonly PresentedChatRow[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  render: (chat: PresentedChatRow) => ReactNode;
}) {
  const t = useT();
  if (failed) return <ErrorState title={t("folders.preview-failed")} onRetry={onRetry} />;
  if (loading) return <LoadingState />;
  if (rows.length === 0) return <p className="folder-sheet-hint" data-testid="folder-no-chats">{t("folders.no-chats")}</p>;
  return <div className="folder-choices">{rows.map(render)}</div>;
}
