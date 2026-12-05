// SPDX-License-Identifier: AGPL-3.0-only
// Blocks, reports, notices and the diagnostics consent over the fake, and what the real commands send.
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type {
  AccountRecoveryStatus,
  BlockListSnapshot,
  Commands,
  OpenCommandResult,
  ReportReason,
} from "./backend";
import { unwrap } from "./call";
import { createFakeBackend, fakePeople } from "./fake";
import { followSubscription } from "./subscription";
import { createTauriBackend } from "./tauri";

const [alice, bob, carol] = fakePeople;
if (!alice || !bob || !carol) throw new Error("the fake knows too few people");

afterEach(() => clearMocks());

const refusal = (code: string) => ({ status: "error", error: { code } });

async function active() {
  const backend = createFakeBackend();
  const { scopeId } = await unwrap(backend.commands.activateAccountScope(alice?.accountIdHex ?? ""));
  return { backend, commands: backend.commands, scopeId };
}

/** A group of Alice's with a message. */
async function club() {
  const { backend, commands, scopeId } = await active();
  const { created } = await unwrap(commands.createGroup(scopeId, "Club", [bob?.npub ?? ""], {}));
  const group = created?.groupIdHex ?? "";
  const message = (await unwrap(commands.sendTextWithClientToken(scopeId, group, "bad words", [], "one"))).messageIdHex;
  const report = (reason: ReportReason = "spam") => unwrap(commands.reportMessage(scopeId, group, message, reason, "look"));
  return { backend, commands, scopeId, group, message, report };
}

describe("blocking", () => {
  it("is followed, and taken back", async () => {
    const { backend, commands, scopeId } = await active();
    const seen: BlockListSnapshot[] = [];
    const stop = followSubscription(
      backend,
      (channel) => commands.openBlockedUsers(scopeId, channel),
      { onSnapshot: (data) => seen.push(data), onUpdate: (data) => seen.push(data), onError: vi.fn() },
    );
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    await unwrap(commands.blockUser(scopeId, bob.accountIdHex.toUpperCase()));
    expect(await unwrap(commands.isUserBlocked(scopeId, bob.accountIdHex))).toBe(true);
    expect(await unwrap(commands.getBlockedUsers(scopeId))).toMatchObject([{ publicKey: bob.accountIdHex, isPrivate: true }]);
    // Again, and oneself, are no errors and change nothing.
    await unwrap(commands.blockUser(scopeId, bob.accountIdHex));
    await unwrap(commands.blockUser(scopeId, alice.accountIdHex));
    await unwrap(commands.unblockUser(scopeId, bob.accountIdHex));
    backend.setBlockedUsers([carol.accountIdHex]);
    await vi.waitFor(() => expect(seen).toHaveLength(4));
    expect(seen.map(({ users }) => users.map(({ publicKey }) => publicKey))).toEqual([
      [],
      [bob.accountIdHex],
      [],
      [carol.accountIdHex],
    ]);
    expect(seen.map(({ revision }) => Number(revision))).toEqual([0, 1, 2, 3]);
    stop();
  });

  it("is one account's, and refused for nobody or a closed scope", async () => {
    const { commands, scopeId } = await active();
    expect(await commands.blockUser(scopeId, "nobody")).toMatchObject(refusal("InvalidIdentity"));
    expect(await commands.isUserBlocked(scopeId, "nobody")).toMatchObject(refusal("InvalidIdentity"));
    await unwrap(commands.blockUser(scopeId, carol.accountIdHex));
    const other = await unwrap(commands.activateAccountScope(bob.accountIdHex));
    expect(await unwrap(commands.getBlockedUsers(other.scopeId))).toEqual([]);
    expect(await commands.blockUser(scopeId, carol.accountIdHex)).toMatchObject(refusal("scopeClosed"));
  });

  it("can be uncertain, until the same change is tried again", async () => {
    const { backend, commands, scopeId } = await active();
    backend.fail("blockUser", { code: "BlockPublicationUncertain" });
    expect(await commands.blockUser(scopeId, bob.accountIdHex)).toMatchObject(refusal("BlockPublicationUncertain"));
    expect(await unwrap(commands.isUserBlocked(scopeId, bob.accountIdHex))).toBe(false);
    await unwrap(commands.blockUser(scopeId, bob.accountIdHex));
    expect(await unwrap(commands.isUserBlocked(scopeId, bob.accountIdHex))).toBe(true);
  });
});

describe("a report", () => {
  it("is listed, shown with its message and dismissed", async () => {
    const { commands, scopeId, group, message, report } = await club();
    await report();
    await report("other");
    const first = await unwrap(commands.contentReports(scopeId, group, message, null, 1));
    expect(first.reports).toMatchObject([
      { messageIdHex: message, messageAuthor: alice.accountIdHex, reporter: alice.accountIdHex, reason: "other" },
    ]);
    const second = await unwrap(commands.contentReports(scopeId, group, null, first.nextCursor, 1));
    expect(second).toMatchObject({ reports: [{ reason: "spam", explanation: "look", dismissed: false }], nextCursor: null });
    expect(await unwrap(commands.reportedMessage(scopeId, group, message))).toMatchObject({ plaintext: "bad words" });

    const id = second.reports[0]?.reportIdHex ?? "";
    await unwrap(commands.dismissReports(scopeId, group, [id], "it is fine"));
    const { labels } = await unwrap(commands.reportDismissals(scopeId, group, id, null, 100));
    expect(labels).toMatchObject([{ admin: alice.accountIdHex, explanation: "it is fine" }]);
    const { reports } = await unwrap(commands.contentReports(scopeId, group, null, null, 100));
    expect(reports.map(({ dismissed }) => dismissed)).toEqual([false, true]);
  });

  it("comes from others too", async () => {
    const { backend, commands, scopeId, group, message } = await club();
    backend.receiveReport(group, {
      reportIdHex: "ab".repeat(32),
      messageIdHex: message,
      messageAuthor: alice.accountIdHex,
      reporter: bob.accountIdHex,
      reason: "illegal",
      explanation: "",
      reportedAt: 1,
      dismissed: false,
    });
    const { reports } = await unwrap(commands.contentReports(scopeId, group, null, null, 100));
    expect(reports.map(({ reporter }) => reporter)).toEqual([bob.accountIdHex]);
  });

  it("is refused where Rust refuses it", async () => {
    const { commands, scopeId, group, message, report } = await club();
    await report();
    const missing = "00".repeat(32);
    const of = (id: string) => commands.reportMessage(scopeId, group, id, "spam", "");
    expect(await of(" ")).toMatchObject(refusal("InvalidHex"));
    expect(await of(missing)).toMatchObject(refusal("Runtime"));
    expect(await commands.reportMessage(scopeId, "xx", message, "spam", "")).toMatchObject(refusal("InvalidHex"));
    const dismiss = (ids: string[]) => commands.dismissReports(scopeId, group, ids, "");
    expect(await dismiss([])).toMatchObject(refusal("Runtime"));
    expect(await dismiss([missing])).toMatchObject(refusal("Runtime"));
    expect(await unwrap(commands.reportedMessage(scopeId, group, missing))).toBeNull();
    expect((await unwrap(commands.contentReports(scopeId, group, missing, null, 100))).reports).toEqual([]);
    // Limits outside 1 to 100 are brought inside.
    expect((await unwrap(commands.contentReports(scopeId, group, null, null, 0))).reports).toHaveLength(1);
  });

  it("reaches a moderation team only where there is one", async () => {
    const { backend, commands, scopeId } = await active();
    const submit = (person: string) => commands.submitModerationReport(scopeId, person, "other", "", "blockAndReport");
    expect(await unwrap(commands.moderationReportingAvailable())).toBe(false);
    expect(await submit(bob.accountIdHex)).toMatchObject(refusal("ModerationReportingNotConfigured"));
    backend.setModerationReporting(true);
    expect(await unwrap(commands.moderationReportingAvailable())).toBe(true);
    const outcome = await unwrap(submit(bob.accountIdHex));
    expect(outcome.acceptDisposition).toBe("published");
    expect(await unwrap(submit(bob.accountIdHex))).toEqual(outcome);
    expect(await submit(alice.accountIdHex)).toMatchObject(refusal("CannotReportSelf"));
    expect(await submit("nobody")).toMatchObject(refusal("InvalidReportedPublicKey"));
  });
});

describe("notices", () => {
  it("are read, followed and dismissed, with what is catching up", async () => {
    const { backend, commands, scopeId } = await active();
    const seen: AccountRecoveryStatus[] = [];
    const stop = followSubscription(
      backend,
      (channel) => commands.openRecoveryStatus(scopeId, channel),
      { onSnapshot: (data) => seen.push(data), onUpdate: (data) => seen.push(data), onError: vi.fn() },
    );
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    const notice = { noticeId: "ab".repeat(24), cause: "epochGap" as const, groupIdHex: "02".repeat(16), parkedAtMs: 1 };
    backend.setRecoveryStatus({ notices: [notice], catchingUpGroupIdsHex: [notice.groupIdHex] });
    expect(await unwrap(commands.historyNotices(scopeId))).toEqual([notice]);
    expect(await unwrap(commands.accountRecoveryStatus(scopeId))).toEqual(seen[1]);
    expect(seen[1]).toEqual({ catchingUpGroupIdsHex: [notice.groupIdHex], inboxCatchingUp: false, notices: [notice] });

    expect(await commands.dismissHistoryNotice(scopeId, "xx")).toMatchObject(refusal("InvalidHex"));
    expect(await unwrap(commands.dismissHistoryNotice(scopeId, "cd".repeat(24)))).toBe(false);
    expect(await unwrap(commands.dismissHistoryNotice(scopeId, notice.noticeId))).toBe(true);
    expect(await unwrap(commands.dismissHistoryNotice(scopeId, notice.noticeId))).toBe(false);
    await vi.waitFor(() => expect(seen[2]?.notices).toEqual([]));
    stop();
  });
});

describe("the diagnostics consent", () => {
  it("is the device's: asked for, given and taken back", async () => {
    const { commands, setDiagnosticsConsent } = createFakeBackend();
    // The fake starts as a device that answered; a new install's has not (#947).
    expect(await unwrap(commands.usageDiagnosticsSettings())).toMatchObject({ decision: "declined" });
    setDiagnosticsConsent("acceptanceRequired");
    expect(await unwrap(commands.usageDiagnosticsSettings())).toMatchObject({
      decision: "acceptanceRequired",
      policyRevision: "",
    });
    expect(await unwrap(commands.setUsageDiagnosticsConsent(true))).toMatchObject({ decision: "granted" });
    // Nothing is sent anywhere: this build has no exporters.
    const status = await unwrap(commands.usageDiagnosticsStatus());
    expect(status).toMatchObject({ consent: "granted", telemetry: "unsupportedBuild", productAnalytics: "unsupportedBuild" });
    expect(await unwrap(commands.setUsageDiagnosticsConsent(false))).toMatchObject({ decision: "declined" });
    expect(await unwrap(commands.usageDiagnosticsSettings())).toMatchObject({ decision: "declined" });
  });

  it("is not read while the runtime is suspended, and is given then", async () => {
    const { commands, setRuntimePhase } = createFakeBackend();
    setRuntimePhase("suspended");
    expect(await commands.usageDiagnosticsSettings()).toMatchObject(refusal("runtimeUnavailable"));
    expect(await unwrap(commands.setUsageDiagnosticsConsent(false))).toMatchObject({ decision: "declined" });
  });
});

describe("the real commands", () => {
  it("send their arguments under Rust's names", async () => {
    const calls: unknown[] = [];
    mockIPC((command, args) => void calls.push([command, args]));
    const { commands } = createTauriBackend();
    await commands.blockUser("1", "ab");
    await commands.contentReports("1", "ab", null, "2", 100);
    await commands.dismissReports("1", "ab", ["cd"], "why");
    await commands.submitModerationReport("1", "ab", "spam", "why", "report");
    await commands.setUsageDiagnosticsConsent(true);
    expect(calls).toEqual([
      ["block_user", { scopeId: "1", userAccountIdHex: "ab" }],
      ["content_reports", { scopeId: "1", groupIdHex: "ab", messageIdHex: null, after: "2", limit: 100 }],
      ["dismiss_reports", { scopeId: "1", groupIdHex: "ab", reportIdsHex: ["cd"], explanation: "why" }],
      [
        "submit_moderation_report",
        { scopeId: "1", reportedPubkey: "ab", reason: "spam", explanation: "why", origin: "report" },
      ],
      ["set_usage_diagnostics_consent", { enabled: true }],
    ]);
  });

  it("are typed", () => {
    expectTypeOf<ReturnType<Commands["isUserBlocked"]>>().resolves.toExtend<OpenCommandResult<boolean>>();
    // Too large for a JavaScript number.
    expectTypeOf<BlockListSnapshot["revision"]>().toEqualTypeOf<string>();
  });
});
