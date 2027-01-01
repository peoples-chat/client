// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift and
// whitenoise-mac/whitenoise-mac/Features/Onboarding/OnboardingCoordinator.swift (settledSnapshot)
// The fake's copy of the core's account setup (core/crates/domain/src/identity/onboarding/setup.rs, and its runner in
// api/onboarding.rs). It sends its commands through the fake's own, so that a test can hold or fail one.
import type {
  ChannelId,
  Commands,
  OnboardingSnapshot,
  OpenResult,
  SetupCancelled,
  SetupCommand,
  SetupFailure,
  SetupRunning,
  SetupSent,
  SetupView,
} from "../backend";
import { hasCode, unwrap } from "../call";
import { fail, ok } from "./context";
import type { FakeOnboardingState } from "./onboarding";
import type { FakeSetupMachines } from "./root";
import { checksStopped, stepToReview } from "./plans";
import { type FakeSubscriptionState, WINDOW_IN_FLIGHT } from "./subscriptions";

interface Machine {
  accountIdHex: string;
  snapshot: OnboardingSnapshot;
  settled: OnboardingSnapshot;
  running: SetupRunning | null;
  connected: boolean;
  cancelled: boolean;
  failure: SetupFailure | null;
  linksDevices: boolean;
  session: number;
  version: number;
  /** The subscription of the screen that follows it. */
  subId: string | null;
  /** What was sent last: the next waits for it. */
  operation: Promise<void>;
}

const unavailable = fail({ code: "OnboardingActionUnavailable" });

const failureOf = (error: unknown): SetupFailure =>
  hasCode(error, "OnboardingActionUnavailable")
    ? "settingsChanged"
    : hasCode(error, "EventTooLarge")
      ? "tooLarge"
      : "operation";

function waitsForPerson(machine: Machine): boolean {
  if (machine.failure !== null || machine.cancelled) return true;
  const { snapshot } = machine;
  if (!machine.connected || machine.running !== null || snapshot.ready || snapshot.cancellationPending) return false;
  return snapshot.steps.some(({ status }) => status !== "passed" && status !== "skipped");
}

const view = (machine: Machine): SetupView => ({
  version: String(machine.version),
  snapshot: machine.snapshot,
  settled: machine.settled,
  running: machine.running,
  connected: machine.connected,
  cancelled: machine.cancelled,
  failure: machine.failure,
  waitsForPerson: waitsForPerson(machine),
  canFinish:
    machine.running === null &&
    !machine.cancelled &&
    machine.connected &&
    machine.failure === null &&
    machine.snapshot.ready &&
    !machine.snapshot.cancellationPending,
  review: stepToReview(machine.snapshot, machine.running !== null, machine.connected),
  needsCheckAgain:
    machine.connected &&
    machine.running === null &&
    machine.failure === null &&
    !machine.cancelled &&
    checksStopped(machine.snapshot),
});

const isCurrent = (machine: Machine, next: OnboardingSnapshot) =>
  next.accountIdHex === machine.snapshot.accountIdHex &&
  next.recoveryEpoch === machine.snapshot.recoveryEpoch &&
  BigInt(next.revision) >= BigInt(machine.snapshot.revision);

function leave(machine: Machine) {
  machine.session += 1;
  machine.connected = false;
  machine.running = null;
}

export function createFakeAccountSetups(
  onboarding: FakeOnboardingState,
  subscriptions: FakeSubscriptionState,
  commands: () => Commands,
  known: FakeSetupMachines = {},
) {
  const machines = new Map<string, Machine>();
  known.find = (accountIdHex) => machines.get(accountIdHex);

  function change<T>(machine: Machine, changing: () => T): T {
    const answer = changing();
    if (machine.running === null) machine.settled = machine.snapshot;
    machine.version += 1;
    const shown = view(machine);
    if (machine.subId !== null) subscriptions.sendUpdate(machine.subId, { latest: () => shown });
    return answer;
  }

  /** The screen closed its subscription: the core hears of it when the subscription's source is dropped. */
  function seen(machine: Machine) {
    const { subId } = machine;
    if (subId === null || subscriptions.openSubscriptions().some((it) => it.subId === subId)) return;
    machine.subId = null;
    change(machine, () => leave(machine));
  }

  function machineOf(snapshot: OnboardingSnapshot): Machine {
    const found = machines.get(snapshot.accountIdHex);
    if (found) return found;
    const machine: Machine = {
      accountIdHex: snapshot.accountIdHex,
      snapshot,
      settled: snapshot,
      running: null,
      connected: false,
      cancelled: false,
      failure: null,
      linksDevices: false,
      session: 0,
      version: 0,
      subId: null,
      operation: Promise.resolve(),
    };
    machines.set(snapshot.accountIdHex, machine);
    onboarding.follow(snapshot.accountIdHex, {
      update: (next) => change(machine, () => isCurrent(machine, next) && void (machine.snapshot = next)),
      end() {
        const { subId } = machine;
        if (subId === null) return;
        machine.subId = null;
        subscriptions.endSubscription(subId);
        change(machine, () => leave(machine));
      },
    });
    return machine;
  }

  const found = (accountIdHex: string) => {
    const machine = machines.get(accountIdHex);
    if (machine) seen(machine);
    return machine;
  };

  function answered(machine: Machine, session: number, next: OnboardingSnapshot): boolean {
    return change(machine, () => {
      const own = machine.session === session;
      if (own && isCurrent(machine, next)) machine.snapshot = next;
      return own;
    });
  }

  function perform(machine: Machine, command: SetupCommand) {
    const id = machine.accountIdHex;
    const all = commands();
    switch (command.type) {
      case "advance":
        return unwrap(all.advanceOnboarding(id, machine.linksDevices));
      case "retry":
        return unwrap(all.retryOnboardingStep(id, command.step));
      case "skip":
        return unwrap(all.continueOnboardingWithout(id, command.step));
      case "useDefaults":
        return unwrap(all.useOnboardingRecommendedRelays(id, command.step));
      case "acknowledge":
        return unwrap(all.acknowledgeOnboardingSingleDevice(id, command.revision, command.recoveryEpoch ?? null));
      case "approve":
        return unwrap(
          all.approveOnboardingRepair(
            id,
            command.revision,
            command.recoveryEpoch ?? null,
            command.acceptsInconclusiveCheck,
          ),
        );
      case "cancelRepair":
        return unwrap(all.cancelOnboardingRepair(id));
      case "searchDefaults":
        return unwrap(all.searchOnboardingDefaultRelays(id));
      case "search":
        return unwrap(all.setOnboardingDiscoveryRelays(id, command.relays));
      case "suggestRepair":
        return unwrap(all.proposeOnboardingRelayRepair(id, command.step));
      case "proposeRelays":
        return unwrap(all.proposeOnboardingRelays(id, command.step, command.reads, command.writes));
      case "saveProfile":
        return unwrap(all.saveOnboardingProfile(id, command.profile));
    }
  }

  async function run(machine: Machine, session: number, command: SetupCommand) {
    const before = machine.operation;
    let done = () => {};
    machine.operation = new Promise((resolve) => (done = resolve));
    await before;
    try {
      const answer = await perform(machine, command);
      if (answered(machine, session, answer) && command.type !== "advance") {
        const goesOn = change(machine, () => {
          const goes = machine.session === session && !machine.snapshot.ready && !machine.snapshot.cancellationPending;
          if (goes) {
            machine.running = "advance";
            machine.settled = machine.snapshot;
          }
          return goes;
        });
        if (goesOn) answered(machine, session, await perform(machine, { type: "advance" }));
      }
      change(machine, () => {
        if (machine.session === session) {
          machine.running = null;
          machine.failure = null;
        }
      });
    } catch (error) {
      change(machine, () => {
        if (machine.session === session) {
          machine.running = null;
          machine.failure = failureOf(error);
        }
      });
    } finally {
      done();
    }
  }

  return {
    async openAccountSetup(scopeId: string, linksDevices: boolean, channel: ChannelId): Promise<OpenResult<SetupView>> {
      const active = subscriptions.active();
      if (active?.scopeId !== scopeId) return { status: "error", error: { code: "scopeClosed" } };
      const saved = onboarding.get(active.accountIdHex);
      if (!saved || saved === "recoveryRequired") return unavailable;
      const machine = machineOf(saved);
      seen(machine);
      const { session, advances } = change(machine, () => {
        leave(machine);
        machine.linksDevices = linksDevices;
        machine.cancelled = false;
        machine.failure = null;
        if (saved.recoveryEpoch !== machine.snapshot.recoveryEpoch || isCurrent(machine, saved)) {
          machine.snapshot = saved;
        }
        machine.connected = true;
        const checks = !machine.snapshot.ready && !machine.snapshot.cancellationPending;
        // Connected and checking at once: in between, nothing waits for the person.
        if (checks) machine.running = "advance";
        return { session: machine.session, advances: checks };
      });
      const opened = subscriptions.openSubscription(scopeId, channel, view(machine), WINDOW_IN_FLIGHT);
      if (opened.status !== "ok") {
        change(machine, () => machine.session === session && leave(machine));
        return opened;
      }
      machine.subId = opened.data.subId;
      if (advances) void run(machine, session, { type: "advance" });
      return opened;
    },

    async sendAccountSetup(accountIdHex: string, command: SetupCommand) {
      const machine = found(accountIdHex);
      if (!machine) return unavailable;
      const session = change(machine, () => {
        if (machine.running !== null || !machine.connected || machine.cancelled) return null;
        machine.running = command.type;
        machine.failure = null;
        return machine.session;
      });
      if (session === null) return ok<SetupSent>({ done: false, view: view(machine) });
      await run(machine, session, command);
      return ok<SetupSent>({ done: machine.session === session && machine.failure === null, view: view(machine) });
    },

    async cancelAccountSetup(accountIdHex: string) {
      const machine = found(accountIdHex);
      if (!machine) return unavailable;
      const session = change(machine, () => {
        if (machine.running !== null || machine.cancelled) return null;
        machine.running = "cancel";
        machine.failure = null;
        return machine.session;
      });
      if (session === null) return ok<SetupCancelled>({ next: null, view: view(machine) });
      const answer = await commands().cancelOnboarding(accountIdHex);
      change(machine, () => {
        if (answer.status === "ok") {
          leave(machine);
          machine.cancelled = true;
        } else if (machine.session === session) {
          leave(machine);
          machine.failure = "closeSignIn";
        }
      });
      return ok<SetupCancelled>({ next: answer.status === "ok" ? answer.data.next : null, view: view(machine) });
    },

    async refreshAccountSetup(accountIdHex: string) {
      const answer = await commands().onboardingSnapshot(accountIdHex);
      if (answer.status === "error") return answer;
      const snapshot = answer.data;
      if (!snapshot) return ok(null);
      const machine = machineOf(snapshot);
      seen(machine);
      change(machine, () => isCurrent(machine, snapshot) && void (machine.snapshot = snapshot));
      return ok<SetupView | null>(view(machine));
    },
  };
}
