// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRelayStepView.swift and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/AccountSetupRelayStep.swift
// The step about the user's relays, or about their inbox relays, and what it opens.
import { useId, useState } from "react";
import type { OnboardingSnapshot } from "../../../backend/backend";
import { type MessageKey, useT } from "../../../i18n";
import { Button, ConfirmDialog } from "../../../ui";
import type { SetupCommand } from "../setup/accountSetup";
import { stepOf, stepTitle } from "../setup/presentation";
import { Callout, CancelSignIn, StepLayout, type StepProps, useAction } from "../setup/StepLayout";
import { DiscoveryScreen } from "./DiscoveryScreen";
import { type RelayDraft, withIds } from "./draft";
import {
  asksFirst,
  type ChildFailure,
  childFailureHolds,
  draftOf,
  isWithdrawn,
  type RelayAction,
  type RelayList,
  type RelayStep,
  relayActionTitle,
  relayPlan,
} from "./plan";
import { RelayEditor } from "./RelayEditor";
import { RepairSections } from "./RepairSections";
import "./relays.css";

const progress: Record<RelayAction, MessageKey> = {
  approve: "onboarding.saving",
  defaults: "onboarding.saving",
  suggest: "relaySetup.preparing-changes",
  searchDefaults: "onboarding.searching",
  retry: "onboarding.check-checking",
  replaceWithDefaults: "relaySetup.preparing-changes",
  edit: "relaySetup.preparing-changes",
  discovery: "onboarding.searching",
  discard: "onboarding.discarding",
};

export function RelaysStep(props: StepProps & { step: RelayStep }) {
  const { setup, state, step, onCancelSignIn } = props;
  const t = useT();
  const action = useAction<RelayAction>(props);
  const snapshot = state.settled;
  const failure = state.running === null ? state.failure : null;
  const [child, setChild] = useState<ChildFailure | null>(null);
  /** The editor's list. It stays while the step is shown. */
  const [draft, setDraft] = useState<RelayDraft>([]);
  const [open, setOpen] = useState<"relays" | "discovery" | null>(null);
  const plan = relayPlan(
    snapshot,
    step,
    state.connectionFailed
      ? { failure, lastAction: null, child: null }
      : {
          failure,
          lastAction: action.last,
          child: !action.busy && child && childFailureHolds(child, snapshot, failure) ? child : null,
        },
  );
  const proposalKey = plan.proposal && `${plan.proposal.revision}:${snapshot.recoveryEpoch}`;
  /** The proposal that was asked about: another one needs its own answer. */
  const [asks, setAsks] = useState<{ action: RelayAction; proposal: string | null } | null>(null);
  const asked = asks && asks.proposal === proposalKey && !action.busy ? asks.action : null;

  const commandFor = (name: Exclude<RelayAction, "discovery">): SetupCommand => {
    switch (name) {
      case "approve":
        return {
          type: "approve",
          revision: snapshot.revision,
          recoveryEpoch: snapshot.recoveryEpoch,
          acceptsInconclusiveCheck: plan.inconclusive,
        };
      case "defaults":
        return { type: "useDefaults", step };
      case "suggest":
        return { type: "suggestRepair", step };
      case "replaceWithDefaults": {
        const { relays, inboxRelays } = snapshot.defaultRelays;
        const defaults = (step === "inboxRelays" ? inboxRelays : relays).map(({ address }) => address);
        return { type: "proposeRelays", step, reads: defaults, writes: step === "inboxRelays" ? [] : defaults };
      }
      case "searchDefaults":
        return { type: "searchDefaults" };
      case "retry":
        return { type: "retry", step };
      case "edit":
      case "discard":
        return { type: "cancelRepair" };
    }
  };

  /** Whether it does again what failed. While it runs, the button keeps the title it was pressed under. */
  const [retries, setRetries] = useState(false);
  const isRetry = (name: RelayAction) => {
    if (action.last !== name || name !== plan.primary || (name !== "approve" && name !== "defaults" && name !== "edit")) return false;
    return action.busy ? retries : failure !== null;
  };

  const perform = async (name: RelayAction) => {
    if (name === "discovery") {
      setOpen("discovery");
      return;
    }
    if (name === "edit" && plan.editsDirectly) {
      if (plan.repair) setDraft(withIds(plan.repair.draft));
      setOpen("relays");
      return;
    }
    setRetries(isRetry(name));
    setChild(null);
    const kept = name === "edit" ? draftOf(plan) : [];
    const done = await action.run(name, commandFor(name));
    if (!done || (name !== "edit" && name !== "discard")) return;
    const after: OnboardingSnapshot = setup.state().snapshot;
    if (!isWithdrawn(snapshot, after)) return;
    setDraft(kept);
    if (name === "edit" && stepOf(after, step)?.actions.includes("editRelays")) setOpen("relays");
  };
  const press = (name: RelayAction) => {
    if (asksFirst(name, plan)) setAsks({ action: name, proposal: proposalKey });
    else void perform(name);
  };

  const report = (source: ChildFailure["source"]) => (of: ChildFailure["failure"]) => {
    const { revision, recoveryEpoch } = setup.state().snapshot;
    setChild({ source, failure: of, revision, recoveryEpoch });
  };
  const close = () => setOpen(null);

  if (open === "relays") {
    return (
      <RelayEditor
        setup={setup}
        state={state}
        step={step}
        draft={draft}
        onChange={setDraft}
        onFailure={report("relays")}
        onStarted={() => setChild(null)}
        onClose={close}
      />
    );
  }
  if (open === "discovery") {
    return (
      <DiscoveryScreen
        setup={setup}
        state={state}
        step={step}
        onFailure={report("discovery")}
        onStarted={() => setChild(null)}
        onClose={close}
      />
    );
  }

  const inbox = step === "inboxRelays";
  const title = action.busy ? (inbox ? "onboarding.inbox-yours" : "onboarding.step-relays") : plan.title;
  const lines = action.busy
    ? [
        {
          text: !action.last
            ? "onboarding.check-checking"
            : action.last === "retry" && plan.status === "interrupted"
              ? "onboarding.saving"
              : progress[action.last],
        } as const,
      ]
    : plan.lines;
  const buttons = [...(plan.primary ? [plan.primary] : []), ...plan.secondary];
  const editTitle = t(relayActionTitle("edit", step));
  const questions: Partial<Record<RelayAction, { title: string; text: MessageKey; label: string; destructive: boolean }>> = {
    approve: {
      title: t("onboarding.save-unchecked-question"),
      text: "onboarding.save-unchecked-message",
      label: t("onboarding.save-anyway"),
      destructive: true,
    },
    edit: { title: editTitle, text: "relaySetup.edit-question-text", label: editTitle, destructive: false },
    replaceWithDefaults: {
      title: t("relaySetup.replace-with-defaults"),
      text: "relaySetup.replace-question-text",
      label: t("relaySetup.replace-with-defaults"),
      destructive: true,
    },
    discard: {
      title: t("onboarding.discard-relays-question"),
      text: "onboarding.discard-relays-message",
      label: t("onboarding.discard-changes"),
      destructive: true,
    },
  };
  const question = asked && questions[asked];

  return (
    <StepLayout
      {...props}
      title={stepTitle[step]}
      testId={`setup-step-${step}`}
      actions={
        <>
          {buttons.map((name) => (
            <Button
              key={name}
              emphasis={name === plan.primary ? "primary" : name === "discard" ? "danger-text" : "secondary"}
              data-testid={`relay-${name}`}
              loading={action.running === name}
              disabled={action.running !== name && action.disabled}
              onClick={() => press(name)}
            >
              {t(
                isRetry(name)
                  ? "onboarding.try-again"
                  : relayActionTitle(name, step, plan.proposal === null && name !== plan.primary),
              )}
            </Button>
          ))}
          {plan.stuck && <CancelSignIn disabled={action.busy} onCancel={onCancelSignIn} />}
        </>
      }
    >
      <Callout
        title={title}
        icon="globe"
        failed={!action.busy && plan.isProblem}
        working={action.busy}
        lines={lines}
        more={!action.busy && plan.publication ? [{ text: plan.publication }] : []}
      />
      {plan.repair && <RepairSections repair={plan.repair} showsRoles={!inbox} />}
      {plan.lists.map((list) => (
        <RelayListSection key={list.title} list={list} />
      ))}
      {asked && question && (
        <ConfirmDialog
          title={question.title}
          message={t(question.text)}
          action={{ label: question.label, destructive: question.destructive }}
          onConfirm={() => void perform(asked)}
          onClose={() => setAsks(null)}
          data-testid="relay-question"
        />
      )}
    </StepLayout>
  );
}

function RelayListSection({ list }: { list: RelayList }) {
  const t = useT();
  const id = useId();
  return (
    <section className="setup-relays" aria-labelledby={id}>
      <h2 id={id}>{t(list.title)}</h2>
      <ul className="setup-list" data-testid="relay-list">
        {list.entries.map(({ address, role, invalid }) => (
          <li key={address} className="setup-relay">
            <span dir="ltr">{address}</span>
            {role && <span className="ui-row-subtitle">{t(role)}</span>}
            {invalid && <span className="relay-problem">{t("relaySetup.invalid-address")}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}
