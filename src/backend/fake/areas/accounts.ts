// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift
import type { BackupWay, ChannelId, CommandError, LocalCleanupReport, RuntimeError, UserProfile } from "../../backend";
import { fakeAccount, fakeAttention } from "../accounts";
import { backupOf, cardOf, changeRecord, type FakeBackupRecord, forgetRecord, recordOf } from "../backups";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { newKeys, npub } from "../fixtures";
import { refused } from "../scoped";
import { fakeProtectedKey, tooShort } from "./key_export";

const cleaned: LocalCleanupReport = { completed: true, reason: null };

export const accounts = (({ accounts: state, runtime, subscriptions, erased, kept, root, emit }: FakeContext) => {
  type Failed = { status: "error"; error: CommandError | RuntimeError };
  /** As a lease of the runtime, which comes back from the background for what the user asked for. */
  const whileOpen = <Answer>(answer: () => Answer): Answer | Failed => {
    const { phase } = runtime.state();
    if (phase === "failed" || phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
    return answer();
  };
  const unknown = (accountRef: string) => fail({ code: "UnknownAccount", accountRef });
  /**
   * As the core: the files pictures were cut from go with any account, the groups' too, its names for others, what it
   * deleted for itself and what is known of its backup.
   */
  const gone = (accountIdHex: string) => {
    state.remove(accountIdHex);
    kept.originals.clear();
    kept.names.delete(accountIdHex.toLowerCase());
    kept.hidden.delete(accountIdHex.toLowerCase());
    forgetRecord(kept.backups, accountIdHex);
  };
  /** As the core's `identity/backup.rs`: a change is told, so the row, the page and the card ask again. */
  const changeBackup = (accountIdHex: string, change: (record: FakeBackupRecord) => FakeBackupRecord) => {
    if (changeRecord(kept.backups, accountIdHex, change)) emit("profileBackupChanged", { accountIdHex });
  };

  const add = (displayName: string | null) => {
    const used = new Set(state.list().accounts.map((account) => account.accountIdHex));
    const key = newKeys.find((id) => !used.has(id));
    if (!key) return null;
    const account = fakeAccount(key, npub(key), displayName);
    state.add(account);
    return account;
  };

  const enterWithKey = (nsec: string) =>
    whileOpen(() => {
      if (!/^nsec1/i.test(nsec.trim())) return fail({ code: "InvalidIdentity", details: "not a private key" });
      const account = add(null);
      if (!account) return fail({ code: "DirectoryLookupIncomplete", account: "" });
      return ok({ account, scope: state.enter(account.accountIdHex) });
    });

  return {
    listAccounts: async () =>
      whileOpen(() => {
        const list = state.list();
        const active = subscriptions.active()?.accountIdHex;
        const signedIn = list.accounts.some((account) => !account.signedOut && account.accountIdHex === active);
        if (active !== undefined && !signedIn) state.finish();
        return ok(list);
      }),
    createIdentity: async (profile: Partial<UserProfile> | null) =>
      whileOpen(() => {
        const name = profile?.displayName?.trim() || profile?.name?.trim() || "Quiet Heron";
        const account = add(name);
        if (!account) return fail({ code: "AccountSetupRetryRequired" });
        return ok({
          account,
          scope: state.enter(account.accountIdHex),
          profile: {
            name: profile?.name ?? name,
            displayName: profile?.displayName ?? name,
            about: profile?.about ?? null,
            picture: profile?.picture ?? null,
            banner: profile?.banner ?? null,
            nip05: profile?.nip05 ?? null,
            lud16: profile?.lud16 ?? null,
          },
          readiness: "localReady" as const,
        });
      }),
    accountSetupReadiness: async (accountRef: string) =>
      whileOpen(() => (state.find(accountRef) ? ok("networkReady" as const) : unknown(accountRef))),
    // The fake's setups are always finished, so there is nothing to resume.
    resumeAccountSetup: async (accountRef: string) =>
      whileOpen(() => (state.find(accountRef) ? ok(false) : unknown(accountRef))),
    loginRecoveringIncompleteSetup: async (nsec: string, acknowledgePossibleKeyPackageOrphan: boolean) =>
      acknowledgePossibleKeyPackageOrphan ? enterWithKey(nsec) : fail({ code: "AccountSetupRecoveryRequired" }),
    signOut: async (accountRef: string) =>
      whileOpen(() => {
        const account = state.find(accountRef);
        if (!account) return unknown(accountRef);
        const outcome = account.signedOut
          ? null
          : { keyPackagesDeleted: 1, keyPackageFailures: [], localCleanup: cleaned };
        state.change(account.accountIdHex, { signedOut: true, running: false });
        return ok({ signedOut: true, outcome, next: state.finish() });
      }),
    removeAccount: async (accountRef: string) =>
      whileOpen(() => {
        const account = state.find(accountRef);
        const wiped = account && (!account.signedOut || account.unlinked);
        if (account) gone(account.accountIdHex);
        return ok({
          removed: true,
          outcome: wiped
            ? {
                groupsLeft: 0,
                groupLeaveFailures: [],
                keyPackagesDeleted: 1,
                keyPackageFailures: [],
                localCleanup: cleaned,
                groupsLeftToSiblings: 0,
                siblingsNotReached: false,
              }
            : null,
          next: state.finish(),
        });
      }),
    removeAccountLocally: async (accountRef: string) =>
      whileOpen(() => {
        const account = state.find(accountRef);
        if (account) gone(account.accountIdHex);
        return ok({ removed: true, outcome: null, next: state.finish() });
      }),
    // As the core: owed from the erase's start until the page says its own storage is empty too.
    appDataErasurePending: async () => kept.erasing,
    finishAppDataErasure: async () => {
      kept.erasing = false;
    },
    eraseAppData: async () => {
      kept.erasing = true;
      // As the back end, which starts a runtime that failed: it needs one to remove the accounts.
      if (runtime.state().phase === "closed") return whileOpen(() => ok(state.finish()));
      for (const account of state.list().accounts) gone(account.accountIdHex);
      kept.names.clear();
      kept.hidden.clear();
      kept.backups.book = {};
      for (const reset of erased) reset();
      return ok(state.finish());
    },
    revealNsec: async (accountRef: string) =>
      whileOpen(() => (state.find(accountRef) ? ok("nsec1thisisnotakeyitisonlyshownbythefake") : unknown(accountRef))),
    exportEncryptedSecretKey: async (accountRef: string, passphrase: string) =>
      whileOpen(() => {
        if (!state.find(accountRef)) return unknown(accountRef);
        return tooShort(passphrase) ?? ok(fakeProtectedKey);
      }),
    openAccountAttention: async (channel: ChannelId) => {
      const signedIn = state.list().accounts.filter((account) => !account.signedOut);
      const unread = signedIn.map(({ accountIdHex }) => state.unreadOf(accountIdHex));
      const states = signedIn.map(({ accountIdHex }, index) => ({
        accountIdHex,
        state: {
          type: "ready" as const,
          unreadCount: unread[index] ?? 0,
          unreadMentionCount: 0,
          unreadConversations: unread[index] ? 1 : 0,
          attentionOnlyConversations: 0,
          hasUnread: (unread[index] ?? 0) > 0,
          badgeCount: unread[index] ?? 0,
        },
      }));
      const shown = () => fakeAttention(states, root.activeAccountId(), unread.reduce((sum, count) => sum + count, 0));
      const opened = subscriptions.openSubscription(null, channel, shown());
      // As the core: another active account tells what is unread elsewhere again.
      let active = root.activeAccountId();
      const stop = root.follow(() => {
        const subId = opened.status === "ok" ? opened.data.subId : null;
        if (subId === null || !subscriptions.openSubscriptions().some((open) => open.subId === subId)) return stop();
        if (root.activeAccountId() === active) return;
        active = root.activeAccountId();
        subscriptions.sendUpdate(subId, shown());
      });
      return opened;
    },
    profileBackup: async (accountIdHex: string) => backupOf(recordOf(kept.backups, accountIdHex)),
    markProfileBackedUp: async (accountIdHex: string, way: BackupWay) => {
      const backedUp = { way, atMs: Date.now() };
      changeBackup(accountIdHex, (record) => ({ ...record, backedUp }));
      return { status: "ok" as const, data: { backedUp } };
    },
    backupCard: async (scopeId: string) => {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      const holdsKey = state.list().accounts.some((one) => one.accountIdHex === accountIdHex && one.localSigning);
      return ok(cardOf(recordOf(kept.backups, accountIdHex), holdsKey, Date.now()));
    },
    backupCardShown: async (scopeId: string) => {
      const accountIdHex = subscriptions.accountOf(scopeId);
      if (accountIdHex === undefined) return refused({ code: "scopeClosed" });
      const at = Date.now();
      changeBackup(accountIdHex, (record) => ({ ...record, offered: [...record.offered, at] }));
      return ok(null);
    },
  };
}) satisfies FakeArea;
