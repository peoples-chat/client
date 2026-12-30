// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-iosTests/CreateIdentityOnboardingTests.swift
// (CreateIdentityServiceStub)
// The service in memory, until the commands of #213 and #27 are there. Tests and the browser build use it.
import type { Account, AccountsSource } from "../../app/session";
import { type Gate, openGate } from "../../backend/testing/gate";
import type { IdentityService, ProfileMetadata, SetupReadiness } from "./service";
import { waitForReadiness } from "./service";

export type ServiceCall = Exclude<keyof IdentityService, "waitForSetup">;

export interface FakeIdentityService extends IdentityService {
  accounts: Account[];
  /** The same accounts, for the session. */
  source: AccountsSource;
  profiles: Map<string, ProfileMetadata>;
  /** The accounts that have their note to self: a set, as making it is once however often it is asked for. */
  notesToSelf: Set<string>;
  readinessState: SetupReadiness;
  /** False: it answers as when it resumed an earlier setup, with a profile of its own. */
  keepsInitialProfile: boolean;
  calls: { name: ServiceCall; args: unknown[] }[];
  count(name: ServiceCall): number;
  /** The next calls throw; after it did its work with `late`, as when the answer is lost. */
  fail(name: ServiceCall, options?: { times?: number; late?: boolean; error?: unknown }): void;
  hold(name: ServiceCall): Gate;
}

export const fakeAccount = (accountIdHex: string, displayName = ""): Account => ({
  accountRef: accountIdHex,
  accountIdHex,
  displayName,
  signedOut: false,
});

export function createFakeIdentityService(): FakeIdentityService {
  const failures = new Map<ServiceCall, { times: number; late: boolean; error: unknown }>();
  const gates = new Map<ServiceCall, Gate>();

  async function run<Answer>(name: ServiceCall, args: unknown[], work: () => Answer): Promise<Answer> {
    fake.calls.push({ name, args });
    await gates.get(name)?.pass();
    const failure = failures.get(name);
    if (failure && failure.times > 0) {
      failure.times -= 1;
      if (failure.late) work();
      throw failure.error;
    }
    return work();
  }

  const fake: FakeIdentityService = {
    accounts: [],
    source: { load: async () => [...fake.accounts] },
    profiles: new Map(),
    notesToSelf: new Set(),
    readinessState: "networkReady",
    keepsInitialProfile: true,
    calls: [],
    count: (name) => fake.calls.filter((call) => call.name === name).length,
    fail(name, { times = 1, late = false, error = new Error("failed") } = {}) {
      failures.set(name, { times, late, error });
    },
    hold(name) {
      const gate = openGate();
      gates.set(name, gate);
      return gate;
    },

    listAccounts: () =>
      run("listAccounts", [], () =>
        fake.accounts.map(({ accountRef, accountIdHex, signedOut }) => ({ accountRef, accountIdHex, signedOut })),
      ),
    loadProfile: (id) => run("loadProfile", [id], () => fake.profiles.get(id) ?? null),
    removeAccount: (account) =>
      run("removeAccount", [account], () => {
        fake.accounts = fake.accounts.filter(({ accountIdHex }) => accountIdHex !== account.accountIdHex);
      }),
    createIdentity: (initial) =>
      run("createIdentity", [initial], () => {
        const own: ProfileMetadata = {
          name: "engine-name",
          displayName: "Engine Name",
          about: null,
          picture: null,
          banner: "https://example.com/banner.jpg",
          nip05: "engine@example.com",
          lud16: "engine@example.com",
        };
        const profile = (fake.keepsInitialProfile && initial) || own;
        const id = (fake.accounts.length + 10).toString(16).repeat(64).slice(0, 64);
        const account = fakeAccount(id, profile.displayName ?? "");
        fake.accounts = [...fake.accounts, account];
        fake.profiles.set(id, profile);
        return { account: { accountRef: id, accountIdHex: id, signedOut: false }, profile };
      }),
    readiness: (accountRef) => run("readiness", [accountRef], () => fake.readinessState),
    waitForSetup: (accountRef, { signal }) => waitForReadiness(() => fake.readiness(accountRef), { signal }),
    makeNoteToSelf: (account) =>
      run("makeNoteToSelf", [account], () => {
        fake.notesToSelf.add(account.accountIdHex);
      }),
    uploadPhoto: (accountRef, photo) => run("uploadPhoto", [accountRef, photo], () => "https://example.com/avatar.jpg"),
    publishProfile: (accountRef, profile) =>
      run("publishProfile", [accountRef, profile], () => {
        fake.profiles.set(accountRef, profile);
        fake.accounts = fake.accounts.map((account) =>
          account.accountRef === accountRef ? { ...account, displayName: profile.displayName ?? "" } : account,
        );
      }),
  };
  return fake;
}
