// SPDX-License-Identifier: AGPL-3.0-only
// Translated from whitenoise-ios/whitenoise-ios/Core/GroupChangeNotice.swift
// The words for what `groupNoticeRaised` tells, and which of it was told already.
import type {
  GroupChangeNotDelivered,
  GroupNotice,
  GroupNoticeRaised,
  QuarantinedGroup,
} from "../../../backend/backend";
import { type MessageKey, t } from "../../../i18n";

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
