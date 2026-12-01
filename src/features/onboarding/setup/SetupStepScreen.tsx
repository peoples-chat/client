// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupActions.swift, AccountSetupCheckView.swift,
// AccountSetupProfilePresentation.swift and CreateIdentityView.swift (IdentityProfileSetupView in its account setup), and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/AccountSetupStepScreen.swift and AccountSetupProfileStep.swift
// The screen of the one check that waits for the user, in place of the checklist.
import { useRef, useState } from "react";
import type { OnboardingStep } from "../../../backend/backend";
import { currentLanguage, type MessageKey, useT } from "../../../i18n";
import { Button, ConfirmDialog, TextField } from "../../../ui";
import { PrivacyNote } from "../PrivacyNote";
import { RelaysStep } from "../relays/RelaysStep";
import { displayName, multilineText } from "../sanitize";
import type { SetupCommand } from "./accountSetup";
import { profilePlan, profileToSave } from "./plans";
import { checkFailures, deviceNotice, failureText, findingLines, followsActions, type Line, stepOf, stepTitle } from "./presentation";
import { Callout, CancelSignIn, failureLines, StepLayout, type StepProps, useAction } from "./StepLayout";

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
      title={stepTitle.singleDevice}
      testId="setup-step-singleDevice"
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
      title={stepTitle.keyPackage}
      testId="setup-step-keyPackage"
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
      title={stepTitle.follows}
      testId="setup-step-follows"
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
      title={stepTitle.profile}
      testId="setup-step-profile"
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
