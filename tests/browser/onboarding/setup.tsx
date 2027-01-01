// SPDX-License-Identifier: AGPL-3.0-only
// The import of a key and the setup check on the fake back end. The address says what state they are in:
//   ?setup=relays           a setup is under way, see `setups`
//   ?broken=2&out=1         two profiles' setups cannot be read, and one profile is signed out
//   ?hold=advanceOnboarding the command never answers
//   ?fail=beginOnboarding:AccountSetupRecoveryRequired the next call answers with that error
//   ?phone=android&camera=denied an Android phone (or `ios`), and what its system says about the camera
//   ?ways=link,guardians    those ways in beside the key, so that Welcome back is the chooser
//   ?link                   I have my other device here, as the app has it (#1019). Tests reach the fake as `window.fake` and
//                           the timing of its other device as `window.linkTiming`
import { createRoot } from "react-dom/client";
import { App } from "../../../src/app/App";
import { appScreens, type Screens } from "../../../src/app/screens";
import "../../../src/app/theme/theme";
import type {
  CameraAccess,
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
  type FakeSetup,
  fakeAccount,
  fakeOnboarding,
  fakeOnboardingProposal,
  fakeOnboardingStep,
  fakePeople,
  fakePhone,
  ok,
} from "../../../src/backend/fake";
import { fakeLinkTiming } from "../../../src/backend/fake/areas/linking";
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
  more: Partial<FakeSetup> = {},
): OnboardingSnapshot {
  const before = order.slice(0, order.indexOf(step));
  const setup = fakeOnboarding(id, Object.fromEntries(before.map((it) => [it, "passed" as const])), more);
  const steps = setup.steps.map((it) => (it.step === step ? fakeOnboardingStep(step, change.status ?? "needsInput", change) : it));
  // Through the fake again, which plans the relay steps as the core does.
  return fakeOnboarding(id, {}, { ...setup, steps });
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

const tag = (endpoint: string, role: "unmarked" | "read" | "write" | "inbox") => ({
  fields: role === "inbox" ? ["relay", endpoint] : role === "unmarked" ? ["r", endpoint] : ["r", endpoint, role],
  endpoint,
  role,
});
const lists = {
  kept: tag("wss://a-relay-with-a-very-long-name.and-a-path.example/of/some/length", "read"),
  retired: tag("wss://retired.example", "unmarked"),
  paid: tag("wss://paid.example", "write"),
  added: tag("wss://relay.peoples.chat", "unmarked"),
  unsafe: tag("ws://relay.example.onion", "unmarked"),
  other: { fields: ["alt", "relay list"], endpoint: null, role: "other" as const },
};
const unchanged = { restores: "none", removalReason: "none" } as const;
const repairProposal = fakeOnboardingProposal("relays", "1", {
  relayRepair: {
    mode: "removalAndAdditive" as const,
    originalEventId: "0".repeat(64),
    originalContent: "",
    proposedContent: "",
    beforeTags: [lists.kept, lists.retired, lists.paid, lists.other],
    afterTags: [lists.kept, lists.other, lists.added],
    changes: [
      { ...lists.kept, ...unchanged, disposition: "retained" as const, beforeIndex: 0, afterIndex: 0 },
      { ...lists.retired, ...unchanged, disposition: "removed" as const, beforeIndex: 1, afterIndex: null, removalReason: "retired" as const },
      { ...lists.paid, ...unchanged, disposition: "removed" as const, beforeIndex: 2, afterIndex: null, removalReason: "paymentRequired" as const },
      { ...lists.other, ...unchanged, disposition: "retained" as const, beforeIndex: 3, afterIndex: 1 },
      { ...lists.added, ...unchanged, disposition: "added" as const, beforeIndex: null, afterIndex: 2, restores: "readAndWrite" as const },
    ],
  },
});
const currentList = [lists.kept, lists.unsafe];
const currentProposal = fakeOnboardingProposal("relays", "1", {
  relayRepair: {
    mode: "manualReview" as const,
    originalEventId: "0".repeat(64),
    originalContent: "",
    proposedContent: "",
    beforeTags: currentList,
    afterTags: currentList,
    changes: currentList.map((it, index) => ({
      ...it,
      ...unchanged,
      disposition: "retained" as const,
      beforeIndex: index,
      afterIndex: index,
    })),
  },
});

const setups: Record<string, OnboardingSnapshot> = {
  "relays-attention": waitingFor("relays", {
    actions: ["retry", "editRelays", "editDiscoveryRelays"],
    findings: [finding("paymentRequired", "wss://paid.example", "declaredRoute"), finding("noUsableRoute", null, "unknown")],
  }),
  "relays-repair": waitingFor("relays", { actions: ["approveRepair", "cancelRepair"] }, { proposal: repairProposal }),
  "relays-current": waitingFor("relays", { actions: ["editRelays", "cancelRepair"] }, { proposal: currentProposal }),
  "relays-begun": waitingFor("relays", failed(["retry"]), { proposal: repairProposal }),
  "inbox-unchecked": waitingFor("inboxRelays", failed(["retry", "editRelays", "editDiscoveryRelays"])),
  checking: fakeOnboarding(id, { profile: "passed", follows: "skipped", relays: "checking" }),
  stalled: fakeOnboarding(id, { profile: "passed", follows: "skipped", relays: "checking" }),
  device: waitingFor("singleDevice", {}, { singleDeviceNotice: notice("noneFound") }),
  "device-other": waitingFor("singleDevice", {}, { singleDeviceNotice: notice("otherInstallationPossible") }),
  "device-unknown": waitingFor("singleDevice", {}, { singleDeviceNotice: notice("unknown") }),
  "device-failed": waitingFor("singleDevice", failed(["retry"], [finding("unreachable", "wss://relay.example.com", "unknown")])),
  // MDK v0.22.0's issue for a relay that refused a check for too many requests (#402).
  "device-rate-limited": waitingFor("singleDevice", failed(["retry"], [finding("rateLimited", null, "unknown")])),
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
      proposal: fakeOnboardingProposal("relays", "1", {
        writeRelays: ["wss://relay.one.example"],
        relayRepair: {
          mode: "manualReview",
          originalEventId: "0".repeat(64),
          originalContent: "",
          proposedContent: "",
          beforeTags: [],
          afterTags: [],
          changes: [],
        },
      }),
    },
  ),
  inbox: waitingFor("inboxRelays"),
  ready: waitingFor("keyPackage", { status: "pending" }),
  cancelled: waitingFor("singleDevice", {}, { cancellationPending: true }),
};

const name = params.get("setup");
const setup = name === null ? null : setups[name];
if (setup === undefined) throw new Error(`There is no setup ${name}`);
const phone = params.has("phone")
  ? fakePhone({ system: params.get("phone") === "ios" ? "ios" : "android", camera: (params.get("camera") ?? "notDetermined") as CameraAccess })
  : null;
const backend = createFakeBackend(name === "stalled" && setup ? { advanceOnboarding: async () => ok(setup) } : {}, { phone });
backend.setAccounts(setup ? [account] : []);
const brokenCount = Number(params.get("broken") ?? 0);
const outCount = Number(params.get("out") ?? 0);
if (brokenCount + outCount > 0) {
  const listed = fakePeople.slice(0, brokenCount + outCount);
  backend.setAccounts(
    listed.map((it, index) => ({ ...fakeAccount(it.accountIdHex, it.npub, null), signedOut: index >= brokenCount })),
  );
  for (const { accountIdHex } of listed.slice(0, brokenCount)) backend.setOnboarding(accountIdHex, "recoveryRequired");
}
if (setup) backend.setOnboarding(id, setup);
// A test lets a held command go on with `window.gates[command].release()`.
const gates = Object.fromEntries(params.getAll("hold").map((command) => [command, backend.hold(command as CommandName)]));
for (const item of params.getAll("fail")) {
  const [command, code] = item.split(":");
  backend.fail(command as FallibleCommandName, { code, artifact: "other" } as CommandError);
}

// The remote signer: ?approval=<page> asks for a check while it pairs; ?nip46=rejected is how pairing fails.
const approvalPage = params.get("approval");
if (approvalPage) {
  backend.commands.connectRemoteSignerPairing = async () => {
    backend.askRemoteSignerApproval(approvalPage);
    return new Promise(() => {});
  };
}
const nip46 = params.get("nip46");
if (nip46) backend.fail("connectRemoteSignerPairing", { code: "Nip46", reason: nip46 } as CommandError);

// ?devices: devices can be linked after the sign-in, as in the app, so the checks need nobody (#433).
const signIn = createSignIn({ backend, linksDevices: params.has("devices") });
const signUp = createSignUp({ service: createFakeIdentityService() });
// The ways in beside the key that do not exist yet, to show the chooser of Welcome back (#1002).
const otherWaysIn = (params.get("ways") ?? "")
  .split(",")
  .filter((way): way is "link" | "guardians" => way === "link" || way === "guardians")
  .map((way) => ({ way, onOpen: () => document.body.setAttribute("data-opened", way) }));
const linksDevices = params.has("link");
Object.assign(window, { fake: backend, gates, linkTiming: fakeLinkTiming });
const screens: Screens = {
  ...appScreens,
  Onboarding: () => <Onboarding terms={null} otherWaysIn={otherWaysIn} linksDevices={linksDevices} />,
};

createRoot(document.getElementById("root") as HTMLElement).render(
  <BackendProvider backend={backend}>
    <SignUpProvider signUp={signUp}>
      <SignInProvider signIn={signIn}>
        <App screens={screens} accounts={signIn.accounts(backendAccounts(backend))} />
      </SignInProvider>
    </SignUpProvider>
  </BackendProvider>,
);
