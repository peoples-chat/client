// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise (shape): whitenoise-mac/whitenoise-mac/DebugSupport/FakeMarmotRuntime.swift; the automatic
// actions from whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupModel.swift (AccountSetupPolicy).
// Checks that run in the fake find everything in order, so that only the notice about this device asks the user.
// `setOnboarding` shows anything else.
import type {
  AccountItem,
  AccountOnboarding,
  BegunOnboarding,
  ChannelId,
  CommandError,
  KeyInputFrom,
  OnboardingAction,
  OnboardingSnapshot,
  OnboardingStep,
  OpenCommandResult,
  OpenResult,
  RecoveryProfiles,
  RelayDraftEntry,
  RuntimeError,
  SignInOutcome,
  SignInQuestion,
  UserProfile,
} from "../../backend";
import { fakeAccount } from "../accounts";
import { type FakeArea, type FakeContext, fail, ok } from "../context";
import { WINDOW_IN_FLIGHT } from "../subscriptions";
import { newKeys, npub } from "../fixtures";
import { fakeKeyInput } from "./key_export";
import { displayName } from "../../../features/onboarding/sanitize";
import { profileAddress } from "../../../features/profile/rules";
import { checkRelayDraft, enteredShownRelay, type FakeProposal, type FakeRelayRepair } from "../relays";
import { fakeOnboardingProposal, fakeOnboardingStep, isComplete, withStep } from "../onboarding";
import { createFakeAccountSetups } from "../accountSetup";

type Failed = { status: "error"; error: CommandError | RuntimeError };
type Answer = { status: "ok"; data: OnboardingSnapshot } | Failed;

const unavailable = fail({ code: "OnboardingActionUnavailable" });
const defaultRelays = ["wss://relay.one.example", "wss://relay.two.example"];

export const onboarding = ((context: FakeContext) => {
  const { accounts, onboarding: state, runtime, subscriptions } = context;
  const setups = createFakeAccountSetups(state, subscriptions, () => context.commands(), context.setupMachines);
  /** The setup it began is shown, and its account held back until its chats are opened (api/onboarding.rs). */
  const shown = (begun: BegunOnboarding): OpenCommandResult<SignInOutcome> => {
    const { account, snapshot } = begun;
    if (snapshot) context.root.setupBegun({ accountRef: account.label, accountIdHex: account.accountIdHex, snapshot });
    return ok({ type: "begun", begun });
  };
  context.erased.push(() => context.signUp.forget());
  const whileOpen = <Data>(answer: () => Data): Data | Failed => {
    const { phase } = runtime.state();
    if (phase === "failed" || phase === "closed") return { status: "error", error: { code: "runtimeUnavailable" } };
    return answer();
  };
  const withAccount = <Data>(accountRef: string, answer: (account: AccountItem) => Data) =>
    whileOpen(() => {
      const account = accounts.find(accountRef);
      return account ? answer(account) : fail({ code: "UnknownAccount", accountRef });
    });
  /** A command on a setup that can be read and is not being cancelled. */
  const withSetup = (accountRef: string, answer: (setup: OnboardingSnapshot) => Answer): Answer =>
    withAccount(accountRef, ({ accountIdHex }): Answer => {
      const setup = state.live(accountIdHex);
      return setup ? answer(setup) : unavailable;
    });
  const offers = (setup: OnboardingSnapshot, step: OnboardingStep, action: OnboardingAction) =>
    setup.steps.some((it) => it.step === step && it.actions.includes(action));

  const run = (from: OnboardingSnapshot): OnboardingSnapshot => {
    let setup = from;
    if (setup.ready || setup.proposal) return setup;
    for (const { step } of setup.steps) {
      const current = setup.steps.find((it) => it.step === step);
      if (!current || isComplete(current)) continue;
      if (current.status !== "pending" && current.status !== "checking") break;
      const asks = step === "singleDevice";
      setup = state.save(setup.accountIdHex, {
        steps: withStep(setup, step, asks ? "needsInput" : "passed"),
        ...(asks && {
          singleDeviceNotice: { discovery: "noneFound", otherPackages: [], discoveryComplete: true, acknowledgedAt: null },
        }),
      });
      if (asks) break;
    }
    if (setup.ready) {
      accounts.change(setup.accountIdHex, { running: true });
      accounts.announce();
    }
    return setup;
  };

  const skip = (setup: OnboardingSnapshot, step: OnboardingStep): Answer =>
    (step === "profile" || step === "follows") && offers(setup, step, "continueWithout")
      ? ok(run(state.save(setup.accountIdHex, { steps: withStep(setup, step, "skipped") })))
      : unavailable;

  /** MDK checks that step and those after it again, or all; a skipped one only when it is the one meant. */
  const recheck = (setup: OnboardingSnapshot, from: OnboardingStep | null): OnboardingSnapshot => {
    const first = setup.steps.findIndex((it) => it.step === from);
    const steps = setup.steps.map((it, index) =>
      index < first || (it.status === "skipped" && it.step !== from) ? it : fakeOnboardingStep(it.step, "pending"),
    );
    return run(state.save(setup.accountIdHex, { steps, proposal: null, singleDeviceNotice: null }));
  };

  const propose = (
    setup: OnboardingSnapshot,
    step: OnboardingStep,
    allowed: boolean,
    change: Partial<FakeProposal>,
  ): Answer => {
    if (!allowed) return unavailable;
    const revision = String(BigInt(setup.revision) + 1n);
    const findings = setup.steps.find((it) => it.step === step)?.findings ?? [];
    const inconclusive = findings.some((it) => it.context === "recordDiscovery" && it.issue !== "missing");
    const actions: OnboardingAction[] = ["approveRepair", "cancelRepair", "cancelOnboarding"];
    const proposal = fakeOnboardingProposal(step, revision, { inconclusive, ...change });
    const status = setup.steps.find((it) => it.step === step)?.status ?? "needsInput";
    return ok(state.save(setup.accountIdHex, { proposal, steps: withStep(setup, step, status, { actions, findings }) }));
  };
  const proposeDefaults = (setup: OnboardingSnapshot, step: OnboardingStep): Answer =>
    propose(setup, step, offers(setup, step, "useRecommendedRelays"), {
      readRelays: defaultRelays,
      writeRelays: step === "relays" ? defaultRelays : [],
    });
  /** The relays that a list which was not there would get, entry by entry. */
  const added = (step: OnboardingStep, read: string[], write: string[]): FakeRelayRepair => {
    const tags = [...new Set([...read, ...write])].map((endpoint) => {
      const [reads, writes] = [read.includes(endpoint), write.includes(endpoint)];
      if (step === "inboxRelays") {
        return { tag: { fields: ["relay", endpoint], endpoint, role: "inbox" as const }, restores: "inbox" as const };
      }
      if (reads && writes) {
        return { tag: { fields: ["r", endpoint], endpoint, role: "unmarked" as const }, restores: "readAndWrite" as const };
      }
      const use = reads ? ("read" as const) : ("write" as const);
      return { tag: { fields: ["r", endpoint, use], endpoint, role: use }, restores: use };
    });
    return {
      mode: "additive",
      originalEventId: null,
      originalContent: "",
      proposedContent: "",
      beforeTags: [],
      afterTags: tags.map(({ tag }) => tag),
      changes: tags.map(({ tag, restores }, afterIndex) => ({
        ...tag,
        disposition: "added",
        beforeIndex: null,
        afterIndex,
        restores,
        removalReason: "none",
      })),
    };
  };
  const proposeProfile = (setup: OnboardingSnapshot, profile: Partial<UserProfile>): Answer =>
    propose(setup, "profile", offers(setup, "profile", "editProfile"), {
      profile: {
        name: profile.name ?? null,
        displayName: profile.displayName ?? null,
        about: profile.about ?? null,
        picture: profile.picture ?? null,
        banner: profile.banner ?? null,
        nip05: profile.nip05 ?? null,
        lud16: profile.lud16 ?? null,
      },
    });

  const approve = (setup: OnboardingSnapshot, revision: string, epoch: string | null): Answer => {
    const { proposal } = setup;
    if (!proposal || setup.recoveryEpoch !== epoch) return unavailable;
    if (setup.revision !== revision || proposal.revision !== revision) return unavailable;
    if (!offers(setup, proposal.step, "approveRepair")) return unavailable;
    return ok(
      run(state.save(setup.accountIdHex, { proposal: null, steps: withStep(setup, proposal.step, "passed") })),
    );
  };
  /** Approves what was just proposed, unless the user has to confirm it. */
  const publish = (proposed: Answer): Answer => {
    if (proposed.status === "error" || proposed.data.proposal?.inconclusive) return proposed;
    return approve(proposed.data, proposed.data.revision, proposed.data.recoveryEpoch);
  };

  const withdraw = (setup: OnboardingSnapshot): Answer => {
    const { proposal } = setup;
    if (!proposal || !offers(setup, proposal.step, "cancelRepair")) return unavailable;
    return ok(state.save(setup.accountIdHex, { proposal: null, steps: withStep(setup, proposal.step, "needsInput") }));
  };

  const acknowledge = (setup: OnboardingSnapshot, revision: string, epoch: string | null): Answer => {
    const current = setup.steps.find((it) => !isComplete(it));
    const { singleDeviceNotice: notice } = setup;
    if (setup.revision !== revision || setup.recoveryEpoch !== epoch || setup.proposal || !notice) return unavailable;
    if (current?.step !== "singleDevice" || !current.actions.includes("continueAnyway")) return unavailable;
    return ok(
      run(
        state.save(setup.accountIdHex, {
          singleDeviceNotice: { ...notice, acknowledgedAt: 1_790_000_000 },
          steps: withStep(setup, "singleDevice", "passed"),
        }),
      ),
    );
  };

  /** As `automatic_action` in core/crates/domain/src/identity/onboarding/mod.rs. */
  const automatic = (setup: OnboardingSnapshot, acknowledges: boolean): (() => Answer) | null => {
    if (setup.ready || setup.cancellationPending) return null;
    if (setup.proposal) {
      const follows = setup.proposal.step === "follows" && offers(setup, "follows", "cancelRepair");
      return follows ? () => withdraw(setup) : null;
    }
    const current = setup.steps.find((it) => !isComplete(it));
    if (!current) return null;
    if (current.status === "pending") return () => ok(run(setup));
    if (current.step === "follows" && current.actions.includes("continueWithout")) return () => skip(setup, "follows");
    if (acknowledges && current.step === "singleDevice" && current.actions.includes("continueAnyway")) {
      return () => acknowledge(setup, setup.revision, setup.recoveryEpoch);
    }
    return null;
  };

  /** What the recovery did while the app runs, as `Recoveries` in identity/onboarding/recovery.rs. */
  const recoveries = { reset: [] as AccountItem[], toRemove: new Set<string>() };
  /** The account as listed now, by its hex id. */
  const listedAccount = async (accountIdHex: string): Promise<OpenCommandResult<AccountItem>> => {
    const listed = await context.commands().listAccounts();
    if (listed.status !== "ok") return listed;
    const account = listed.data.accounts.find((it) => it.accountIdHex === accountIdHex);
    return account ? ok(account) : fail({ code: "UnknownAccount", accountRef: accountIdHex });
  };
  const leave = (account: AccountItem) => {
    if (subscriptions.active()?.accountIdHex === account.accountIdHex) subscriptions.deactivate();
    accounts.change(account.accountIdHex, { signedOut: true, running: false });
  };

  // As the core's `PastedKeys`: the paste that put a private key in the field, with the clipboard's count at it; and
  // as on an Apple system, a clear only while the count is the same (SensitiveClipboard).
  let began: number | null = null;
  let paste: { generation: number; nsec: string } | null = null;
  /** The paste is used up. `nsec`: the key a sign-in began with, which clears only when it is the pasted one. */
  const clearPasted = (nsec?: string) => {
    const [pasted, { clipboard }] = [paste, state];
    paste = null;
    const mine = pasted !== null && (nsec === undefined || nsec.trim().toLowerCase() === pasted.nsec);
    if (!mine || clipboard.changes !== pasted.generation || clipboard.text === null) return false;
    clipboard.text = null;
    clipboard.changes += 1;
    return true;
  };

  return {
    classifyKeyInput: async (text: string, from: KeyInputFrom) => fakeKeyInput(text, from),
    keyPasteBegan: async () => {
      began = state.clipboard.changes;
    },
    keyPasteMade: async (text: string) => {
      const input = fakeKeyInput(text, "field");
      if (began !== null) paste = input.type === "privateKey" ? { generation: began, nsec: input.nsec } : null;
      began = null;
    },
    keyFormLeft: async () => {
      began = null;
      return clearPasted();
    },
    listOnboarding: async () =>
      whileOpen(() =>
        ok(
          accounts.list().accounts.flatMap(({ accountIdHex }): AccountOnboarding[] => {
            const setup = state.get(accountIdHex);
            if (setup === "recoveryRequired") return [{ accountIdHex, state: { type: "recoveryRequired" } }];
            if (!setup || (setup.ready && !setup.cancellationPending)) return [];
            return [{ accountIdHex, state: { type: "unfinished", snapshot: setup } }];
          }),
        ),
      ),
    /** The fake cannot read keys: one is for the account whose setup was cancelled or reset, or else for a new one. */
    beginOnboarding: async (nsec: string) =>
      whileOpen(() => {
        // The pasted key goes from the clipboard when the sign-in ends, however it ends.
        clearPasted(nsec);
        if (!/^nsec1/i.test(nsec.trim())) return fail({ code: "InvalidIdentity", details: "not a private key" });
        const all = accounts.list().accounts;
        const back = all.filter((account) => account.signedOut && state.wasEnded(account.accountIdHex)).at(-1);
        const key = newKeys.find((id) => all.every((account) => account.accountIdHex !== id));
        if (!back && !key) return fail({ code: "DirectoryLookupIncomplete", account: "" });
        const account = back ?? fakeAccount(key as string, npub(key as string), null);
        const id = account.accountIdHex;
        if (back) accounts.change(id, { signedOut: false });
        else accounts.add({ ...account, running: false });
        const snapshot = state.begin(id);
        const scope = accounts.enter(id);
        return ok({ account: { ...account, signedOut: false, running: false }, scope, snapshot });
      }),
    /** As `sign_in` in api/onboarding.rs, over the fake's own commands, so that a test can refuse one of them. */
    async signIn(nsec: string, answer: SignInQuestion | null): Promise<OpenCommandResult<SignInOutcome>> {
      const commands = context.commands();
      const begun = await commands.beginOnboarding(nsec);
      if (begun.status === "ok") return shown(begun.data);
      const { error } = begun;
      const code = "code" in error ? error.code : null;
      const question = code === "AccountUnlinked" ? "removeUnlinked" : code === "AccountSetupRecoveryRequired" ? "recover" : null;
      if (question === null) return begun;
      if (answer !== question) return ok({ type: "asks", question });
      if (question === "recover") {
        const recovered = await commands.loginRecoveringIncompleteSetup(nsec, true);
        return recovered.status === "ok" ? ok({ type: "recovered", signedIn: recovered.data }) : recovered;
      }
      const accountRef = "accountRef" in error ? error.accountRef : "";
      const named = (it: AccountItem) => it.label === accountRef || it.accountIdHex === accountRef;
      const unlinked = accounts.list().accounts.find((it) => named(it) && it.unlinked);
      if (!unlinked) return fail({ code: "Runtime", details: "the account is not unlinked" });
      const removed = await commands.removeAccount(unlinked.accountIdHex);
      if (removed.status !== "ok") return removed;
      if (!removed.data.removed) return fail({ code: "Runtime", details: "the account is still here" });
      const again = await commands.beginOnboarding(nsec);
      return again.status === "ok" ? shown(again.data) : again;
    },
    /** As `recovery_profiles` in api/onboarding.rs, over the fake's own commands, so that a test can hold or refuse one. */
    async recoveryProfiles(): Promise<OpenCommandResult<RecoveryProfiles>> {
      const commands = context.commands();
      const [listedAccounts, listed] = await Promise.all([commands.listAccounts(), commands.listOnboarding()]);
      if (listedAccounts.status !== "ok") return listedAccounts;
      if (listed.status !== "ok") return listed;
      const all = listedAccounts.data.accounts;
      const unread = new Set(listed.data.filter((it) => it.state.type === "recoveryRequired").map((it) => it.accountIdHex));
      const heldBack = new Set([...listed.data.map((it) => it.accountIdHex), ...recoveries.toRemove]);
      const broken = all.filter(({ accountIdHex }) => unread.has(accountIdHex) || recoveries.toRemove.has(accountIdHex));
      const reset = recoveries.reset.filter((it) => all.every((one) => one.accountIdHex !== it.accountIdHex));
      const ready = [...all, ...reset].filter(
        ({ localSigning, signedOut, accountIdHex }) => localSigning && signedOut && !heldBack.has(accountIdHex),
      );
      const ids = [...broken, ...ready].slice(0, 100).map((it) => it.accountIdHex);
      // Names are not worth a failure.
      const identities = ids.length > 0 ? await commands.cachedIdentities(ids).catch(() => null) : null;
      const profiles = new Map(identities?.status === "ok" ? identities.data.map((it) => [it.requestedId, it.profile]) : []);
      const shown = (account: AccountItem) => {
        const profile = profiles.get(account.accountIdHex);
        const name = displayName(profile?.displayName ?? "") ?? displayName(profile?.name ?? "");
        return { account, name, address: profileAddress(profile?.nip05) };
      };
      return ok({ broken: broken.map(shown), ready: ready.map(shown) });
    },
    /** As `recover_profile` in api/onboarding.rs. */
    async recoverProfile(accountIdHex: string): Promise<OpenCommandResult<null>> {
      const account = await listedAccount(accountIdHex);
      if (account.status !== "ok") return account;
      if (!recoveries.toRemove.has(accountIdHex)) {
        const reset = await context.commands().recoverOnboarding(accountIdHex, true);
        if (reset.status !== "ok") return reset;
      }
      recoveries.toRemove.delete(accountIdHex);
      recoveries.reset = [
        ...recoveries.reset.filter((it) => it.accountIdHex !== accountIdHex),
        { ...account.data, signedOut: true, running: false },
      ];
      return ok(null);
    },
    /** As `remove_broken_profile` in api/onboarding.rs. */
    async removeBrokenProfile(accountIdHex: string): Promise<OpenCommandResult<null>> {
      const commands = context.commands();
      const account = await listedAccount(accountIdHex);
      if (account.status !== "ok") return account;
      if (!account.data.localSigning || subscriptions.active()?.accountIdHex === accountIdHex) {
        return fail({ code: "Runtime", details: "the account is in use" });
      }
      if (!recoveries.toRemove.has(accountIdHex)) {
        const required = await commands.onboardingRecoveryRequired(accountIdHex);
        if (required.status !== "ok") return required;
        if (!required.data) return unavailable;
        if (!account.data.signedOut) {
          const reset = await commands.recoverOnboarding(accountIdHex, true);
          if (reset.status !== "ok") return reset;
          recoveries.toRemove.add(accountIdHex);
        }
      }
      const removed = await commands.removeAccount(accountIdHex);
      if (removed.status !== "ok") return removed;
      if (!removed.data.removed) return fail({ code: "Runtime", details: "the account is still here" });
      recoveries.toRemove.delete(accountIdHex);
      recoveries.reset = recoveries.reset.filter((it) => it.accountIdHex !== accountIdHex);
      return ok(null);
    },
    enteredRelay: async (text: string) => enteredShownRelay(text),
    checkRelayDraft: async (step: OnboardingStep, draft: RelayDraftEntry[]) => checkRelayDraft(draft, step),
    onboardingSnapshot: async (accountRef: string) =>
      withAccount(accountRef, ({ accountIdHex }) => {
        const setup = state.get(accountIdHex);
        return setup === "recoveryRequired" ? unavailable : ok(setup);
      }),
    onboardingRecoveryRequired: async (accountRef: string) =>
      withAccount(accountRef, ({ accountIdHex }) => ok(state.get(accountIdHex) === "recoveryRequired")),
    openOnboarding: async (scopeId: string, channel: ChannelId): Promise<OpenResult<OnboardingSnapshot>> => {
      const active = subscriptions.active();
      const setup = active && state.get(active.accountIdHex);
      if (active?.scopeId !== scopeId) return { status: "error", error: { code: "scopeClosed" } };
      if (!setup || setup === "recoveryRequired") return unavailable;
      const opened = subscriptions.openSubscription(scopeId, channel, setup, WINDOW_IN_FLIGHT);
      if (opened.status === "ok") {
        const { subId } = opened.data;
        state.follow(active.accountIdHex, {
          update: (snapshot) => subscriptions.sendUpdate(subId, { latest: () => snapshot }),
          end: () => subscriptions.endSubscription(subId),
        });
      }
      return opened;
    },
    ...setups,
    ...context.signUp.commands,
    advanceOnboarding: async (accountRef: string, acknowledgeSingleDevice: boolean) =>
      withAccount(accountRef, ({ accountIdHex }): Answer => {
        const saved = state.get(accountIdHex);
        if (!saved || saved === "recoveryRequired") return unavailable;
        if (saved.cancellationPending) return ok(saved);
        let setup = run(saved);
        for (;;) {
          const answer = automatic(setup, acknowledgeSingleDevice)?.();
          if (!answer) return ok(setup);
          if (answer.status === "error") return answer;
          if (answer.data.revision === setup.revision) return answer;
          setup = answer.data;
        }
      }),
    runOnboarding: async (accountRef: string) => withSetup(accountRef, (setup) => ok(run(setup))),
    retryOnboardingStep: async (accountRef: string, step: OnboardingStep) =>
      withSetup(accountRef, (setup) => (offers(setup, step, "retry") ? ok(recheck(setup, step)) : unavailable)),
    continueOnboardingWithout: async (accountRef: string, step: OnboardingStep) =>
      withSetup(accountRef, (setup) => skip(setup, step)),
    setOnboardingDiscoveryRelays: async (accountRef: string, discoveryRelays: string[]) =>
      withSetup(accountRef, (setup) =>
        discoveryRelays.length === 0 || discoveryRelays.length > 16 ? unavailable : ok(recheck(setup, null)),
      ),
    searchOnboardingDefaultRelays: async (accountRef: string) =>
      withSetup(accountRef, (setup) => ok(recheck(setup, null))),
    proposeOnboardingRecommendedRelays: async (accountRef: string, step: OnboardingStep) =>
      withSetup(accountRef, (setup) => proposeDefaults(setup, step)),
    proposeOnboardingRelays: async (accountRef: string, step: OnboardingStep, read: string[], write: string[]) =>
      withSetup(accountRef, (setup) => {
        const roles = step === "relays" ? write.length > 0 : read.length > 0 && write.length === 0;
        const few = new Set([...read, ...write]).size <= 16;
        return propose(setup, step, roles && few && offers(setup, step, "editRelays"), {
          readRelays: read,
          writeRelays: write,
          relayRepair: added(step, read, write),
        });
      }),
    proposeOnboardingRelayRepair: async (accountRef: string, step: OnboardingStep) =>
      withSetup(accountRef, (setup) => {
        const [suggested = ""] = defaultRelays;
        const write = step === "relays" ? [suggested] : [];
        return propose(setup, step, offers(setup, step, "editRelays") || offers(setup, step, "removeUnusableRelays"), {
          readRelays: [suggested],
          writeRelays: write,
          relayRepair: added(step, [suggested], write),
        });
      }),
    proposeOnboardingProfile: async (accountRef: string, profile: Partial<UserProfile>) =>
      withSetup(accountRef, (setup) => proposeProfile(setup, profile)),
    proposeOnboardingFollows: async (accountRef: string, follows: string[]) =>
      withSetup(accountRef, (setup) =>
        propose(setup, "follows", offers(setup, "follows", "editFollows"), { follows }),
      ),
    useOnboardingRecommendedRelays: async (accountRef: string, step: OnboardingStep) =>
      withSetup(accountRef, (setup) => publish(proposeDefaults(setup, step))),
    saveOnboardingProfile: async (accountRef: string, profile: Partial<UserProfile>) =>
      withSetup(accountRef, (setup) => publish(proposeProfile(setup, profile))),
    approveOnboardingRepair: async (
      accountRef: string,
      revision: string,
      recoveryEpoch: string | null,
      acceptInconclusiveCheck: boolean,
    ) =>
      withSetup(accountRef, (setup) =>
        setup.proposal?.inconclusive && !acceptInconclusiveCheck ? unavailable : approve(setup, revision, recoveryEpoch),
      ),
    cancelOnboardingRepair: async (accountRef: string) => withSetup(accountRef, withdraw),
    acknowledgeOnboardingSingleDevice: async (accountRef: string, revision: string, recoveryEpoch: string | null) =>
      withSetup(accountRef, (setup) => acknowledge(setup, revision, recoveryEpoch)),
    cancelOnboarding: async (accountRef: string) =>
      withAccount(accountRef, (account) => {
        const setup = state.get(account.accountIdHex);
        if (setup === "recoveryRequired") return unavailable;
        if (setup) {
          leave(account);
          state.cancel(account.accountIdHex);
        }
        return ok({ next: accounts.finish() });
      }),
    recoverOnboarding: async (accountRef: string, acknowledgeLatestOnlyEvidence: boolean) =>
      withAccount(accountRef, (account) => {
        if (!acknowledgeLatestOnlyEvidence || state.get(account.accountIdHex) !== "recoveryRequired") return unavailable;
        leave(account);
        const recoveryEpoch = state.recover(account.accountIdHex);
        return ok({ recoveryEpoch, next: accounts.finish() });
      }),
  };
}) satisfies FakeArea;
