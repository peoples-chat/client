// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/ManageStorageView.swift (ManageStorageView,
// ChatStorageView, LargestAttachmentsView and their rows) and ManageStoragePresentation.swift. Layout: the Manage storage row
// of m-storage, in the component set's rows.
// What the profile's attachments take on this device, and removing them. MDK keeps the bytes; this only reads and asks.
import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AttachmentKeepMedia, ChatAttachmentUsage, RetainedAttachmentSummary } from "../../../backend/backend";
import { avatarStore } from "../../../backend/avatars";
import { useBackend } from "../../../backend/context";
import { type Translate, useLanguage, useT } from "../../../i18n";
import {
  Avatar,
  ConfirmDialog,
  Icon,
  type IconName,
  ListRow,
  RadioGroup,
  SectionHeading,
  Sheet,
  Spinner,
  toasts,
  useLatest,
} from "../../../ui";
import { avatarSeedOf, titleOf } from "../../chats/preview";
import { chatListTime } from "../../chats/relativeTime";
import { byteLabel, kindOf } from "../../media/rules";
import {
  attachmentId,
  attachmentTitle,
  cutoffDate,
  hasMore,
  keepNeedsConfirmation,
  keepOptions,
  keepResult,
  type RemovalAge,
  removalAges,
  usageRefreshDelay,
} from "./rules";
import {
  createStorageModel,
  sameOperation,
  type StorageModel,
  type StorageScope,
  type StorageState,
  scopeKey,
} from "./storageModel";
import { Footer, RetryRow } from "./Subpage";

/** The model of one scope, read once it is shown and forgotten once it is gone. */
export function useStorageModel(scopeId: string): { model: StorageModel; state: StorageState } {
  const backend = useBackend();
  const model = useMemo(() => {
    const model = createStorageModel(backend.commands, scopeId);
    return {
      ...model,
      // What the screens still show of the cleared pictures goes, and is asked for again.
      async clearCache() {
        const outcome = await model.clearCache();
        if (outcome !== false) avatarStore(backend, scopeId).clear();
        return outcome;
      },
    };
  }, [backend, scopeId]);
  useEffect(() => {
    void model.bind();
    return () => model.close();
  }, [model]);
  const state = useSyncExternalStore(model.subscribe, model.state);
  // Read again while the figures change by themselves.
  const delay = usageRefreshDelay(state.usage?.migration ?? null);
  useEffect(() => {
    if (delay === null) return;
    const timer = setTimeout(() => void model.refreshUsage(), delay);
    return () => clearTimeout(timer);
  }, [model, delay, state.usageRevision, state.epoch]);
  return { model, state };
}

const bytes = (count: number, locale: string) => byteLabel(count, locale);

export function chatTitle(state: StorageState, groupIdHex: string, t: Translate): string {
  const row = state.chatRows.get(groupIdHex);
  return row ? titleOf(row, t) : t("systemSettings.conversation-unavailable");
}

const isGroup = (state: StorageState, groupIdHex: string) => state.chatRows.get(groupIdHex)?.row.conversationKind === "group";

/** What its stamp or seal is made from, so that it is the chat list's own. */
const chatSeed = (state: StorageState, groupIdHex: string) => {
  const row = state.chatRows.get(groupIdHex);
  return row && !isGroup(state, groupIdHex) ? avatarSeedOf(row) : groupIdHex;
};

interface Views {
  onLargest: () => void;
  onChat: (groupIdHex: string) => void;
}

export function ManageStorage({ model, state, onLargest, onChat }: { model: StorageModel; state: StorageState } & Views) {
  const t = useT();
  const { locale } = useLanguage();
  const [removing, setRemoving] = useState(false);
  const [keepAsked, setKeepAsked] = useState<AttachmentKeepMedia | null>(null);
  const { usage, operation, failedOperation } = state;
  const busy = operation !== null;

  async function changeKeep(keep: AttachmentKeepMedia, confirmed: boolean) {
    const removed = await model.setKeep(keep);
    if (removed === false) return;
    const text = keepResult(removed, confirmed, t);
    if (text !== null) toasts.success({ title: text });
  }

  function chooseKeep(next: AttachmentKeepMedia) {
    const current = state.keep;
    if (current === null || next === current) return;
    if (keepNeedsConfirmation(current, next)) setKeepAsked(next);
    else void changeKeep(next, false);
  }

  return (
    <div className="system-page" data-testid="manage-storage" aria-busy={busy}>
      <SectionHeading>{t("systemSettings.storage-used")}</SectionHeading>
      {usage ? (
        <>
          <Figure
            label={t("systemSettings.attachments")}
            hint={t("systemSettings.attachment-count", { count: usage.attachmentCount })}
            value={bytes(usage.attachmentBytes, locale)}
            testId="usage-attachments"
          />
          <Figure label={t("systemSettings.chat-data")} value={bytes(usage.chatDataBytes, locale)} testId="usage-chat-data" />
          {usage.unusedDatabaseBytes > 0 && (
            <Figure
              label={t("systemSettings.unused-space")}
              hint={t("systemSettings.unused-space-hint")}
              value={bytes(usage.unusedDatabaseBytes, locale)}
              testId="usage-unused"
            />
          )}
          {state.usageFailed && (
            <RetryRow message={t("systemSettings.could-not-load-usage")} onRetry={() => void model.refreshUsage()} />
          )}
        </>
      ) : state.usageFailed ? (
        <RetryRow message={t("systemSettings.could-not-load-usage")} onRetry={() => void model.bind()} />
      ) : (
        <LoadingRow />
      )}
      <Footer>{t("systemSettings.storage-used-footer")}</Footer>

      {usage?.migration && <MigrationNotice notice={usage.migration} />}

      <SectionHeading>{t("systemSettings.keep-media")}</SectionHeading>
      {state.keep !== null ? (
        operation?.kind === "keepMedia" ? (
          <LoadingRow label={t("systemSettings.keep-media")} />
        ) : (
          <RadioGroup
            label={t("systemSettings.keep-media")}
            value={state.keep}
            options={keepOptions.map((value) => ({ value, label: t(`systemSettings.keep-${value}`) }))}
            disabled={busy}
            onChange={chooseKeep}
            data-testid="keep-media"
          />
        )
      ) : state.keepFailed ? (
        <RetryRow message={t("systemSettings.could-not-load-keep")} onRetry={() => void model.refreshKeep()} />
      ) : (
        <LoadingRow />
      )}
      {sameOperation(failedOperation, { kind: "keepMedia" }) && <Failure>{t("systemSettings.keep-failed")}</Failure>}
      <Footer>{t("systemSettings.keep-media-footer")}</Footer>

      <SectionHeading>{t("systemSettings.cache")}</SectionHeading>
      <Figure
        label={t("systemSettings.pictures")}
        value={usage ? bytes(usage.cacheBytes, locale) : "—"}
        testId="usage-cache"
      />
      <ActionRow
        label={t("systemSettings.clear-cache")}
        busy={operation?.kind === "clearCache"}
        disabled={busy || !usage || usage.cacheBytes === 0}
        testId="clear-cache"
        onClick={() => void model.clearCache()}
      />
      {sameOperation(failedOperation, { kind: "clearCache" }) && <Failure>{t("systemSettings.clear-cache-failed")}</Failure>}
      <Footer>{t("systemSettings.cache-footer")}</Footer>

      <SectionHeading>{t("systemSettings.free-up-space")}</SectionHeading>
      <ListRow
        label={t("systemSettings.largest-attachments")}
        chevron
        disabled={busy}
        data-testid="largest-attachments"
        onClick={onLargest}
      />
      <ActionRow
        label={t("systemSettings.remove-older")}
        busy={sameOperation(operation, { kind: "removeOlder", scope: "account" })}
        disabled={busy || !usage || usage.attachmentCount === 0}
        testId="remove-older"
        onClick={() => setRemoving(true)}
      />
      {sameOperation(failedOperation, { kind: "removeOlder", scope: "account" }) && (
        <Failure>{t("systemSettings.remove-failed")}</Failure>
      )}
      <Footer>{t("systemSettings.free-up-space-footer")}</Footer>

      <SectionHeading>{t("systemSettings.chats")}</SectionHeading>
      <ul className="system-list" aria-label={t("systemSettings.chats")}>
        {state.chats.items.map((chat) => (
          <li key={chat.groupIdHex}>
            <ChatRow state={state} usage={chat} disabled={busy} onClick={() => onChat(chat.groupIdHex)} />
          </li>
        ))}
      </ul>
      {state.chatsFailed ? (
        <RetryRow message={t("systemSettings.could-not-load-chats")} onRetry={() => void model.loadMoreChats()} />
      ) : hasMore(state.chats) ? (
        <MoreRow key={`${state.epoch}/${state.chats.pageCount}`} onShown={() => void model.loadMoreChats()} />
      ) : (
        state.chats.items.length === 0 && (
          <p className="system-empty" data-testid="no-chats">
            {t("systemSettings.no-attachments")}
          </p>
        )
      )}
      {state.chats.items.length > 0 && <Footer>{t("systemSettings.chats-footer")}</Footer>}

      {removing && (
        <RemoveOlder
          scope="account"
          onClose={() => setRemoving(false)}
          onRemove={(cutoff) => void model.removeOlder(cutoff, "account")}
        />
      )}
      {keepAsked !== null && keepAsked !== "forever" && (
        <ConfirmDialog
          title={t(`systemSettings.keep-question-${keepAsked}`)}
          message={t(`systemSettings.keep-text-${keepAsked}`)}
          action={{ label: t(`systemSettings.keep-action-${keepAsked}`), destructive: true }}
          onConfirm={() => void changeKeep(keepAsked, true)}
          onClose={() => setKeepAsked(null)}
          data-testid="keep-confirm"
        />
      )}
    </div>
  );
}

/** One chat's attachments, the largest first, and removing them. */
export function ChatStorage({ model, state, groupIdHex }: { model: StorageModel; state: StorageState; groupIdHex: string }) {
  const t = useT();
  const [removingOlder, setRemovingOlder] = useState(false);
  const [removingAll, setRemovingAll] = useState(false);
  const scope: StorageScope = { groupIdHex };
  const { operation, failedOperation } = state;
  const busy = operation !== null;
  const usage = state.chats.items.find((chat) => chat.groupIdHex === groupIdHex);
  const title = chatTitle(state, groupIdHex, t);
  const failed =
    sameOperation(failedOperation, { kind: "removeChat", groupIdHex }) ||
    sameOperation(failedOperation, { kind: "removeOlder", scope: scopeKey(scope) });
  return (
    <div className="system-page" data-testid="chat-storage" aria-busy={busy}>
      {usage && <ChatRow state={state} usage={usage} />}
      <ActionRow
        label={t("systemSettings.remove-all")}
        danger
        busy={sameOperation(operation, { kind: "removeChat", groupIdHex })}
        disabled={busy}
        testId="remove-all"
        onClick={() => setRemovingAll(true)}
      />
      <ActionRow
        label={t("systemSettings.remove-older")}
        busy={sameOperation(operation, { kind: "removeOlder", scope: scopeKey(scope) })}
        disabled={busy}
        testId="remove-older-chat"
        onClick={() => setRemovingOlder(true)}
      />
      {failed && <Failure>{t("systemSettings.remove-failed")}</Failure>}
      <Footer>{t("systemSettings.free-up-space-footer")}</Footer>
      <RetainedAttachments model={model} state={state} scope={scope} />
      {removingAll && (
        <ConfirmDialog
          title={t("systemSettings.remove-all-question", { chat: title })}
          message={t("systemSettings.remove-all-text")}
          action={{ label: t("systemSettings.remove-all"), destructive: true }}
          onConfirm={() => void model.removeChat(groupIdHex)}
          onClose={() => setRemovingAll(false)}
          data-testid="remove-all-confirm"
        />
      )}
      {removingOlder && (
        <RemoveOlder
          scope="chat"
          onClose={() => setRemovingOlder(false)}
          onRemove={(cutoff) => void model.removeOlder(cutoff, scope)}
        />
      )}
    </div>
  );
}

/** Every attachment of the profile, the largest first. */
export function LargestAttachments({ model, state }: { model: StorageModel; state: StorageState }) {
  return (
    <div className="system-page" data-testid="largest" aria-busy={state.operation !== null}>
      <RetainedAttachments model={model} state={state} scope="account" />
    </div>
  );
}

function RetainedAttachments({ model, state, scope }: { model: StorageModel; state: StorageState; scope: StorageScope }) {
  const t = useT();
  const key = scopeKey(scope);
  const pages = state.attachments[key];
  const items = pages?.items ?? [];
  return (
    <section aria-label={t("systemSettings.largest-first")}>
      <SectionHeading>{t("systemSettings.largest-first")}</SectionHeading>
      <ul className="system-list">
        {items.map((attachment) => (
          <AttachmentRow
            key={attachmentId(attachment)}
            attachment={attachment}
            chat={scope === "account" ? chatTitle(state, attachment.groupIdHex, t) : null}
            state={state}
            onRemove={() => void model.remove(attachment)}
          />
        ))}
      </ul>
      {state.attachmentsFailed.has(key) ? (
        <RetryRow message={t("systemSettings.could-not-load-attachments")} onRetry={() => void model.loadMoreAttachments(scope)} />
      ) : !pages || hasMore(pages) ? (
        <MoreRow key={`${state.epoch}/${pages?.pageCount ?? 0}`} onShown={() => void model.loadMoreAttachments(scope)} />
      ) : (
        items.length === 0 && (
          <p className="system-empty" data-testid="no-attachments">
            {t("systemSettings.no-attachments")}
          </p>
        )
      )}
    </section>
  );
}

const kindIcon: Record<string, IconName> = { image: "picture", video: "video", audio: "mic" };

function AttachmentRow({
  attachment,
  chat,
  state,
  onRemove,
}: {
  attachment: RetainedAttachmentSummary;
  chat: string | null;
  state: StorageState;
  onRemove: () => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const id = attachmentId(attachment);
  const removing = sameOperation(state.operation, { kind: "removeAttachment", id });
  const failed = sameOperation(state.failedOperation, { kind: "removeAttachment", id });
  const title = attachmentTitle(attachment, t);
  const received = attachment.receivedAt > 0 ? chatListTime(attachment.receivedAt, new Date(), locale, t) : null;
  const subtitle =
    chat !== null && received !== null ? t("systemSettings.chat-and-time", { chat, time: received }) : (chat ?? received ?? "");
  return (
    <li className="system-item" data-testid="attachment-row">
      <Icon name={kindIcon[kindOf(attachment.mediaType, attachment.fileName)] ?? "file"} size={22} />
      <div className="system-item-text">
        <span className="system-ellipsis">{title}</span>
        {subtitle && <span className="system-small system-muted system-ellipsis">{subtitle}</span>}
        {failed && <span className="system-small system-danger">{t("systemSettings.remove-one-failed")}</span>}
      </div>
      {removing ? <Spinner size={18} /> : <span className="system-value">{bytes(attachment.byteCount, locale)}</span>}
      <button
        type="button"
        className="system-text-button system-danger"
        disabled={state.operation !== null}
        data-testid="remove-attachment"
        onClick={onRemove}
      >
        <span aria-hidden="true">{t("systemSettings.remove")}</span>
        <span className="ui-visually-hidden">{t("systemSettings.remove-named", { name: title })}</span>
      </button>
    </li>
  );
}

function ChatRow({
  state,
  usage,
  disabled,
  onClick,
}: {
  state: StorageState;
  usage: ChatAttachmentUsage;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  const title = chatTitle(state, usage.groupIdHex, t);
  return (
    <ListRow
      avatar={<Avatar name={title} publicKey={chatSeed(state, usage.groupIdHex)} group={isGroup(state, usage.groupIdHex)} size={40} />}
      label={title}
      subtitle={t("systemSettings.attachment-count", { count: usage.attachmentCount })}
      value={bytes(usage.bytes, locale)}
      chevron={onClick !== undefined}
      disabled={disabled}
      data-testid="storage-chat"
      onClick={onClick}
    />
  );
}

function Figure({ label, hint, value, testId }: { label: string; hint?: string; value: string; testId: string }) {
  return <ListRow label={label} subtitle={hint} value={value} data-testid={testId} />;
}

function ActionRow({
  label,
  busy,
  disabled,
  danger,
  testId,
  onClick,
}: {
  label: string;
  busy: boolean;
  disabled: boolean;
  danger?: boolean;
  testId: string;
  onClick: () => void;
}) {
  return (
    <ListRow
      label={label}
      danger={danger}
      trailing={busy ? <Spinner size={18} /> : undefined}
      disabled={disabled}
      data-testid={testId}
      onClick={onClick}
    />
  );
}

function Failure({ children }: { children: ReactNode }) {
  return (
    <p className="system-error" role="alert">
      {children}
    </p>
  );
}

function LoadingRow({ label }: { label?: string }) {
  const t = useT();
  return (
    <p className="system-status" role="status" aria-label={label ?? t("systemSettings.loading")}>
      <Spinner size={18} />
    </p>
  );
}

/** Asks for the next page once it is on screen. */
function MoreRow({ onShown }: { onShown: () => void }) {
  const row = useRef<HTMLParagraphElement>(null);
  const latest = useLatest(onShown);
  useEffect(() => {
    const element = row.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      latest.current();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) latest.current();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <LoadingRow />;
}

function MigrationNotice({ notice }: { notice: NonNullable<StorageState["usage"]>["migration"] & object }) {
  const t = useT();
  const { locale } = useLanguage();
  const [label, value, footer] =
    notice.kind === "moving"
      ? [
          t("systemSettings.updating-storage"),
          t("systemSettings.remaining", { size: bytes(notice.remainingBytes, locale) }),
          t("systemSettings.updating-storage-footer"),
        ]
      : notice.kind === "paused"
        ? [
            t("systemSettings.storage-paused"),
            t("systemSettings.needs-free", { size: bytes(notice.neededBytes, locale) }),
            t("systemSettings.storage-paused-footer"),
          ]
        : [t("systemSettings.compacting"), null, t("systemSettings.compacting-footer")];
  return (
    <section data-testid="migration-notice" aria-label={label}>
      <ListRow
        icon={notice.kind === "paused" ? "clock" : "database"}
        label={label}
        value={value ?? undefined}
        trailing={value === null ? <Spinner size={18} /> : undefined}
      />
      <Footer>{footer}</Footer>
    </section>
  );
}

/** The ages to choose from, and then the question, which names the day. */
function RemoveOlder({
  scope,
  onClose,
  onRemove,
}: {
  scope: "account" | "chat";
  onClose: () => void;
  onRemove: (cutoff: Date) => void;
}) {
  const t = useT();
  const { locale } = useLanguage();
  // Taken once: the question names this day, and the removal uses it however long the question stays.
  const [cutoff, setCutoff] = useState<Date | null>(null);
  if (cutoff !== null) {
    const day = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric" }).format(cutoff);
    return (
      <ConfirmDialog
        title={t("systemSettings.remove-older-question")}
        message={t(scope === "account" ? "systemSettings.remove-older-account" : "systemSettings.remove-older-chat", { day })}
        action={{ label: t("systemSettings.remove-attachments"), destructive: true }}
        onConfirm={() => onRemove(cutoff)}
        onClose={onClose}
        data-testid="remove-older-confirm"
      />
    );
  }
  return (
    <Sheet title={t("systemSettings.remove-older")} onClose={onClose} data-testid="remove-older-ages">
      {removalAges.map((age: RemovalAge) => (
        <ListRow
          key={age}
          label={t(`systemSettings.older-${age}`)}
          data-testid={`older-${age}`}
          onClick={() => setCutoff(cutoffDate(age, new Date()))}
        />
      ))}
    </Sheet>
  );
}
