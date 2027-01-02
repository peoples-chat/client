// SPDX-License-Identifier: AGPL-3.0-only
// The rules are those of MDK v0.19.0: crates/marmot-app/src/user_blocks.rs, moderation_reports.rs, history_notices.rs and
// usage_diagnostics.rs, and crates/marmot-app/src/messages/intents.rs (reports).
import type {
  AccountRecoveryStatus,
  BlockedUser,
  ChannelId,
  ContentReportPage,
  HistoryNotice,
  ModerationReportOrigin,
  ModerationReportOutcome,
  OpenCommandResult,
  OpenResult,
  ReportDismissalPage,
  ReportReason,
  SendSummary,
  TimelineMessageRecord,
  UsageDiagnosticsSettings,
} from "../../backend";
import { viewed } from "../content";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { WINDOW_IN_FLIGHT } from "../subscriptions";
import { parsedId, refused, runtimeError, scopedCommands, summaryOf } from "../scoped";

const POLICY = "1";
const key = (text: string): string | undefined => (/^[0-9a-f]{64}$/i.test(text) ? text.toLowerCase() : undefined);
const invalidIdentity = fail({ code: "InvalidIdentity", details: "invalid nostr public key" });

/** A page of 1 to 100; other limits are brought inside. */
function pageOf<Item>(items: Item[], after: string | null, limit: number): { items: Item[]; nextCursor: string | null } {
  const start = after === null ? 0 : Number(after);
  const end = start + Math.min(Math.max(limit, 1), 100);
  return { items: items.slice(start, end), nextCursor: end < items.length ? String(end) : null };
}

export const safety = ((context: FakeContext) => {
  const { safety: state, conversations, groups, subscriptions, runtime } = context;
  const { inScope, inChat } = scopedCommands(context);
  /** The outcomes of reports to the team, by what makes them the same. */
  const submitted = new Map<string, ModerationReportOutcome>();

  async function change(scopeId: string, userIdHex: string, blocked: boolean): Promise<OpenCommandResult<null>> {
    return inScope<null>(scopeId, true, (accountIdHex) => {
      const id = key(userIdHex);
      if (id === undefined) return invalidIdentity;
      const now = state.blocked(accountIdHex).users.some(({ publicKey }) => publicKey === id);
      if (id !== accountIdHex && now !== blocked) state.setBlocked(accountIdHex, id, blocked);
      return ok(null);
    });
  }

  /** Opens a subscription whose updates the state sends. */
  function open<Data>(
    kind: "blocked" | "recovery",
    scopeId: string,
    channel: ChannelId,
    snapshot: (accountIdHex: string) => Data,
  ): OpenResult<Data> {
    const accountIdHex = subscriptions.accountOf(scopeId);
    if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
    const opened = subscriptions.openSubscription(scopeId, channel, snapshot(accountIdHex), WINDOW_IN_FLIGHT);
    if (opened.status === "ok") state.follow(kind, accountIdHex, opened.data.subId);
    return opened;
  }

  /** What belongs to the device. `userAction`: it brings a suspended runtime back in Rust. */
  function onDevice<Data>(userAction: boolean, work: () => Data): OpenCommandResult<Data> {
    const { phase } = runtime.state();
    if (phase === "running" || (userAction && phase === "suspended")) return ok(work());
    return refused({ code: "runtimeUnavailable" });
  }

  const settings = (): UsageDiagnosticsSettings => {
    const decision = state.consent();
    const revision = decision === "acceptanceRequired" ? "" : POLICY;
    return {
      decision,
      policyRevision: revision,
      registryRevision: revision,
      updatedAtMs: revision === "" ? 0 : Date.now(),
      previouslyEnabled: false,
    };
  };

  return {
    blockUser: async (scopeId: string, userIdHex: string) => change(scopeId, userIdHex, true),
    unblockUser: async (scopeId: string, userIdHex: string) => change(scopeId, userIdHex, false),

    async getBlockedUsers(scopeId: string) {
      return inScope<BlockedUser[]>(scopeId, false, (accountIdHex) => ok(state.blocked(accountIdHex).users));
    },

    async isUserBlocked(scopeId: string, userIdHex: string) {
      return inScope<boolean>(scopeId, false, (accountIdHex) => {
        const id = key(userIdHex);
        if (id === undefined) return invalidIdentity;
        return ok(state.blocked(accountIdHex).users.some(({ publicKey }) => publicKey === id));
      });
    },

    openBlockedUsers: async (scopeId: string, channel: ChannelId) => open("blocked", scopeId, channel, state.blocked),

    async reportMessage(
      scopeId: string,
      groupIdHex: string,
      messageIdHex: string,
      reason: ReportReason,
      explanation: string,
    ) {
      const id = parsedId(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group, known) => {
        const message = known?.messages.find(({ timeline }) => timeline.messageIdHex === id);
        if (!message) return runtimeError("invalid app message payload: report target is unavailable");
        const reportIdHex = conversations.newId(group);
        state.addReport(accountIdHex, group, {
          reportIdHex,
          messageIdHex: id,
          messageAuthor: message.timeline.sender,
          reporter: accountIdHex,
          reason,
          explanation,
          reportedAt: Math.floor(Date.now() / 1000),
          dismissed: false,
        });
        return ok(summaryOf(reportIdHex));
      });
    },

    async dismissReports(scopeId: string, groupIdHex: string, reportIdsHex: string[], explanation: string) {
      return inChat<SendSummary>(scopeId, groupIdHex, true, (accountIdHex, group) => {
        if (reportIdsHex.length < 1 || reportIdsHex.length > 100) {
          return runtimeError("invalid app message payload: review requires between 1 and 100 reports");
        }
        const known = groups.of(accountIdHex).find(({ groupIdHex: id }) => id === group);
        if (!known?.adminIds.includes(accountIdHex)) {
          return runtimeError("invalid app message payload: group admin authority required");
        }
        const reports = state.reports(accountIdHex, group);
        if (reportIdsHex.some((id) => !reports.some(({ reportIdHex }) => reportIdHex === id))) {
          return runtimeError("invalid app message payload: report is unavailable in this group");
        }
        const eventIdHex = conversations.newId(group);
        const createdAt = Math.floor(Date.now() / 1000);
        for (const id of reportIdsHex) {
          state.dismiss(accountIdHex, group, id, { eventIdHex, admin: accountIdHex, explanation, createdAt });
        }
        return ok(summaryOf(eventIdHex));
      });
    },

    async contentReports(
      scopeId: string,
      groupIdHex: string,
      messageIdHex: string | null,
      after: string | null,
      limit: number,
    ) {
      const id = messageIdHex === null || messageIdHex.trim() === "" ? null : parsedId(messageIdHex);
      if (id !== null && typeof id !== "string") return refused(id);
      return inChat<ContentReportPage>(scopeId, groupIdHex, false, (accountIdHex, group) => {
        const all = state.reports(accountIdHex, group).filter((report) => id === null || report.messageIdHex === id);
        const { items, nextCursor } = pageOf(all, after, limit);
        return ok({ reports: items, nextCursor });
      });
    },

    async reportedMessage(scopeId: string, groupIdHex: string, messageIdHex: string) {
      const id = parsedId(messageIdHex);
      if (typeof id !== "string") return refused(id);
      return inChat<TimelineMessageRecord | null>(scopeId, groupIdHex, false, (accountIdHex, group, known) => {
        const reported = state.reports(accountIdHex, group).some((report) => report.messageIdHex === id);
        const message = known?.messages.find(({ timeline }) => timeline.messageIdHex === id);
        return ok(reported && message ? viewed(message.timeline, accountIdHex) : null);
      });
    },

    async reportDismissals(
      scopeId: string,
      groupIdHex: string,
      reportIdHex: string,
      after: string | null,
      limit: number,
    ) {
      return inChat<ReportDismissalPage>(scopeId, groupIdHex, false, (accountIdHex) => {
        const { items, nextCursor } = pageOf(state.dismissals(accountIdHex, reportIdHex), after, limit);
        return ok({ labels: items, nextCursor });
      });
    },

    async submitModerationReport(
      scopeId: string,
      reportedPubkey: string,
      reason: ReportReason,
      _explanation: string,
      origin: ModerationReportOrigin,
    ) {
      return inScope<ModerationReportOutcome>(scopeId, true, (accountIdHex) => {
        if (!state.moderationReporting()) return fail({ code: "ModerationReportingNotConfigured" });
        const person = key(reportedPubkey);
        if (person === undefined) return fail({ code: "InvalidReportedPublicKey" });
        if (person === accountIdHex) return fail({ code: "CannotReportSelf" });
        const same = [accountIdHex, person, reason, origin].join();
        const outcome = submitted.get(same) ?? {
          reportId: submitted.size.toString(16).padStart(32, "0"),
          acceptDisposition: "published",
        };
        submitted.set(same, outcome);
        return ok(outcome);
      });
    },

    moderationReportingAvailable: async () => onDevice(false, () => state.moderationReporting()),

    async historyNotices(scopeId: string) {
      return inScope<HistoryNotice[]>(scopeId, false, (accountIdHex) => ok(state.recovery(accountIdHex).notices));
    },

    async dismissHistoryNotice(scopeId: string, noticeId: string) {
      return inScope<boolean>(scopeId, true, (accountIdHex) => {
        if (!/^[0-9a-f]{48}$/i.test(noticeId)) return fail({ code: "InvalidHex", details: "invalid hex" });
        return ok(state.dismissNotice(accountIdHex, noticeId.toLowerCase()));
      });
    },

    async accountRecoveryStatus(scopeId: string) {
      return inScope<AccountRecoveryStatus>(scopeId, false, (accountIdHex) => ok(state.recovery(accountIdHex)));
    },

    openRecoveryStatus: async (scopeId: string, channel: ChannelId) =>
      open("recovery", scopeId, channel, state.recovery),

    usageDiagnosticsSettings: async () => onDevice(false, settings),

    async setUsageDiagnosticsConsent(enabled: boolean) {
      return onDevice(true, () => {
        state.setConsent(enabled ? "granted" : "declined");
        return settings();
      });
    },

    async usageDiagnosticsStatus() {
      return onDevice(false, () => ({
        consent: state.consent(),
        telemetry: "unsupportedBuild" as const,
        productAnalytics: "unsupportedBuild" as const,
        queuedEvents: 0,
        droppedEvents: 0,
        acceptedBatches: 0,
        failedBatches: 0,
      }));
    },
  };
}) satisfies FakeArea;
