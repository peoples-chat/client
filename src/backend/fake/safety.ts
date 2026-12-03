// SPDX-License-Identifier: AGPL-3.0-only
// The fake's blocks, reports, notices and diagnostics consent. Every account has its own, but for the consent.
import type {
  AccountRecoveryStatus,
  BlockListSnapshot,
  ContentReport,
  HistoryNotice,
  ReportDismissal,
  UsageDiagnosticsDecision,
} from "../backend";
import type { FakeSubscriptionState } from "./subscriptions";

/** What tests do with safety. Everything is about the active account, if not said otherwise. */
export interface FakeSafety {
  /** The block list changes, as on another device. */
  setBlockedUsers(accountIdsHex: string[]): void;
  /** Somebody reports a message. */
  receiveReport(groupIdHex: string, report: ContentReport): void;
  /** There is a moderation team to report to, or not. At first there is none, as in the app. */
  setModerationReporting(available: boolean): void;
  /** What is being fetched, and the notices, as the front end is told: without the wait before something shows. */
  setRecoveryStatus(status: Partial<AccountRecoveryStatus>): void;
  /**
   * The device's answer to the diagnostics question. At first it is "declined", as on a device that was asked already, so
   * that the question does not cover every screen; `acceptanceRequired` is a new install's, and asks it.
   */
  setDiagnosticsConsent(decision: UsageDiagnosticsDecision): void;
}

export interface FakeSafetyState extends FakeSafety {
  blocked(accountIdHex: string): BlockListSnapshot;
  setBlocked(accountIdHex: string, userIdHex: string, blocked: boolean): void;
  /** A group's, the newest first. */
  reports(accountIdHex: string, groupIdHex: string): ContentReport[];
  addReport(accountIdHex: string, groupIdHex: string, report: ContentReport): void;
  dismissals(accountIdHex: string, reportIdHex: string): ReportDismissal[];
  dismiss(accountIdHex: string, groupIdHex: string, reportIdHex: string, label: ReportDismissal): void;
  moderationReporting(): boolean;
  recovery(accountIdHex: string): AccountRecoveryStatus;
  /** False when there is no such notice. */
  dismissNotice(accountIdHex: string, noticeId: string): boolean;
  consent(): UsageDiagnosticsDecision;
  setConsent(decision: UsageDiagnosticsDecision): void;
  /** The open subscriptions of a kind. */
  follow(kind: "blocked" | "recovery", accountIdHex: string, subId: string): void;
  /** Runs `handler` when an account's block list changed. */
  onBlockedChange(handler: (accountIdHex: string) => void): void;
}

interface Account {
  blocked: BlockListSnapshot;
  reports: Map<string, ContentReport[]>;
  dismissals: Map<string, ReportDismissal[]>;
  recovery: AccountRecoveryStatus;
}

export function createFakeSafety(subscriptions: FakeSubscriptionState): FakeSafetyState {
  const accounts = new Map<string, Account>();
  const followers: { kind: string; accountIdHex: string; subId: string }[] = [];
  let moderationReporting = false;
  let consent: UsageDiagnosticsDecision = "declined";
  const blockedHandlers: ((accountIdHex: string) => void)[] = [];

  function account(id: string): Account {
    const known = accounts.get(id) ?? {
      blocked: { revision: "0", users: [] },
      reports: new Map(),
      dismissals: new Map(),
      recovery: { catchingUpGroupIdsHex: [], inboxCatchingUp: false, notices: [] },
    };
    accounts.set(id, known);
    return known;
  }

  function active(): string {
    const id = subscriptions.active()?.accountIdHex;
    if (id === undefined) throw new Error("no account is active");
    return id;
  }

  function tell<Data>(kind: string, accountIdHex: string, data: Data) {
    for (const follower of followers) {
      if (follower.kind === kind && follower.accountIdHex === accountIdHex) subscriptions.sendUpdate(follower.subId, { latest: () => data });
    }
  }

  function setUsers(id: string, users: BlockListSnapshot["users"]) {
    const known = account(id);
    known.blocked = { revision: String(Number(known.blocked.revision) + 1), users };
    tell("blocked", id, known.blocked);
    for (const handler of blockedHandlers) handler(id);
  }

  function setRecovery(id: string, status: AccountRecoveryStatus) {
    account(id).recovery = status;
    tell("recovery", id, status);
  }

  const user = (publicKey: string) => ({ publicKey, isPrivate: true, createdAtMs: Date.now() });

  const state: FakeSafetyState = {
    onBlockedChange: (handler) => void blockedHandlers.push(handler),
    blocked: (id) => account(id).blocked,
    setBlocked(id, userIdHex, blocked) {
      const others = account(id).blocked.users.filter(({ publicKey }) => publicKey !== userIdHex);
      setUsers(id, blocked ? [...others, user(userIdHex)] : others);
    },
    setBlockedUsers: (ids) => setUsers(active(), ids.map(user)),
    reports: (id, group) => account(id).reports.get(group) ?? [],
    addReport: (id, group, report) => void account(id).reports.set(group, [report, ...state.reports(id, group)]),
    receiveReport: (group, report) => state.addReport(active(), group, report),
    dismissals: (id, report) => account(id).dismissals.get(report) ?? [],
    dismiss(id, group, reportIdHex, label) {
      const known = account(id);
      known.dismissals.set(reportIdHex, [...state.dismissals(id, reportIdHex), label]);
      const reports = state.reports(id, group).map((report) =>
        report.reportIdHex === reportIdHex ? { ...report, dismissed: true } : report,
      );
      known.reports.set(group, reports);
    },
    moderationReporting: () => moderationReporting,
    setModerationReporting(available) {
      moderationReporting = available;
    },
    recovery: (id) => account(id).recovery,
    setRecoveryStatus: (status) => setRecovery(active(), { ...account(active()).recovery, ...status }),
    dismissNotice(id, noticeId) {
      const { recovery } = account(id);
      const notices = recovery.notices.filter((notice: HistoryNotice) => notice.noticeId !== noticeId);
      if (notices.length === recovery.notices.length) return false;
      setRecovery(id, { ...recovery, notices });
      return true;
    },
    consent: () => consent,
    setConsent(decision) {
      consent = decision;
    },
    setDiagnosticsConsent: (decision) => state.setConsent(decision),
    follow: (kind, accountIdHex, subId) => void followers.push({ kind, accountIdHex, subId }),
  };
  return state;
}
