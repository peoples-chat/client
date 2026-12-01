// SPDX-License-Identifier: AGPL-3.0-only
// The import of a key and the setup check on the fake back end. The address says what state they are in:
//   ?setup=relays           a setup is under way, see `setups`
//   ?hold=advanceOnboarding the command never answers
//   ?fail=beginOnboarding:AccountSetupRecoveryRequired the next call answers with that error
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type {
  CommandError,
  CommandName,
  FallibleCommandName,
  OnboardingFinding,
  OnboardingSnapshot,
  OnboardingStep,
  OnboardingStepState,
} from "../../../src/backend/backend";
import { BackendProvider } from "../../../src/backend/context";
import {
  createFakeBackend,
  fakeAccount,
  fakeOnboarding,
  fakeOnboardingProposal,
  fakeOnboardingStep,
  fakePeople,
  ok,
} from "../../../src/backend/fake";
import { SignInProvider, SignUpProvider } from "../../../src/features/onboarding/context";
import { createFakeIdentityService } from "../../../src/features/onboarding/fakeService";
import { Onboarding } from "../../../src/features/onboarding/Onboarding";
import { backendAccounts } from "../../../src/features/onboarding/setup/fakeSource";
import { createSignIn } from "../../../src/features/onboarding/setup/signIn";
import { createSignUp } from "../../../src/features/onboarding/signUp";
import "../../../src/styles/base.css";
import "../../../src/styles/tokens.css";

const params = new URLSearchParams(window.location.search);
const person = fakePeople[0];
if (!person) throw new Error("the fake knows nobody");
const id = person.accountIdHex;
const account = fakeAccount(id, person.npub, "Ava Lind");
const order: OnboardingStep[] = ["profile", "follows", "relays", "inboxRelays", "singleDevice", "keyPackage"];

function waitingFor(
  step: OnboardingStep,
  change: Partial<OnboardingStepState> = {},
  more: Partial<OnboardingSnapshot> = {},
): OnboardingSnapshot {
  const before = order.slice(0, order.indexOf(step));
  const setup = fakeOnboarding(id, Object.fromEntries(before.map((it) => [it, "passed" as const])), more);
  const steps = setup.steps.map((it) => (it.step === step ? fakeOnboardingStep(step, change.status ?? "needsInput", change) : it));
  return { ...setup, steps };
}

const finding = (issue: OnboardingFinding["issue"], endpoint: string | null, context: OnboardingFinding["context"]): OnboardingFinding => ({
  issue,
  endpoint,
  context,
  purpose: "unknown",
  outcome: "failure",
  declaredCapability: "none",
  actions: [],
  observedRevision: null,
});

const notice = (discovery: "noneFound" | "unknown" | "otherInstallationPossible") => ({
  discovery,
  discoveryComplete: true,
  acknowledgedAt: null,
  otherPackages: [
    {
      slotId: "slot",
      keyPackageRefHex: null,
      eventIdHex: "0".repeat(64),
      publishedAt: Date.UTC(2026, 10, 4, 12) / 1000,
      expiresAt: null,
      usable: true,
      client: null,
    },
  ],
});

const profile = { name: "alex", displayName: "Alex", about: "Gardener in Aarhus.", picture: null, banner: null, nip05: null, lud16: null };
const failed = (actions: OnboardingStepState["actions"], findings: OnboardingFinding[] = []) =>
  ({ status: "retryableFailure", actions, findings }) as const;

const setups: Record<string, OnboardingSnapshot> = {
  checking: fakeOnboarding(id, { profile: "passed", follows: "skipped", relays: "checking" }),
  stalled: fakeOnboarding(id, { profile: "passed", follows: "skipped", relays: "checking" }),
  device: waitingFor("singleDevice", {}, { singleDeviceNotice: notice("noneFound") }),
  "device-other": waitingFor("singleDevice", {}, { singleDeviceNotice: notice("otherInstallationPossible") }),
  "device-unknown": waitingFor("singleDevice", {}, { singleDeviceNotice: notice("unknown") }),
  "device-failed": waitingFor("singleDevice", failed(["retry"], [finding("unreachable", "wss://relay.example.com", "unknown")])),
  messaging: waitingFor("keyPackage", failed(["retry"], [finding("publicationFailed", null, "unknown")])),
  stuck: waitingFor("keyPackage", failed(["cancelOnboarding"])),
  follows: waitingFor("follows", { status: "waitingForSigner", actions: ["reconnectSigner", "cancelOnboarding"] }),
  profile: waitingFor("profile"),
  "profile-failed": waitingFor("profile", failed(["retry", "continueWithout"], [finding("timedOut", null, "unknown")])),
  "profile-review": waitingFor(
    "profile",
    { actions: ["approveRepair", "cancelRepair"] },
    { proposal: fakeOnboardingProposal("profile", "1", { profile }) },
  ),
  "profile-interrupted": waitingFor("profile", failed(["retry"]), { proposal: fakeOnboardingProposal("profile", "1", { profile }) }),
  relays: waitingFor("relays", { findings: [finding("missing", null, "recordDiscovery")] }),
  "relays-search": waitingFor(
    "relays",
    failed(["retry", "editDiscoveryRelays"], [finding("timedOut", "wss://relay.example.com", "recordDiscovery")]),
  ),
  "relays-proposal": waitingFor(
    "relays",
    { actions: ["approveRepair", "cancelRepair"] },
    {
      proposal: fakeOnboardingProposal("relays", "1", {
        readRelays: ["wss://relay.one.example", "wss://a-relay-with-a-very-long-name.and-a-path.example/of/some/length"],
        writeRelays: ["wss://relay.one.example"],
        inconclusive: true,
      }),
    },
  ),
  "relays-invalid": waitingFor(
    "relays",
    { actions: ["approveRepair", "cancelRepair"] },
    {
      proposal: fakeOnboardingProposal("relays", "1", {
        readRelays: ["ws://relay.one.example"],
        writeRelays: ["wss://relay.two.example"],
      }),
    },
  ),
  "inbox-invalid": waitingFor(
    "inboxRelays",
    { actions: ["approveRepair", "cancelRepair"] },
    { proposal: fakeOnboardingProposal("inboxRelays", "1", { readRelays: ["ws://relay.one.example"] }) },
  ),
  "relays-manual": waitingFor(
    "relays",
    { actions: ["cancelRepair"] },
    {
      proposal: {
        ...fakeOnboardingProposal("relays", "1", { writeRelays: ["wss://relay.one.example"] }),
        relayRepair: {
          mode: "manualReview",
          originalEventId: "0".repeat(64),
          originalContent: "",
          proposedContent: "",
          beforeTags: [],
          afterTags: [],
          changes: [],
        },
      },
    },
  ),
  inbox: waitingFor("inboxRelays"),
  ready: waitingFor("keyPackage", { status: "pending" }),
  cancelled: waitingFor("singleDevice", {}, { cancellationPending: true }),
};

const name = params.get("setup");
const setup = name === null ? null : setups[name];
if (setup === undefined) throw new Error(`There is no setup ${name}`);
const backend = createFakeBackend(name === "stalled" && setup ? { advanceOnboarding: async () => ok(setup) } : {});
backend.setAccounts(setup ? [account] : []);
if (setup) backend.setOnboarding(id, setup);
for (const command of params.getAll("hold")) backend.hold(command as CommandName);
for (const item of params.getAll("fail")) {
  const [command, code] = item.split(":");
  backend.fail(command as FallibleCommandName, { code, artifact: "other" } as CommandError);
}

const signIn = createSignIn({ backend });
const signUp = createSignUp({ service: createFakeIdentityService() });
const screens: Screens = { ...appScreens, Onboarding: () => <Onboarding terms={null} /> };

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <SignInProvider signIn={signIn}>
        <App screens={screens} accounts={signIn.accounts(backendAccounts(backend))} />
      </SignInProvider>
    </SignUpProvider>
  </BackendProvider>,
);
