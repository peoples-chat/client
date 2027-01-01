// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-macTests/Support/OnboardingFixtures.swift and the rules
// of MDK v0.19.0's crates/marmot-app/src/runtime/onboarding.rs.
// The saved account setups, as MDK keeps them.
import type {
  OnboardingAction,
  OnboardingRepairProposal,
  OnboardingSnapshot,
  OnboardingStatus,
  OnboardingStep,
  OnboardingStepState,
} from "../backend";
import { type FakeSetup, type FakeStep, planned, plannedStep } from "./plans";
import { type FakeProposal, fakeDefaultRelays, shownProposal } from "./relays";

export interface FakeOnboarding {
  /**
   * Replaces an account's saved setup, and tells who follows it. `"recoveryRequired"` is one that cannot be read, and
   * `null` none.
   */
  setOnboarding(accountIdHex: string, setup: OnboardingSnapshot | "recoveryRequired" | null): void;
  /** The system's clipboard, as Apple's systems count its changes. `copy` is the user copying something. */
  clipboard: FakeClipboard;
}

export interface FakeClipboard {
  text: string | null;
  changes: number;
  copy(text: string): void;
}

function createFakeClipboard(): FakeClipboard {
  return {
    text: null,
    changes: 0,
    copy(text) {
      this.changes += 1;
      this.text = text;
    },
  };
}

/** Who follows a setup: a subscription, or the fake's account setup. */
export interface FakeFollower {
  update(snapshot: OnboardingSnapshot): void;
  /** The setup was removed, reset or cancelled. */
  end(): void;
}

export interface FakeOnboardingState extends FakeOnboarding {
  get(accountIdHex: string): OnboardingSnapshot | "recoveryRequired" | null;
  /** An account's setup, when it can be read and is not being cancelled. */
  live(accountIdHex: string): OnboardingSnapshot | null;
  /** Whether its setup was cancelled or reset. */
  wasEnded(accountIdHex: string): boolean;
  begin(accountIdHex: string): OnboardingSnapshot;
  /** Saves a change under the next revision, and tells who follows it. */
  save(accountIdHex: string, change: Partial<FakeSetup>): OnboardingSnapshot;
  cancel(accountIdHex: string): void;
  recover(accountIdHex: string): string;
  follow(accountIdHex: string, follower: FakeFollower): void;
}

const steps: OnboardingStep[] = ["profile", "follows", "relays", "inboxRelays", "singleDevice", "keyPackage"];

/** What MDK offers for a step with that status and no proposal. */
function offered(step: OnboardingStep, status: OnboardingStatus): OnboardingAction[] {
  const asks = status === "needsInput";
  if (asks && step === "singleDevice") {
    return ["continueAnyway", "cancelOnboarding", "retry", "editDiscoveryRelays"];
  }
  const actions: OnboardingAction[] = [];
  if (asks || status === "retryableFailure") {
    actions.push("retry", "editDiscoveryRelays");
    if (step === "profile" || step === "follows") actions.push("continueWithout");
    if (asks && step === "profile") actions.push("editProfile");
    if (asks && step === "follows") actions.push("editFollows");
    if (asks && (step === "relays" || step === "inboxRelays")) actions.push("useRecommendedRelays", "editRelays");
  }
  if (status === "waitingForSigner") actions.push("reconnectSigner", "retry");
  if (status === "passed" || status === "skipped") actions.push("retry");
  return [...actions, "cancelOnboarding"];
}

/** A step as MDK saves it, with what the core adds. */
export function fakeOnboardingStep(
  step: OnboardingStep,
  status: OnboardingStatus,
  change: Partial<FakeStep> = {},
): OnboardingStepState {
  const checked = status !== "pending" && status !== "checking";
  const checkedAt = checked ? 1_790_000_000 : null;
  return plannedStep({ step, status, findings: [], actions: offered(step, status), checkedAt, ...change });
}

/** A saved setup. The steps that are not named wait. */
export function fakeOnboarding(
  accountIdHex: string,
  statuses: Partial<Record<OnboardingStep, OnboardingStatus>> = {},
  change: Partial<FakeSetup> = {},
): OnboardingSnapshot {
  const states = steps.map((step) => fakeOnboardingStep(step, statuses[step] ?? "pending"));
  return planned({
    accountIdHex,
    recoveryEpoch: null,
    revision: "1",
    ready: isReady(states),
    steps: states,
    proposal: null,
    singleDeviceNotice: null,
    cancellationPending: false,
    defaultRelays: fakeDefaultRelays(),
    ...change,
  });
}

/** A proposal for a step, as of a revision. */
export function fakeOnboardingProposal(
  step: OnboardingStep,
  revision: string,
  change: Partial<FakeProposal> = {},
): OnboardingRepairProposal {
  return shownProposal({
    step,
    revision,
    previousEventId: null,
    readRelays: [],
    writeRelays: [],
    profile: null,
    follows: null,
    relayRepair: null,
    inconclusive: false,
    ...change,
  });
}

export const isComplete = ({ status }: FakeStep): boolean => status === "passed" || status === "skipped";

const isReady = (states: FakeStep[]) => states.every(isComplete);

/** The steps with one of them changed. */
export function withStep(
  snapshot: OnboardingSnapshot,
  step: OnboardingStep,
  status: OnboardingStatus,
  change: Partial<FakeStep> = {},
): OnboardingStepState[] {
  return snapshot.steps.map((state) => (state.step === step ? fakeOnboardingStep(step, status, change) : state));
}

export function createFakeOnboarding(): FakeOnboardingState {
  const setups = new Map<string, OnboardingSnapshot | "recoveryRequired">();
  /** What a cancelled or reset setup leaves behind for the next one. */
  const last = new Map<string, { revision: string; recoveryEpoch: string | null }>();
  const followers = new Map<string, FakeFollower[]>();
  let recoveries = 0;

  const tell = (accountIdHex: string, snapshot: OnboardingSnapshot) => {
    for (const follower of followers.get(accountIdHex) ?? []) follower.update(snapshot);
  };
  const end = (accountIdHex: string) => {
    for (const follower of followers.get(accountIdHex) ?? []) follower.end();
    followers.delete(accountIdHex);
  };
  const store = (setup: FakeSetup) => {
    const snapshot = planned(setup);
    setups.set(snapshot.accountIdHex, snapshot);
    tell(snapshot.accountIdHex, snapshot);
    return snapshot;
  };

  const state: FakeOnboardingState = {
    clipboard: createFakeClipboard(),
    setOnboarding(accountIdHex, setup) {
      if (setup === null || setup === "recoveryRequired") {
        end(accountIdHex);
        if (setup) setups.set(accountIdHex, setup);
        else setups.delete(accountIdHex);
      } else {
        store(setup);
      }
    },
    get: (accountIdHex) => setups.get(accountIdHex) ?? null,
    live(accountIdHex) {
      const setup = setups.get(accountIdHex);
      return !setup || setup === "recoveryRequired" || setup.cancellationPending ? null : setup;
    },
    wasEnded: (accountIdHex) => last.has(accountIdHex) && !setups.has(accountIdHex),
    begin(accountIdHex) {
      const before = last.get(accountIdHex);
      return store(
        fakeOnboarding(accountIdHex, {}, {
          revision: String(BigInt(before?.revision ?? "0") + 1n),
          recoveryEpoch: before?.recoveryEpoch ?? null,
        }),
      );
    },
    save(accountIdHex, change) {
      const setup = setups.get(accountIdHex);
      if (!setup || setup === "recoveryRequired") throw new Error("the account has no setup to change");
      const next = { ...setup, ...change, revision: String(BigInt(setup.revision) + 1n) };
      return store({ ...next, ready: isReady(next.steps) });
    },
    cancel(accountIdHex) {
      const setup = setups.get(accountIdHex);
      if (!setup || setup === "recoveryRequired") return;
      last.set(accountIdHex, { revision: String(BigInt(setup.revision) + 1n), recoveryEpoch: setup.recoveryEpoch });
      state.setOnboarding(accountIdHex, null);
    },
    recover(accountIdHex) {
      recoveries += 1;
      const recoveryEpoch = recoveries.toString(16).padStart(64, "0");
      last.set(accountIdHex, { revision: "0", recoveryEpoch });
      state.setOnboarding(accountIdHex, null);
      return recoveryEpoch;
    },
    follow(accountIdHex, follower) {
      followers.set(accountIdHex, [...(followers.get(accountIdHex) ?? []), follower]);
    },
  };
  return state;
}
