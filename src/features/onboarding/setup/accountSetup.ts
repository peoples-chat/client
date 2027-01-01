// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift (settledSnapshot)
// One account's setup as its screens show it. The core runs it (`openAccountSetup`, `sendAccountSetup`); here is what
// the screen adds: whether the updates reach it, the step it shows, whether the person was asked, the chats opening.
import type {
  AccountNext,
  Backend,
  OnboardingSnapshot,
  OnboardingStep,
  SetupCommand,
  SetupFailure as CoreFailure,
  SetupView,
} from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { followSubscription } from "../../../backend/subscription";

export type { SetupCommand };

export type SetupFailure =
  | CoreFailure
  /** The updates ended. */
  | "updatesStopped"
  /** The updates never came. */
  | "loadChecks"
  /** The chats could not be opened. */
  | "refreshAccounts";

export interface SetupState {
  /** The latest. The checklist follows it, also while a command runs. */
  snapshot: OnboardingSnapshot;
  /**
   * The one the running command started from. A step's screen stays on it: what MDK passes through meanwhile looks like
   * failures.
   */
  settled: OnboardingSnapshot;
  running: SetupView["running"];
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
  /** Something waits for the person rather than for MDK. */
  waitsForPerson: boolean;
  /** The chats can be opened. */
  canFinish: boolean;
  /** The step that waits for the person, once nothing runs. */
  review: OnboardingStep | null;
  /** The checks stopped before a step that waits or is being checked, with nothing running or failed. */
  needsCheckAgain: boolean;
}

export const isDurablyReady = ({ ready, cancellationPending }: OnboardingSnapshot): boolean =>
  ready && !cancellationPending;

/** Nobody was asked anything, and the chats can be opened: they open without a press. */
export const opensByItself = (state: SetupState): boolean => !state.asked && state.canFinish;

export interface AccountSetupOptions {
  backend: Backend;
  account: { accountRef: string; accountIdHex: string };
  snapshot: OnboardingSnapshot;
  /** Whether devices can be linked after the setup; then the notice about this device is not shown. */
  linksDevices?: boolean;
}

/** What the core's setup is before the screen heard of it. */
const unheard = (snapshot: OnboardingSnapshot): SetupView => ({
  version: "0",
  snapshot,
  settled: snapshot,
  running: null,
  connected: false,
  cancelled: false,
  failure: null,
  waitsForPerson: false,
  canFinish: false,
  review: null,
  needsCheckAgain: false,
});

export function createAccountSetup({ backend, account, snapshot, linksDevices = false }: AccountSetupOptions) {
  const { commands } = backend;
  const { accountRef, accountIdHex } = account;
  let view = unheard(snapshot);
  /** The screen follows the core's setup. */
  let following = false;
  /** What failed here rather than in the core. */
  let lost: Exclude<SetupFailure, CoreFailure> | null = null;
  let opening = false;
  let reviewing: OnboardingStep | null = null;
  let asked = false;
  /** Sent, and not answered yet: it shows as running from the snapshot it was sent from until the core took it. */
  let sending: { running: NonNullable<SetupView["running"]>; from: OnboardingSnapshot } | null = null;
  /** Changes with every connection: what belongs to an earlier one changes nothing any more. */
  let session = 0;
  let stopFollowing: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const connectionLost = () => lost === "updatesStopped" || lost === "loadChecks";

  function compose(): SetupState {
    // While the screen does not follow it, nothing runs for the screen and nothing of it waits.
    const live = following && !connectionLost();
    const pending = view.running === null ? sending : null;
    const running = pending?.running ?? (live || view.running === "cancel" ? view.running : null);
    const failure = lost ?? (pending ? null : view.failure);
    // What the core says of its own state holds while the screen adds nothing to it.
    const still = live && running === null;
    return {
      snapshot: view.snapshot,
      settled: pending?.from ?? (live ? view.settled : view.snapshot),
      running,
      connected: live && view.connected,
      connectionFailed: connectionLost(),
      cancelled: view.cancelled,
      opening,
      failure,
      reviewing,
      asked,
      waitsForPerson:
        reviewing !== null ||
        lost !== null ||
        (pending ? false : live ? view.waitsForPerson : view.failure !== null || view.cancelled),
      canFinish: live && !opening && lost === null && !pending && view.canFinish,
      review: still ? view.review : null,
      needsCheckAgain: still && failure === null && view.needsCheckAgain,
    };
  }

  let state = compose();
  function changed() {
    state = compose();
    if (!asked && state.waitsForPerson) {
      asked = true;
      state = compose();
    }
    for (const listener of [...listeners]) listener();
  }

  /** The core's view, unless a newer one came already. */
  function show(next: SetupView) {
    if (BigInt(next.version) >= BigInt(view.version)) view = next;
    changed();
  }

  function stop() {
    session += 1;
    stopFollowing?.();
    stopFollowing = null;
    following = false;
  }

  function disconnected(failure: "updatesStopped" | "loadChecks") {
    // Cancelling closes it first.
    if (state.running === "cancel" || view.cancelled) return;
    lost = failure;
    changed();
  }

  function suspend() {
    stop();
    if (lost === "updatesStopped" || lost === "loadChecks") lost = null;
    changed();
  }

  /** What was sent is answered. */
  function answered(next: SetupView | null) {
    sending = null;
    show(next ?? view);
  }

  /** One at a time. Whether it was done. */
  async function send(command: SetupCommand): Promise<boolean> {
    if (state.running !== null || !state.connected || opening || view.cancelled) return false;
    const own = session;
    sending = { running: command.type, from: state.snapshot };
    lost = null;
    changed();
    const sent = await unwrap(commands.sendAccountSetup(accountIdHex, command)).catch(() => null);
    answered(sent?.view ?? null);
    return sent !== null && sent.done && own === session;
  }

  /** Leaves the sign-in at any step. The account stays here, signed out. */
  async function cancel(): Promise<AccountNext | null> {
    if (state.running !== null || opening || view.cancelled) return null;
    sending = { running: "cancel", from: state.snapshot };
    reviewing = null;
    lost = null;
    changed();
    const { next, view: after } = await unwrap(commands.cancelAccountSetup(accountIdHex)).catch(() => ({
      next: null,
      view,
    }));
    // Its scope was closed for it, either way: only the cancellation, or a new connection, goes on.
    if (after.cancelled || after.failure === "closeSignIn") stop();
    answered(after);
    return next;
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
    suspend,
    send,
    cancel,

    /** Shows the setup as the core read it again, while the screen does not follow it too. */
    apply: show,

    /** Follows the setup, and goes on with it. Again after it was lost. */
    async connect() {
      if (view.cancelled) return;
      suspend();
      const own = session;
      const current = () => own === session;
      // A connection replaced at once, as React's development run of the effects does, asks for nothing.
      await Promise.resolve();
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
      stopFollowing = followSubscription<SetupView>(
        backend,
        (channel) => commands.openAccountSetup(scopeId, linksDevices, channel),
        {
          onSnapshot(opened) {
            wasOpen = true;
            following = true;
            lost = null;
            view = opened;
            changed();
            if (opened.snapshot.cancellationPending) void cancel();
          },
          onUpdate(next) {
            // What comes after all is heard again.
            if (connectionLost()) lost = null;
            show(next);
          },
          onError: () => disconnected(wasOpen ? "updatesStopped" : "loadChecks"),
          onScopeClosed: () => disconnected("updatesStopped"),
        },
      );
    },

    review(step: OnboardingStep | null) {
      reviewing = step;
      changed();
    },

    /** Opens the chats with `enter`. It stays on the checklist until that worked. */
    async finish(enter: () => Promise<void>): Promise<boolean> {
      if (!state.canFinish) return false;
      opening = true;
      changed();
      try {
        await enter();
        return true;
      } catch {
        opening = false;
        lost = "refreshAccounts";
        changed();
        return false;
      }
    },
  };
  return model;
}

export type AccountSetup = ReturnType<typeof createAccountSetup>;
