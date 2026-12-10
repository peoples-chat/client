// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift (settledSnapshot)
// One account's setup as its screens drive it. MDK keeps the progress; here is only what was last heard of it.
import {
  type AccountNext,
  type Backend,
  commandErrorOf,
  type OnboardingSnapshot,
  type OnboardingStep,
  type UserProfile,
} from "../../../backend/backend";
import { hasCode, unwrap } from "../../../backend/call";
import { followSubscription } from "../../../backend/subscription";

export type SetupCommand =
  | { type: "advance" }
  | { type: "retry" | "skip" | "useDefaults"; step: OnboardingStep }
  /** The revision and the epoch are those of the snapshot the user saw. */
  | { type: "acknowledge"; revision: string; recoveryEpoch: string | null }
  | { type: "approve"; revision: string; recoveryEpoch: string | null; acceptsInconclusiveCheck: boolean }
  | { type: "cancelRepair" }
  | { type: "searchDefaults" }
  /** On these relays only. */
  | { type: "search"; relays: string[] }
  /** The next two only propose: the proposal is reviewed and approved. */
  | { type: "suggestRepair"; step: OnboardingStep }
  | { type: "proposeRelays"; step: OnboardingStep; reads: string[]; writes: string[] }
  | { type: "saveProfile"; profile: UserProfile };

export type SetupFailure =
  | "settingsChanged"
  | "operation"
  | "updatesStopped"
  | "loadChecks"
  | "closeSignIn"
  | "refreshAccounts"
  /** Every relay refused what was published for its size. The same again fails again. */
  | "tooLarge";

export function operationFailure(error: unknown): SetupFailure {
  if (hasCode(error, "OnboardingActionUnavailable")) return "settingsChanged";
  if (hasCode(error, "EventTooLarge")) return "tooLarge";
  return "operation";
}

export interface SetupState {
  /** The latest. The checklist follows it, also while a command runs. */
  snapshot: OnboardingSnapshot;
  /**
   * The one the running command started from. A step's screen stays on it: what MDK passes through meanwhile looks like
   * failures.
   */
  settled: OnboardingSnapshot;
  running: SetupCommand["type"] | "cancel" | null;
  connected: boolean;
  /** The updates ended or never came, rather than that nobody asked for them yet. */
  connectionFailed: boolean;
  cancelled: boolean;
  /** Chats are being opened. */
  opening: boolean;
  failure: SetupFailure | null;
  /** The step whose screen is shown in place of the checklist. */
  reviewing: OnboardingStep | null;
  /**
   * The person was asked something while this setup was shown: a step to review, a failure, or to check again. Until then
   * the chats open without a press once every check passed (#433).
   */
  asked: boolean;
}

/** Something waits for the person rather than for MDK. */
export function waitsForPerson(state: SetupState): boolean {
  if (state.failure !== null || state.cancelled || state.reviewing !== null) return true;
  const { snapshot } = state;
  if (!state.connected || state.running !== null || snapshot.ready || snapshot.cancellationPending) return false;
  // A step that is not done, with nothing running: one to review, or checks that stopped.
  return snapshot.steps.some(({ status }) => status !== "passed" && status !== "skipped");
}

export const isDurablyReady = ({ ready, cancellationPending }: OnboardingSnapshot): boolean =>
  ready && !cancellationPending;

export const canFinish = (state: SetupState): boolean =>
  state.running === null &&
  !state.opening &&
  !state.cancelled &&
  state.connected &&
  state.failure === null &&
  isDurablyReady(state.snapshot);

/** Nobody was asked anything, and the chats can be opened: they open without a press. */
export const opensByItself = (state: SetupState): boolean => !state.asked && canFinish(state);

export interface AccountSetupOptions {
  backend: Backend;
  account: { accountRef: string; accountIdHex: string };
  snapshot: OnboardingSnapshot;
  /** Whether devices can be linked after the setup; then the notice about this device is not shown. */
  linksDevices?: boolean;
  log?: (message: string) => void;
}

export function createAccountSetup({
  backend,
  account,
  snapshot,
  linksDevices = false,
  log = console.error,
}: AccountSetupOptions) {
  const { commands } = backend;
  const { accountRef, accountIdHex } = account;
  let state: SetupState = {
    snapshot,
    settled: snapshot,
    running: null,
    connected: false,
    connectionFailed: false,
    cancelled: false,
    opening: false,
    failure: null,
    reviewing: null,
    asked: false,
  };
  const listeners = new Set<() => void>();
  /** Changes with every connection: what belongs to an earlier one changes nothing any more. */
  let session = 0;
  let stopFollowing: (() => void) | null = null;
  let operation: Promise<unknown> = Promise.resolve();

  function set(change: Partial<SetupState>) {
    const next = { ...state, ...change };
    if (next.running === null) next.settled = next.snapshot;
    if (!next.asked && waitsForPerson(next)) next.asked = true;
    state = next;
    for (const listener of [...listeners]) listener();
  }

  /** Not what is older, or from another recovery: an answer can be older than what came meanwhile. */
  const isCurrent = (next: OnboardingSnapshot) =>
    next.accountIdHex === accountIdHex &&
    next.recoveryEpoch === state.snapshot.recoveryEpoch &&
    BigInt(next.revision) >= BigInt(state.snapshot.revision);

  function apply(next: OnboardingSnapshot) {
    if (isCurrent(next)) set({ snapshot: next });
  }

  function perform(command: SetupCommand): Promise<OnboardingSnapshot> {
    switch (command.type) {
      case "advance":
        return unwrap(commands.advanceOnboarding(accountRef, linksDevices));
      case "retry":
        return unwrap(commands.retryOnboardingStep(accountRef, command.step));
      case "skip":
        return unwrap(commands.continueOnboardingWithout(accountRef, command.step));
      case "useDefaults":
        return unwrap(commands.useOnboardingRecommendedRelays(accountRef, command.step));
      case "acknowledge":
        return unwrap(commands.acknowledgeOnboardingSingleDevice(accountRef, command.revision, command.recoveryEpoch));
      case "approve":
        return unwrap(
          commands.approveOnboardingRepair(
            accountRef,
            command.revision,
            command.recoveryEpoch,
            command.acceptsInconclusiveCheck,
          ),
        );
      case "cancelRepair":
        return unwrap(commands.cancelOnboardingRepair(accountRef));
      case "searchDefaults":
        return unwrap(commands.searchOnboardingDefaultRelays(accountRef));
      case "search":
        return unwrap(commands.setOnboardingDiscoveryRelays(accountRef, command.relays));
      case "suggestRepair":
        return unwrap(commands.proposeOnboardingRelayRepair(accountRef, command.step));
      case "proposeRelays":
        return unwrap(commands.proposeOnboardingRelays(accountRef, command.step, command.reads, command.writes));
      case "saveProfile":
        return unwrap(commands.saveOnboardingProfile(accountRef, command.profile));
    }
  }

  async function run(command: SetupCommand, own: number) {
    let current: SetupCommand["type"] = command.type;
    try {
      const answer = await perform(command);
      if (own !== session) return;
      apply(answer);
      if (command.type !== "advance" && !state.snapshot.ready && !state.snapshot.cancellationPending) {
        current = "advance";
        // The command is done, so a screen shows what it led to.
        set({ running: current, settled: state.snapshot });
        const advanced = await perform({ type: "advance" });
        if (own !== session) return;
        apply(advanced);
      }
      set({ running: null });
    } catch (error) {
      log(`Setup ${current} failed code=${commandErrorOf(error)?.code ?? "other"}`);
      if (own === session) set({ running: null, failure: operationFailure(error) });
    }
  }

  /** One at a time. Whether it was done. */
  async function send(command: SetupCommand): Promise<boolean> {
    if (state.running !== null || !state.connected || state.opening || state.cancelled) return false;
    const own = session;
    set({ running: command.type, settled: state.snapshot, failure: null });
    const work = run(command, own);
    operation = work;
    await work;
    return own === session && state.failure === null;
  }

  function disconnected(failure: SetupFailure) {
    // Cancelling closes it first.
    if (state.running === "cancel" || state.cancelled) return;
    set({ connected: false, connectionFailed: true, failure });
  }

  function suspend() {
    session += 1;
    stopFollowing?.();
    stopFollowing = null;
    set({ connected: false, connectionFailed: false, running: null });
  }

  /** Leaves the sign-in at any step. The account stays here, signed out. */
  async function cancel(): Promise<AccountNext | null> {
    if (state.running !== null || state.opening || state.cancelled) return null;
    const own = session;
    set({ running: "cancel", settled: state.snapshot, failure: null, reviewing: null });
    const work = unwrap(commands.cancelOnboarding(accountRef));
    operation = work.catch(() => {});
    try {
      const { next } = await work;
      suspend();
      set({ cancelled: true });
      return next;
    } catch (error) {
      log(`Setup cancel failed code=${commandErrorOf(error)?.code ?? "other"}`);
      // Its scope was closed for it: only the cancellation, or a new connection, goes on.
      if (own === session) {
        suspend();
        set({ failure: "closeSignIn" });
      }
      return null;
    }
  }

  const model = {
    accountRef,
    accountIdHex,
    linksDevices,
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    apply,
    send,
    suspend,
    cancel,

    /** Follows the setup, and goes on with it. Again after it was lost. */
    async connect() {
      if (state.cancelled) return;
      suspend();
      const own = session;
      const current = () => own === session;
      // MDK goes on with what was sent before.
      await operation;
      if (!current()) return;
      let scopeId: string;
      try {
        ({ scopeId } = await unwrap(commands.activateAccountScope(accountIdHex)));
      } catch {
        if (current()) disconnected("loadChecks");
        return;
      }
      if (!current()) return;
      let wasOpen = false;
      stopFollowing = followSubscription<OnboardingSnapshot>(
        backend,
        (channel) => commands.openOnboarding(scopeId, channel),
        {
          onSnapshot(opened) {
            wasOpen = true;
            apply(opened);
            const { ready, cancellationPending } = state.snapshot;
            const advancing = !ready && !cancellationPending && !state.opening;
            // Connected and checking at once: in between, nothing waits for the person.
            set({ connected: true, connectionFailed: false, failure: null, ...(advancing ? { running: "advance" } : {}) });
            if (cancellationPending) void cancel();
            else if (advancing) operation = run({ type: "advance" }, own);
          },
          onUpdate(update) {
            apply(update);
            if (!state.connected) set({ connected: true, connectionFailed: false, failure: null });
          },
          onError: () => disconnected(wasOpen ? "updatesStopped" : "loadChecks"),
          onScopeClosed: () => disconnected("updatesStopped"),
        },
      );
    },

    review(step: OnboardingStep | null) {
      set({ reviewing: step });
    },

    /** Opens the chats with `enter`. It stays on the checklist until that worked. */
    async finish(enter: () => Promise<void>): Promise<boolean> {
      if (!canFinish(state)) return false;
      set({ opening: true });
      try {
        await enter();
        return true;
      } catch {
        set({ opening: false, failure: "refreshAccounts" });
        return false;
      }
    },
  };
  return model;
}

export type AccountSetup = ReturnType<typeof createAccountSetup>;
