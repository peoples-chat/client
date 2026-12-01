// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift
import type { AccountAttention, ChannelId, CommandError, LocalCleanupReport, RuntimeError, UserProfile } from "../../backend";
import { fakeAccount } from "../accounts";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { newKeys, npub } from "../fixtures";

const cleaned: LocalCleanupReport = { completed: true, reason: null };

export const accounts = (({ accounts: state, runtime, subscriptions }: FakeContext) => {
  type Failed = { status: "error"; error: CommandError | RuntimeError };
  /** As a lease of the runtime, which comes back from the background for what the user asked for. */
  const whileOpen = <Answer>(answer: () => Answer): Answer | Failed => {
    const { phase } = runtime.state();
    if (phase === "failed" || phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
    return answer();
  };
  const unknown = (accountRef: string) => fail({ code: "UnknownAccount", accountRef });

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
    restoreAccount: async (preferredAccountIdHex: string | null) =>
      whileOpen(() => {
        const list = state.list();
        const preferred = subscriptions.active()?.accountIdHex ?? preferredAccountIdHex;
        const signedIn = list.accounts.filter((account) => !account.signedOut);
        const account = signedIn.find((a) => a.accountIdHex === preferred) ?? signedIn[0];
        if (!account) {
          subscriptions.deactivate();
          return ok({ list, next: { type: "onboarding" as const } });
        }
        return ok({ list, next: { type: "switched" as const, scope: subscriptions.activate(account.accountIdHex) } });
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
    login: async (nsec: string) => enterWithKey(nsec),
    loginRecoveringIncompleteSetup: async (nsec: string, acknowledgePossibleKeyPackageOrphan: boolean) =>
      acknowledgePossibleKeyPackageOrphan ? enterWithKey(nsec) : fail({ code: "AccountSetupRecoveryRequired" }),
    signInAccount: async (accountRef: string) =>
      whileOpen(() => {
        const account = state.find(accountRef);
        if (!account) return unknown(accountRef);
        if (account.unlinked) return fail({ code: "AccountUnlinked", accountRef: account.label });
        state.change(account.accountIdHex, { signedOut: false, running: true });
        const scope = state.enter(account.accountIdHex);
        return ok({ account: { ...account, signedOut: false, running: true }, scope });
      }),
    signOut: async (accountRef: string) =>
      whileOpen(() => {
        const account = state.find(accountRef);
        if (!account) return unknown(accountRef);
        const outcome = account.signedOut
          ? null
          : { keyPackagesDeleted: 1, keyPackageFailures: [], localCleanup: cleaned };
        state.change(account.accountIdHex, { signedOut: true, running: false });
        return ok({ outcome, next: state.finish() });
      }),
    removeAccount: async (accountRef: string) =>
      whileOpen(() => {
        const account = state.find(accountRef);
        const wiped = account && (!account.signedOut || account.unlinked);
        if (account) state.remove(account.accountIdHex);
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
    revealNsec: async (accountRef: string) =>
      whileOpen(() => (state.find(accountRef) ? ok("nsec1thisisnotakeyitisonlyshownbythefake") : unknown(accountRef))),
    exportEncryptedSecretKey: async (accountRef: string, passphrase: string) =>
      whileOpen(() => {
        if (!state.find(accountRef)) return unknown(accountRef);
        if (passphrase === "") return fail({ code: "EmptyPassphrase" });
        return ok("ncryptsec1thisisnotakeyitisonlyshownbythefake");
      }),
    openAccountAttention: async (channel: ChannelId) => {
      const signedIn = state.list().accounts.filter((account) => !account.signedOut);
      const snapshot: AccountAttention = {
        accounts: signedIn.map(({ accountIdHex }) => ({
          accountIdHex,
          state: {
            type: "ready",
            unreadCount: 0,
            unreadMentionCount: 0,
            unreadConversations: 0,
            attentionOnlyConversations: 0,
            hasUnread: false,
            badgeCount: 0,
          },
        })),
        applicationBadgeCount: 0,
      };
      return subscriptions.openSubscription(null, channel, snapshot);
    },
  };
}) satisfies FakeArea;
