// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityViewModel.swift
// (CreateIdentityServicing, IdentitySetupReadinessWaiter)
// What creating an identity needs from the back end. docs/onboarding.md says which command each one is.

export interface IdentityAccount {
  accountRef: string;
  accountIdHex: string;
  signedOut: boolean;
}

/** A profile as it is published (Nostr kind 0). */
export interface ProfileMetadata {
  name: string | null;
  displayName: string | null;
  about: string | null;
  picture: string | null;
  banner: string | null;
  nip05: string | null;
  lud16: string | null;
}

/** A photo ready to be uploaded. */
export interface ProfilePhoto {
  /** Base64. */
  data: string;
  mediaType: string;
  dim: string;
}

export interface CreatedIdentity {
  account: IdentityAccount;
  /** What setup publishes. Not what was asked for when an earlier setup was resumed. */
  profile: ProfileMetadata;
}

/** Every call throws when it fails, with the command's error inside, as `unwrap` does. */
export interface IdentityService {
  listAccounts(): Promise<IdentityAccount[]>;
  loadProfile(accountIdHex: string): Promise<ProfileMetadata | null>;
  /** Removes the account and its data from this device. */
  removeAccount(account: IdentityAccount): Promise<void>;
  createIdentity(profile: ProfileMetadata | null): Promise<CreatedIdentity>;
  /**
   * Until the account can be invited: `waitForReadiness`. `retry` when an earlier attempt was cut short: then MDK is
   * started again first when the setup is still `localReady` or `publishing`, which resumes it.
   */
  waitForSetup(accountRef: string, options: { retry: boolean; signal: AbortSignal }): Promise<void>;
  /** The address of the uploaded photo. */
  uploadPhoto(accountRef: string, photo: ProfilePhoto): Promise<string>;
  publishProfile(accountRef: string, profile: ProfileMetadata): Promise<void>;
  readiness(accountRef: string): Promise<SetupReadiness>;
  /** Its note to self, pinned (#395). Once: one there already is kept. */
  makeNoteToSelf(account: IdentityAccount): Promise<void>;
}

export type SetupReadiness = "initializing" | "localReady" | "publishing" | "networkReady" | "recoveryRequired";

export class SetupWaitError extends Error {
  constructor(readonly reason: "timedOut" | "recoveryRequired") {
    super(reason);
  }
}

export const setupTimeout = 60_000;
export const setupPollInterval = 250;

export interface WaitClock {
  now(): number;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
}

const systemClock: WaitClock = {
  now: () => performance.now(),
  sleep: (milliseconds, signal) =>
    new Promise((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, milliseconds);
      signal.addEventListener("abort", stop, { once: true });
    }),
};

/** Asks until the account is ready on the network. */
export async function waitForReadiness(
  readiness: () => Promise<SetupReadiness>,
  { signal, timeout = setupTimeout, clock = systemClock }: { signal: AbortSignal; timeout?: number; clock?: WaitClock },
): Promise<void> {
  const deadline = clock.now() + timeout;
  for (;;) {
    signal.throwIfAborted();
    const state = await readiness();
    signal.throwIfAborted();
    if (state === "networkReady") return;
    if (state === "recoveryRequired") throw new SetupWaitError("recoveryRequired");
    const left = deadline - clock.now();
    if (left <= 0) throw new SetupWaitError("timedOut");
    await clock.sleep(Math.min(left, setupPollInterval), signal);
  }
}
