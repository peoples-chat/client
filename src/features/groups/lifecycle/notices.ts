// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/GroupChangeNotice.swift and, for telling them,
// whitenoise-ios/whitenoise-ios/Core/AppState.swift (observeRuntimeEvents, announceRetainedUndeliveredChange,
// handleRuntimeEvent)
// The words for what `groupNoticeRaised` tells, which of it was told already, and telling it.
import type {
  Backend,
  ChatListView,
  GroupChangeNotDelivered,
  GroupNotice,
  GroupNoticeRaised,
  QuarantinedGroup,
} from "../../../backend/backend";
import { untilListReady } from "../../../backend/chatListQuery";
import { type MessageKey, t } from "../../../i18n";
import { toasts as appToasts, type ToastStore } from "../../../ui/toasts";

export interface NoticeText {
  title: string;
  message: string;
}

const titles: Record<string, MessageKey> = {
  invite: "groupLifecycle.notice-invite",
  remove_members: "groupLifecycle.notice-remove",
  update_group_data: "groupLifecycle.notice-details",
  update_app_components: "groupLifecycle.notice-details",
  leave: "groupLifecycle.notice-leave",
  disband: "groupLifecycle.notice-end",
  enable_disbanding: "groupLifecycle.notice-end",
  app_message: "groupLifecycle.notice-message",
};

const reasons: Record<string, MessageKey> = {
  not_group_admin: "groupLifecycle.notice-reason-admin",
  not_a_member: "groupLifecycle.notice-reason-member",
  not_delivered: "groupLifecycle.notice-reason-not-delivered",
  refused: "groupLifecycle.notice-reason-refused",
};

type Artifact = Extract<GroupNotice, { type: "intentRefused" }>["artifact"];

function reasonKey(reason: string, artifact: Artifact): MessageKey {
  if (reason !== "event_too_large") return reasons[reason] ?? "groupLifecycle.notice-reason-changed";
  if (artifact === "welcome") return "errors.too-large-welcome";
  return artifact === "applicationMessage" ? "errors.too-large-message" : "errors.too-large-commit";
}

/** MDK's stable tags choose the words. They are never shown themselves. */
const notMade = (intentKind: string, reason: string, artifact: Artifact = null): NoticeText => ({
  title: t(titles[intentKind] ?? "groupLifecycle.notice-other"),
  message: t(reasonKey(reason, artifact)),
});

function supersededKey(kind: string, outcome: string): MessageKey {
  if (outcome === "already_satisfied") return "groupLifecycle.notice-already-done";
  if (outcome === "not_member") return "groupLifecycle.notice-not-member";
  if (kind === "invite") return "groupLifecycle.notice-invite-superseded";
  return kind === "remove_members"
    ? "groupLifecycle.notice-removal-superseded"
    : "groupLifecycle.notice-update-superseded";
}

/** Null: nothing was lost. */
export function noticeText(notice: GroupNotice): NoticeText | null {
  switch (notice.type) {
    case "intentRefused":
      return notMade(notice.intentKind, notice.reason, notice.artifact);
    case "changeNotDelivered":
      return notMade(notice.intentKind, notice.reason);
    case "rewindRestoreFailed":
      return { title: t("groupLifecycle.notice-restart"), message: t("groupLifecycle.notice-restart-message") };
    case "changeSuperseded":
      if (notice.outcome === "reissued") return null;
      return { title: t("groupLifecycle.notice-review"), message: t(supersededKey(notice.kind, notice.outcome)) };
  }
}

/** For failures from before anybody listened. */
export const rewindRestoreNotices = (accountIdHex: string, quarantined: QuarantinedGroup[]): GroupNoticeRaised[] =>
  quarantined
    .filter(({ reason }) => reason === "rewindRestoreFailed")
    .map(({ groupIdHex }) => ({ accountIdHex, groupIdHex, notice: { type: "rewindRestoreFailed" } }));

/** The newest change that was given up before anybody listened: one for each start, since each stays until acknowledged. */
export function retainedNotice(accountIdHex: string, changes: GroupChangeNotDelivered[]): GroupNoticeRaised | null {
  const [newest] = [...changes].sort((one, other) => other.at - one.at);
  if (!newest) return null;
  const { groupIdHex, commitIdHex, intentKind, reason } = newest;
  return { accountIdHex, groupIdHex, notice: { type: "changeNotDelivered", commitIdHex, intentKind, reason } };
}

const REMEMBERED = 64;

/** MDK may tell the same more than once: each is announced once. */
export class NoticeAnnouncements {
  readonly #seen: string[] = [];

  /** Whether it was not announced before. Remembers it. */
  admit({ accountIdHex, groupIdHex, notice }: GroupNoticeRaised): boolean {
    const key = {
      intentRefused: () => `intent:${"intentIdHex" in notice ? notice.intentIdHex : ""}`,
      changeNotDelivered: () => `commit:${"commitIdHex" in notice ? notice.commitIdHex : ""}`,
      // Another account can have the same group.
      rewindRestoreFailed: () => `rewind:${accountIdHex}:${groupIdHex}`,
      changeSuperseded: () => null,
    }[notice.type]();
    if (key === null) return true;
    if (this.#seen.includes(key)) return false;
    this.#seen.push(key);
    if (this.#seen.length > REMEMBERED) this.#seen.shift();
    return true;
  }
}

/** Seconds a notice stays: a failed restore longer, since only a restart helps. */
export const noticeSeconds = (notice: GroupNotice) => (notice.type === "rewindRestoreFailed" ? 8 : 6);

/** The chat list views that together are every chat of the account, as MDK's list with the archived ones. */
const everyChat: ChatListView[] = ["chats", "archived", "left"];

export interface NoticeScope {
  scopeId: string;
  accountIdHex: string;
}

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/**
 * Tells the group notices of an app: each once a session, as a warning toast. A change MDK gave up stays until it was
 * seen, so it is acknowledged once shown. One for each back end.
 */
export function createGroupNotices(backend: Pick<Backend, "commands">, toasts: ToastStore = appToasts) {
  const { commands } = backend;
  const announcements = new NoticeAnnouncements();
  /** The accounts whose given-up changes were all read: once a launch. */
  const checked = new Set<string>();

  /**
   * `scope` is the open account's, or null; `signedIn` whether an account is here and signed in. Another account's change
   * is acknowledged when its scope reads it, without telling it twice.
   */
  function raise(raised: GroupNoticeRaised, scope: NoticeScope | null, signedIn: (accountIdHex: string) => boolean) {
    const { accountIdHex, groupIdHex, notice } = raised;
    if (!signedIn(accountIdHex)) return;
    const text = noticeText(notice);
    if (!text) return;
    if (announcements.admit(raised)) toasts.warning({ ...text, duration: noticeSeconds(notice) });
    if (notice.type !== "changeNotDelivered" || !scope || !same(scope.accountIdHex, accountIdHex)) return;
    commands.acknowledgeChangeNotDelivered(scope.scopeId, groupIdHex, notice.commitIdHex).catch(() => {});
  }

  /** The given-up changes of every chat that could be read, and whether that was every chat. */
  async function retained(
    scopeId: string,
    live: () => boolean,
  ): Promise<{ changes: GroupChangeNotDelivered[]; complete: boolean }> {
    let complete = true;
    const changes: GroupChangeNotDelivered[] = [];
    const groupIds = new Set<string>();
    for (const view of everyChat) {
      const answer = await untilListReady(() => commands.chatListIds(scopeId, { view, filter: [] }));
      if (!live()) return { changes, complete: false };
      if (answer.status === "ok") for (const id of answer.data) groupIds.add(id);
      else complete = false;
    }
    for (const groupIdHex of groupIds) {
      const answer = await commands.groupChangesNotDelivered(scopeId, groupIdHex).catch(() => null);
      if (!live()) return { changes, complete: false };
      if (answer?.status === "ok") changes.push(...answer.data);
      else complete = false;
    }
    return { changes, complete };
  }

  /**
   * What happened before anybody listened, when a scope opens: the groups only a restart restores, and once a launch the
   * newest change that was given up. Nothing is told after `live()` is false.
   */
  async function catchUp(
    scope: NoticeScope,
    signedIn: (accountIdHex: string) => boolean,
    live: () => boolean = () => true,
  ) {
    const { scopeId, accountIdHex } = scope;
    const quarantined = await commands.quarantinedGroups(scopeId).catch(() => null);
    if (!live()) return;
    if (quarantined?.status === "ok") {
      for (const raised of rewindRestoreNotices(accountIdHex, quarantined.data)) raise(raised, scope, signedIn);
    }
    const key = accountIdHex.toLowerCase();
    if (checked.has(key)) return;
    // One that failed or was interrupted reads again with the next scope; the newest is acknowledged, so it won't repeat.
    const { changes, complete } = await retained(scopeId, live);
    if (!live()) return;
    if (complete) checked.add(key);
    const newest = retainedNotice(accountIdHex, changes);
    if (newest) raise(newest, scope, signedIn);
  }

  return { raise, catchUp };
}

export type GroupNotices = ReturnType<typeof createGroupNotices>;
