// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupActions.swift, AccountSetupCheckView.swift,
// AccountSetupRelayStepView.swift, AccountSetupProfilePresentation.swift and CreateIdentityView.swift (IdentityProfileSetupView in its account setup), and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/AccountSetupStepScreen.swift, AccountSetupRelayStep.swift and
// AccountSetupProfileStep.swift
// The screen of the one check that waits for the user, in place of the checklist.
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { OnboardingStep } from "../../../backend/backend";
import { currentLanguage, type MessageKey, useT } from "../../../i18n";
import { BackButton, Button, ConfirmDialog, Icon, type IconName, Spinner, TextField } from "../../../ui";
import { PrivacyNote } from "../PrivacyNote";
import { displayName, multilineText } from "../sanitize";
import type { AccountSetup, SetupCommand, SetupState } from "./accountSetup";
import {
  profilePlan,
  profileToSave,
  type RelayAction,
  type RelayStep,
  relayActionTitle,
  relayFailure,
  relayPlan,
} from "./plans";
import { checkFailures, deviceNotice, failureText, findingLines, followsActions, type Line, stepOf, stepTitle } from "./presentation";

interface StepProps {
  setup: AccountSetup;
  state: SetupState;
  onBack: () => void;
  onCancelSignIn: () => void;
}

export function SetupStepScreen({ step, ...props }: StepProps & { step: OnboardingStep }) {
  switch (step) {
    case "profile":
      return <ProfileStep {...props} />;
    case "relays":
    case "inboxRelays":
      return <RelaysStep {...props} step={step} />;
    case "singleDevice":
      return <DeviceStep {...props} />;
    case "keyPackage":
      return <MessagingStep {...props} />;
    case "follows":
      return <FollowsStep {...props} />;
  }
}

/** Which of a step's buttons was pressed, and whether it, or what came of it, still runs. */
function useAction<Action extends string>({ setup, state }: Pick<StepProps, "setup" | "state">) {
  const [last, setLast] = useState<Action | null>(null);
  const busy = state.running !== null;
  return {
    busy,
    /** Nothing can be pressed while nothing is heard of the setup. */
    disabled: busy || !state.connected,
    last,
    running: busy ? last : null,
    run(action: Action, command: SetupCommand) {
      setLast(action);
      return setup.send(command);
    },
  };
}

function StepLayout({
  step,
  state,
  setup,
  onBack,
  actions,
  children,
}: Pick<StepProps, "setup" | "state" | "onBack"> & { step: OnboardingStep; actions: ReactNode; children: ReactNode }) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="onboarding onboarding-form" data-testid={`setup-step-${step}`}>
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <BackButton disabled={state.running !== null} onClick={onBack} data-testid="onboarding-back" />
          <h1 ref={heading} tabIndex={-1}>
            {t(stepTitle[step])}
          </h1>
        </header>
        <main className="profile-fields">{children}</main>
        <footer className="profile-footer setup-actions">
          {state.connectionFailed ? (
            <Button data-testid="setup-retry" onClick={() => void setup.connect()}>
              {t("onboarding.try-again")}
            </Button>
          ) : (
            actions
          )}
        </footer>
      </div>
    </div>
  );
}

function Callout({
  title,
  icon,
  failed,
  working,
  lines,
  more = [],
}: {
  title: MessageKey;
  icon: IconName;
  failed?: boolean;
  working?: boolean;
  lines: Line[];
  /** After a line. */
  more?: Line[];
}) {
  const t = useT();
  const render = (line: Line) => (
    <p key={JSON.stringify(line)}>
      {t(line.text, line.values)}
      {line.address && (
        <span className="setup-address" dir="ltr">
          {line.address}
        </span>
      )}
    </p>
  );
  return (
    <section
      className={`setup-callout${failed ? " setup-callout-failed" : ""}`}
      aria-live="polite"
      aria-busy={working || undefined}
      data-testid="setup-callout"
    >
      {working ? <Spinner size={22} /> : <Icon name={failed ? "info" : icon} size={22} />}
      <div>
        <h2>{t(title)}</h2>
        {lines.map(render)}
        {lines.length > 0 && more.length > 0 && <hr />}
        {more.map(render)}
      </div>
    </section>
  );
}

function CancelSignIn({ disabled, onCancel }: { disabled: boolean; onCancel: () => void }) {
  const t = useT();
  const [asks, setAsks] = useState(false);
  return (
    <>
      <Button emphasis="danger-text" disabled={disabled} data-testid="cancel-sign-in" onClick={() => setAsks(true)}>
        {t("onboarding.cancel-sign-in")}
      </Button>
      {asks && (
        <ConfirmDialog
          title={t("onboarding.cancel-sign-in-question")}
          message={t("onboarding.cancel-sign-in-message")}
          action={{ label: t("onboarding.cancel-sign-in"), destructive: true }}
          cancelLabel={t("onboarding.keep-signing-in")}
          onConfirm={onCancel}
          onClose={() => setAsks(false)}
          data-testid="cancel-question"
        />
      )}
    </>
  );
}

/** The last action's failure, or that nothing is heard any more. */
const failureLines = ({ running, failure }: SetupState): Line[] =>
  running === null && failure ? [{ text: failureText[failure] }] : [];

function DeviceStep(props: StepProps) {
  const { setup, state, onCancelSignIn } = props;
  const t = useT();
  const action = useAction<"acknowledge" | "retry">(props);
  const snapshot = state.settled;
  const step = stepOf(snapshot, "singleDevice");
  const acknowledges = step?.actions.includes("continueAnyway") ?? false;
  const retries = step?.actions.includes("retry") ?? false;
  const own = failureLines(state);
  const failures = own.length || action.busy || !step ? own : checkFailures(step, acknowledges || retries);
  const failed = failures.length > 0;
  const date = (at: number) =>
    new Intl.DateTimeFormat(currentLanguage().locale, { dateStyle: "long" }).format(new Date(at * 1000));
  const notice = deviceNotice(!failed || acknowledges ? snapshot.singleDeviceNotice : null, date);
  const title: MessageKey = !failed
    ? "onboarding.step-device"
    : step?.status === "retryableFailure"
      ? "onboarding.device-not-checked"
      : "onboarding.setup-not-continued";
  const more: Line[] = notice.explanation.map((text) => ({ text }));
  if (setup.linksDevices) more.push({ text: "onboarding.device-link-later" });
  return (
    <StepLayout
      {...props}
      step="singleDevice"
      actions={
        acknowledges ? (
          <Button
            data-testid="acknowledge"
            loading={action.running === "acknowledge"}
            disabled={action.running !== "acknowledge" && action.disabled}
            onClick={() =>
              // The consent is to what is on this screen.
              void action.run("acknowledge", {
                type: "acknowledge",
                revision: snapshot.revision,
                recoveryEpoch: snapshot.recoveryEpoch,
              })
            }
          >
            {t(notice.action)}
          </Button>
        ) : retries ? (
          <Button
            data-testid="step-retry"
            loading={action.running === "retry"}
            disabled={action.running !== "retry" && action.disabled}
            onClick={() => void action.run("retry", { type: "retry", step: "singleDevice" })}
          >
            {t("onboarding.try-again")}
          </Button>
        ) : (
          <CancelSignIn disabled={action.busy} onCancel={onCancelSignIn} />
        )
      }
    >
      <Callout
        title={title}
        icon="smartphone"
        failed={failed}
        working={action.busy && action.last === null}
        lines={[...failures, ...(notice.finding ? [notice.finding] : [])]}
        more={more}
      />
    </StepLayout>
  );
}

function MessagingStep(props: StepProps) {
  const { state, onCancelSignIn } = props;
  const t = useT();
  const action = useAction<"retry">(props);
  const step = stepOf(state.settled, "keyPackage");
  const retries = step?.actions.includes("retry") ?? false;
  const own = failureLines(state);
  const failures = own.length || action.busy || !step ? own : checkFailures(step, retries);
  return (
    <StepLayout
      {...props}
      step="keyPackage"
      actions={
        retries ? (
          <Button
            data-testid="step-retry"
            loading={action.running === "retry"}
            disabled={action.running !== "retry" && action.disabled}
            onClick={() => void action.run("retry", { type: "retry", step: "keyPackage" })}
          >
            {t("onboarding.try-again")}
          </Button>
        ) : (
          <CancelSignIn disabled={action.busy} onCancel={onCancelSignIn} />
        )
      }
    >
      <Callout
        title={failures.length ? "onboarding.messaging-not-ready" : "onboarding.step-messaging"}
        icon="lock"
        failed={failures.length > 0}
        working={action.busy}
        lines={action.busy ? [{ text: "onboarding.messaging-preparing" }] : failures}
        more={[{ text: "onboarding.messaging-explained" }]}
      />
    </StepLayout>
  );
}

function FollowsStep(props: StepProps) {
  const { state, onCancelSignIn } = props;
  const t = useT();
  const action = useAction<"retry" | "skip" | "cancelRepair">(props);
  const step = stepOf(state.settled, "follows");
  const offered = followsActions(step?.actions ?? []);
  const { proposal } = state.settled;
  const begun = proposal?.step === "follows" && !step?.actions.includes("approveRepair") && !offered.includes("cancelRepair");
  const commands = {
    retry: { type: "retry", step: "follows" },
    skip: { type: "skip", step: "follows" },
    cancelRepair: { type: "cancelRepair" },
  } as const satisfies Record<string, SetupCommand>;
  const titles = { retry: "onboarding.try-again", skip: "onboarding.continue", cancelRepair: "onboarding.discard-changes" } as const;
  const explanation: MessageKey = !offered.length
    ? "onboarding.setup-cannot-continue"
    : begun
      ? "onboarding.update-unfinished"
      : "onboarding.follows-explained";
  const failures = failureLines(state);
  return (
    <StepLayout
      {...props}
      step="follows"
      actions={
        offered.length ? (
          offered.map((name, index) => (
            <Button
              key={name}
              emphasis={index === 0 ? "primary" : "secondary"}
              data-testid={`step-${name}`}
              loading={action.running === name}
              disabled={action.running !== name && action.disabled}
              onClick={() => void action.run(name, commands[name])}
            >
              {t(titles[name])}
            </Button>
          ))
        ) : (
          <CancelSignIn disabled={action.busy} onCancel={onCancelSignIn} />
        )
      }
    >
      <Callout
        title={failures.length ? "onboarding.setup-not-continued" : "onboarding.step-follows"}
        icon="users"
        failed={failures.length > 0}
        working={action.busy && action.last === null}
        lines={[...failures, { text: explanation }]}
        more={findingLines(step?.findings ?? [])}
      />
    </StepLayout>
  );
}

function ProfileStep(props: StepProps) {
  const { state, onBack, onCancelSignIn } = props;
  const t = useT();
  const action = useAction<"save" | "retry" | "skip" | "discard">(props);
  const plan = profilePlan(state.settled);
  const [filled] = useState({ name: plan.profile?.displayName ?? plan.profile?.name ?? "", about: plan.profile?.about ?? "" });
  const [name, setName] = useState(filled.name);
  const [about, setAbout] = useState(filled.about);
  /** A failed save that was edited since is a save again, not a retry of it. */
  const [edited, setEdited] = useState(false);
  const [asks, setAsks] = useState<"leave" | "skip" | "discard" | null>(null);
  const aboutField = useRef<HTMLTextAreaElement>(null);
  const changed = plan.primary === "save" && (name !== filled.name || about !== filled.about);
  const canSave = displayName(name) !== null;
  const { last } = action;
  const shownAbout = multilineText(plan.profile?.about ?? "");

  const save = () => {
    const profile = profileToSave(name, about, plan.profile);
    if (!profile || action.disabled) return;
    setEdited(false);
    void action.run("save", { type: "saveProfile", profile });
  };
  const leave = (exit: "leave" | "skip" | "discard") => {
    if (exit === "leave") onBack();
    else if (exit === "skip") void action.run("skip", { type: "skip", step: "profile" });
    else void action.run("discard", { type: "cancelRepair" }).then((done) => done && onBack());
  };
  const request = (exit: "leave" | "skip" | "discard") => {
    if (changed || exit === "discard") setAsks(exit);
    else leave(exit);
  };

  const failure = state.running === null ? state.failure : null;
  const failureTitle: MessageKey =
    last === "save" && plan.primary === "save" ? "onboarding.profile-not-saved" : "onboarding.setup-not-continued";
  const failureLine: MessageKey | null = !failure
    ? null
    : state.connectionFailed
      ? failureText[failure]
      : last === "skip" && plan.canSkip
        ? "onboarding.profile-skip-failed"
        : last === "discard" && plan.canDiscard
          ? "onboarding.profile-discard-failed"
          : failureText[failure];
  const progress: Record<"save" | "retry" | "skip" | "discard", MessageKey> = {
    save: "onboarding.saving",
    retry: plan.interrupted ? "onboarding.saving" : "onboarding.check-checking",
    skip: "onboarding.skipping",
    discard: "onboarding.discarding",
  };
  const lines: Line[] = action.busy
    ? [{ text: last ? progress[last] : "onboarding.check-checking" }]
    : failureLine
      ? [{ text: failureLine }]
      : plan.lines.map((text) => ({ text }));
  const problem = !action.busy && (failure !== null || plan.interrupted || plan.primary !== "save");
  const retriesSave = last === "save" && failure !== null && !edited;

  return (
    <StepLayout
      {...props}
      onBack={() => request("leave")}
      step="profile"
      actions={
        <>
          {plan.primary === "save" && (
            <Button
              type="button"
              data-testid="save-profile"
              loading={action.running === "save"}
              disabled={action.running !== "save" && (action.disabled || !canSave)}
              onClick={save}
            >
              {t(retriesSave ? "onboarding.try-again" : "onboarding.save")}
            </Button>
          )}
          {plan.primary === "retry" && (
            <Button
              data-testid="step-retry"
              loading={action.running === "retry"}
              disabled={action.running !== "retry" && action.disabled}
              onClick={() => void action.run("retry", { type: "retry", step: "profile" })}
            >
              {t("onboarding.try-again")}
            </Button>
          )}
          {plan.canSkip && (
            <Button
              emphasis="secondary"
              data-testid="step-skip"
              loading={action.running === "skip"}
              disabled={action.running !== "skip" && action.disabled}
              onClick={() => request("skip")}
            >
              {t("onboarding.not-now")}
            </Button>
          )}
          {plan.canDiscard && (
            <Button
              emphasis="danger-text"
              data-testid="step-discard"
              loading={action.running === "discard"}
              disabled={action.running !== "discard" && action.disabled}
              onClick={() => request("discard")}
            >
              {t("onboarding.discard-changes")}
            </Button>
          )}
          {!plan.primary && !plan.canSkip && <CancelSignIn disabled={action.busy} onCancel={onCancelSignIn} />}
        </>
      }
    >
      <Callout
        title={action.busy ? "onboarding.your-profile" : failure ? failureTitle : plan.title}
        icon="user"
        failed={problem}
        working={action.busy}
        lines={lines}
      />
      {plan.primary === "save" && (
        <>
          <TextField
            label={t("onboarding.name")}
            value={name}
            onChange={(next) => {
              setName(next);
              setEdited(true);
            }}
            disabled={action.busy}
            autoComplete="name"
            autoCapitalize="words"
            enterKeyHint="next"
            onSubmit={() => aboutField.current?.focus()}
            data-testid="name"
          />
          <TextField
            ref={aboutField as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
            label={t("onboarding.about")}
            placeholder={t("onboarding.about-placeholder")}
            lines={[3, 6]}
            value={about}
            onChange={(next) => {
              setAbout(next);
              setEdited(true);
            }}
            disabled={action.busy}
            autoCapitalize="sentences"
            autoCorrect
            data-testid="about"
          />
          <PrivacyNote />
        </>
      )}
      {plan.primary !== "save" && plan.profile && (
        <dl className="setup-profile" data-testid="setup-profile">
          <dt>{t("onboarding.name")}</dt>
          <dd>{displayName(plan.profile.displayName ?? plan.profile.name ?? "") ?? "–"}</dd>
          {shownAbout && (
            <>
              <dt>{t("onboarding.about")}</dt>
              <dd>{shownAbout}</dd>
            </>
          )}
        </dl>
      )}
      {asks && (
        <ConfirmDialog
          title={t("onboarding.discard-profile-question")}
          message={t("onboarding.discard-profile-message")}
          action={{ label: t("onboarding.discard-changes"), destructive: true }}
          onConfirm={() => leave(asks)}
          onClose={() => setAsks(null)}
          data-testid="discard-question"
        />
      )}
    </StepLayout>
  );
}

function RelaysStep(props: StepProps & { step: RelayStep }) {
  const { state, step, onCancelSignIn } = props;
  const t = useT();
  const action = useAction<RelayAction>(props);
  const snapshot = state.settled;
  const plan = relayPlan(snapshot, step);
  const proposalKey = plan.proposal && `${plan.proposal.revision}:${snapshot.recoveryEpoch}`;
  /** The proposal that was asked about: another one needs its own answer. */
  const [asks, setAsks] = useState<{ action: "approve" | "discard"; proposal: string | null } | null>(null);
  const asked = asks && asks.proposal === proposalKey && !action.busy ? asks.action : null;

  const commandFor = (name: RelayAction): SetupCommand => {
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
      case "searchDefaults":
        return { type: "searchDefaults" };
      case "retry":
        return { type: "retry", step };
      case "discard":
        return { type: "cancelRepair" };
    }
  };
  /** Whether it saves again what was not saved. While it runs, the button keeps the title it was pressed under. */
  const [retries, setRetries] = useState(false);
  const isRetry = (name: RelayAction) => {
    if (action.last !== name || (name !== "approve" && name !== "defaults")) return false;
    return action.busy ? retries : state.failure !== null;
  };
  const perform = (name: RelayAction) => {
    setRetries(isRetry(name));
    void action.run(name, commandFor(name));
  };
  const press = (name: RelayAction) => {
    if ((name === "discard" && plan.confirmsDiscard) || (name === "approve" && plan.inconclusive)) setAsks({ action: name, proposal: proposalKey });
    else perform(name);
  };

  const progress: Record<RelayAction, MessageKey> = {
    approve: "onboarding.saving",
    defaults: "onboarding.saving",
    searchDefaults: "onboarding.searching",
    retry: "onboarding.check-checking",
    discard: "onboarding.discarding",
  };
  const failed =
    state.running === null && state.failure
      ? state.connectionFailed
        ? { title: "onboarding.setup-not-continued" as const, text: failureText[state.failure] }
        : relayFailure(state.failure, action.last)
      : null;
  const title: MessageKey = action.busy
    ? step === "inboxRelays"
      ? "onboarding.inbox-yours"
      : "onboarding.step-relays"
    : (failed?.title ?? plan.title);
  const lines: Line[] = action.busy
    ? [{ text: action.last ? progress[action.last] : "onboarding.check-checking" }]
    : failed
      ? [{ text: failed.text }]
      : plan.lines;
  const buttons = [...(plan.primary ? [plan.primary] : []), ...plan.secondary];

  return (
    <StepLayout
      {...props}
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
              {t(isRetry(name) ? "onboarding.try-again" : relayActionTitle(name, step))}
            </Button>
          ))}
          {plan.stuck && <CancelSignIn disabled={action.busy} onCancel={onCancelSignIn} />}
        </>
      }
    >
      <Callout
        title={title}
        icon="globe"
        failed={!action.busy && (failed !== null || plan.isProblem)}
        working={action.busy}
        lines={lines}
        more={!action.busy && plan.publication ? [{ text: plan.publication }] : []}
      />
      {plan.list && (
        <section className="setup-relays" aria-labelledby="setup-relays-title">
          <h2 id="setup-relays-title">{t(plan.list.title)}</h2>
          <ul className="setup-list" data-testid="relay-list">
            {plan.list.entries.map(({ address, role }) => (
              <li key={address} className="setup-relay">
                <span dir="ltr">{address}</span>
                {role && <span className="ui-row-subtitle">{t(role)}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {asked && (
        <ConfirmDialog
          title={t(asked === "approve" ? "onboarding.save-unchecked-question" : "onboarding.discard-relays-question")}
          message={t(asked === "approve" ? "onboarding.save-unchecked-message" : "onboarding.discard-relays-message")}
          action={{
            label: t(asked === "approve" ? "onboarding.save-anyway" : "onboarding.discard-changes"),
            destructive: true,
          }}
          onConfirm={() => perform(asked)}
          onClose={() => setAsks(null)}
          data-testid="relay-question"
        />
      )}
    </StepLayout>
  );
}
