// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: AccountsViewTests, SignOutAndWipeTests, IdentityKeyExportPresentationTests, IdentityFormatterTests.
import { describe, expect, it } from "vitest";
import type { AccountAttentionState, WipeOutcome } from "../../../backend/backend";
import { fakeAccount } from "../../../backend/fake";
import { densityMetrics, resolveDensity } from "./density";
import {
  canExit,
  erasePhrase,
  hasExtraSpaces,
  keyExportError,
  matchesPhrase,
  nameOf,
  backgroundUnread,
  rowStatus,
  short,
  switcherAccounts,
  unreadBadge,
} from "./rules";
import { hasCleanupIssues, isClean, shortSubject, signOutReport, stageHasCleanupIssues, wipeReport } from "./wipeReport";

const account = (label: string, signedOut = false) => ({ ...fakeAccount(label, `npub1${label}`, label), signedOut });

describe("the switcher", () => {
  it("has no signed-out profiles, and the active one first", () => {
    const labels = (active: string | null, ...accounts: ReturnType<typeof account>[]) =>
      switcherAccounts(accounts, active).map(({ label }) => label);
    expect(labels("a", account("a"), account("b", true), account("c"))).toEqual(["a", "c"]);
    expect(labels("c", account("a"), account("b"), account("c"))).toEqual(["c", "a", "b"]);
    expect(labels(null, account("a", true), account("b"), account("c"))).toEqual(["b", "c"]);
  });

  it("counts what is unread", () => {
    const state = (unreadCount: number, hasUnread: boolean): AccountAttentionState => ({
      type: "ready", unreadCount, hasUnread, unreadMentionCount: 0, unreadConversations: 0, attentionOnlyConversations: 0, badgeCount: 0,
    });
    expect(unreadBadge(state(3, true))).toBe(3);
    expect(unreadBadge(state(0, false))).toBeNull();
    expect(unreadBadge(state(0, true))).toBe(1);
    expect(unreadBadge(undefined)).toBeNull();
    expect(unreadBadge({ type: "unavailable", reason: "readFailed" })).toBeNull();
  });

  it("adds up what is unread in the profiles other than the active one", () => {
    const ready = (unreadCount: number, hasUnread = unreadCount > 0): AccountAttentionState => ({
      type: "ready", unreadCount, hasUnread, unreadMentionCount: 0, unreadConversations: 0, attentionOnlyConversations: 0, badgeCount: 0,
    });
    const attention = new Map<string, AccountAttentionState>([
      ["aa", ready(9)],
      ["bb", ready(3)],
      // Marked unread by hand counts for one; a count that is not known for nothing.
      ["cc", ready(0, true)],
      ["dd", { type: "unavailable", reason: "preparing" }],
      ["ee", ready(0)],
    ]);
    expect(backgroundUnread(attention, "AA")).toBe(4);
    expect(backgroundUnread(attention, "bb")).toBe(10);
    expect(backgroundUnread(attention, null)).toBe(13);
    expect(backgroundUnread(new Map(), "aa")).toBe(0);
  });

  it("marks a row", () => {
    for (const signedOut of [true, false]) {
      for (const localSigning of [true, false]) expect(rowStatus({ signedOut, localSigning }, true)).toBe("active");
    }
    expect(rowStatus({ signedOut: true, localSigning: false }, false)).toBe("signedOut");
    expect(rowStatus({ signedOut: false, localSigning: false }, false)).toBe("readOnly");
    expect(rowStatus({ signedOut: false, localSigning: true }, false)).toBeNull();
  });
});

describe("a name", () => {
  it("is the profile's, else the short key, never hex", () => {
    const npub = `npub1${"a".repeat(58)}`;
    expect(nameOf({ displayName: " Emil ", npub })).toBe("Emil");
    expect(nameOf({ displayName: " ", npub })).toBe("npub1aaa…aaaaaa");
    expect(nameOf({ displayName: null, npub: null })).toBe("Profile");
  });

  it("is only shortened when that makes it shorter", () => {
    expect(short("12345678901234567")).toBe("12345678901234567");
    expect(short("123456789012345678")).toBe("12345678…345678");
  });
});

describe("the confirmation", () => {
  it("is the exact name to wipe, and nothing to sign out", () => {
    const base = { wiping: true, input: "Emil", name: "Emil", busy: false };
    expect(canExit(base)).toBe(true);
    for (const input of ["emil", " Emil", "Emil ", ""]) expect(canExit({ ...base, input })).toBe(false);
    expect(canExit({ ...base, input: "", name: "" })).toBe(false);
    expect(canExit({ ...base, busy: true })).toBe(false);
    expect(canExit({ ...base, wiping: false, input: "" })).toBe(true);
  });

  it("says when only spaces are too many", () => {
    expect(hasExtraSpaces("Emil ", "Emil")).toBe(true);
    expect(hasExtraSpaces("Emil", "Emil")).toBe(false);
    expect(hasExtraSpaces("Emi ", "Emil")).toBe(false);
    expect(hasExtraSpaces(" ", "")).toBe(false);
  });

  it("is three different words to erase", () => {
    for (const random of [() => 0, () => 0.999, Math.random]) {
      const phrase = erasePhrase(random).split(" ");
      expect(phrase).toHaveLength(3);
      expect(new Set(phrase).size).toBe(3);
    }
    expect(matchesPhrase(" apple bird cloud ", "apple bird cloud")).toBe(true);
    expect(matchesPhrase("apple bird", "apple bird cloud")).toBe(false);
    expect(matchesPhrase("", "")).toBe(false);
  });
});

it("explains a failed export, never with the error's details", () => {
  expect(keyExportError({ code: "EmptyPassphrase" })).toBe("Enter a passphrase.");
  expect(keyExportError({ code: "SecretNotFound", details: "x" })).toBe("This account cannot export a private key.");
  expect(keyExportError({ code: "KeystoreUnavailable", details: "x" })).toBe("The account keystore is unavailable right now.");
  expect(keyExportError({ code: "EncryptionFailed", details: "nsec1secret" })).toBe(
    "Encrypted export failed: Couldn’t encrypt your private key. Please try again.",
  );
});

describe("the report of a wipe", () => {
  const outcome = (change: Partial<WipeOutcome> = {}): WipeOutcome => ({
    groupsLeft: 0, groupLeaveFailures: [], keyPackagesDeleted: 0, keyPackageFailures: [],
    localCleanup: { completed: true, reason: null }, groupsLeftToSiblings: 0, siblingsNotReached: false, ...change,
  });

  it("has the stages in MDK's order, and is clean when nothing remains", () => {
    const report = wipeReport(outcome({ groupsLeft: 3, keyPackagesDeleted: 2 }));
    expect(report.stages.map(({ stage, completed }) => [stage, completed])).toEqual([
      ["leavingGroups", 3],
      ["deletingKeyPackages", 2],
      ["wipingLocalData", null],
    ]);
    expect(isClean(report)).toBe(true);
    expect(isClean(wipeReport(null))).toBe(true);
  });

  it("names what failed by its short id, without the reason", () => {
    const report = wipeReport(
      outcome({
        groupLeaveFailures: [{ groupIdHex: "a".repeat(64), reason: "relay said secret" }],
        keyPackageFailures: [{ eventIdHex: "b".repeat(64), reason: "timeout" }],
        localCleanup: { completed: false, reason: "disk full" },
      }),
    );
    expect(report.stages.map(({ failures }) => failures.map(({ subject }) => subject))).toEqual([
      ["aaaaaaaaaaaa…"],
      ["bbbbbbbbbbbb…"],
      [null],
    ]);
    expect(isClean(report)).toBe(false);
    expect(JSON.stringify(report)).not.toMatch(/secret|timeout|disk/);
    expect(shortSubject("0123456789ab")).toBe("0123456789ab");
    expect(shortSubject("0123456789abc")).toBe("0123456789ab…");
  });

  it("tells of other devices that were not reached, but not of a hand-over alone", () => {
    const unreached = wipeReport(outcome({ siblingsNotReached: true }));
    expect([isClean(unreached), hasCleanupIssues(unreached)]).toEqual([false, true]);
    const handed = wipeReport(outcome({ groupsLeftToSiblings: 3 }));
    expect([isClean(handed), handed.leftToSiblings]).toEqual([true, 3]);
  });

  it("does not claim that data remains when only the list could not be read", () => {
    const report = wipeReport(outcome(), [{ subject: null, kind: "accountRefresh" }]);
    expect([isClean(report), hasCleanupIssues(report)]).toEqual([false, false]);
    expect(report.stages.some(stageHasCleanupIssues)).toBe(false);
    expect(signOutReport([]).wiped).toBe(false);
  });
});

it("has the density's standard for anything unknown", () => {
  expect([null, "x", "compact", "comfortable"].map(resolveDensity)).toEqual(["standard", "standard", "compact", "comfortable"]);
  expect(densityMetrics.compact.chatRowAvatar).toBeLessThan(densityMetrics.comfortable.chatRowAvatar);
});
