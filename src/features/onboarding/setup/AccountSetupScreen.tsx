// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupView.swift and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/AccountSetupView.swift
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp } from "../../../app/context";
import { useBackendEvent } from "../../../backend/hooks";
import type { OnboardingStepState } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Button, Icon, IconButton, Spinner } from "../../../ui";
import { useSignIn } from "../context";
import type { AccountSetup, SetupState } from "./accountSetup";
import { canFinish, isDurablyReady, opensByItself } from "./accountSetup";
import {
  type CheckState,
  checkState,
  checkText,
  header,
  needsAttention,
  needsCheckAgain,
  rowTitle,
  stepToReview,
  visibleSteps,
} from "./presentation";
import type { SignInProps } from "./SignInScreen";
import { SetupStepScreen } from "./SetupStepScreen";

export function AccountSetupScreen({ setup, enter, onClose }: SignInProps & { setup: AccountSetup }) {
  const signIn = useSignIn();
  const { session, scope } = useApp();
  const state = useSyncExternalStore(setup.subscribe, setup.state);

  useEffect(() => {
    void setup.connect();
    return () => setup.suspend();
  }, [setup]);

  // The runtime closes for the background, and what was followed ends with it.
  useBackendEvent("runtimeStateChanged", ({ state: runtime }) => {
    if (runtime.phase === "running") void setup.connect();
    else setup.suspend();
  });

  const review = stepToReview(state.snapshot, state.running !== null, state.connected);
  const { reviewing } = state;
  // What the screen was about is done, or another check comes before it. While it runs, or while nothing is heard, it stays.
  const reviewEnds =
    reviewing !== null && state.running === null && state.connected && review !== reviewing;
  useEffect(() => {
    if (reviewEnds) setup.review(null);
  }, [reviewEnds, setup]);

  // Every check passed and nobody was asked anything: on to the chats without a press (#433).
  const goesOn = opensByItself(state);
  useEffect(() => {
    if (goesOn) void signIn.openChats(enter);
  }, [goesOn, signIn, enter]);

  const close = async () => {
    const cancelled = state.cancelled;
    const next = cancelled ? null : await setup.cancel();
    if (!cancelled && !next) return;
    signIn.close();
    // Another account is open meanwhile, when a profile is being added: its screens get their scope back at once.
    if (next?.type === "choose") await scope.restore();
    await session.refreshAccounts().catch(() => {});
    onClose();
  };

  if (reviewing && !reviewEnds) {
    return (
      <SetupStepScreen
        key={reviewing}
        setup={setup}
        state={state}
        step={reviewing}
        onBack={() => setup.review(null)}
        onCancelSignIn={() => void close()}
      />
    );
  }
  return (
    <Checklist
      setup={setup}
      state={state}
      onClose={() => void close()}
      onOpenChats={() => void signIn.openChats(enter)}
    />
  );
}

function Checklist({
  setup,
  state,
  onClose,
  onOpenChats,
}: {
  setup: AccountSetup;
  state: SetupState;
  onClose: () => void;
  onOpenChats: () => void;
}) {
  const t = useT();
  const { snapshot, running, failure, cancelled, opening } = state;
  const review = cancelled ? null : stepToReview(snapshot, running !== null, state.connected);
  const stalled = needsCheckAgain(state);
  const { title, text } = header(state);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  // Cancelling waits for what runs: MDK does one thing at a time.
  const closing = running === "cancel";

  return (
    <div className="onboarding onboarding-form" data-testid="account-setup">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <IconButton
            icon="close"
            label={t("ui.close")}
            disabled={running !== null || opening}
            onClick={onClose}
            data-testid="setup-close"
          />
          <p className="setup-bar-title">{t("onboarding.sign-in")}</p>
        </header>
        <main className="profile-fields">
          <div className="setup-header">
            <h1 ref={heading} tabIndex={-1}>
              {t(title)}
            </h1>
            <p className={failure ? "setup-failure" : undefined}>{t(text)}</p>
          </div>
          <p className="ui-visually-hidden" role="status">
            {`${t(title)}. ${t(text)}`}
          </p>
          <ul className="setup-list" aria-label={t("onboarding.setup-checks")}>
            {visibleSteps(snapshot.steps, setup.linksDevices, review).map((step) => (
              <li key={step.step}>
                <CheckRow
                  step={step}
                  still={stalled || failure !== null || cancelled}
                  onReview={review === step.step ? () => setup.review(step.step) : undefined}
                />
              </li>
            ))}
          </ul>
        </main>
        <footer className="profile-footer">
          {failure ? (
            <Button
              data-testid="setup-retry"
              disabled={running !== null}
              onClick={() => (failure === "closeSignIn" ? onClose() : void setup.connect())}
            >
              {t("onboarding.try-again")}
            </Button>
          ) : cancelled ? (
            <Button data-testid="setup-done" onClick={onClose}>
              {t("ui.close")}
            </Button>
          ) : !closing && (isDurablyReady(snapshot) || opening) ? (
            <Button
              data-testid="open-chats"
              loading={opening || !state.asked}
              disabled={!opening && !canFinish(state)}
              onClick={onOpenChats}
            >
              {t("onboarding.open-chats")}
            </Button>
          ) : review ? (
            <Button data-testid="review" onClick={() => setup.review(review)}>
              {t("onboarding.review-and-continue")}
            </Button>
          ) : stalled ? (
            <Button data-testid="check-again" onClick={() => void setup.send({ type: "advance" })}>
              {t("onboarding.check-again")}
            </Button>
          ) : (
            // In its place, so that nothing moves when a check ends.
            <Button loading data-testid="setup-working">
              {t(closing || snapshot.cancellationPending ? "onboarding.setup-closing" : "onboarding.check-checking")}
            </Button>
          )}
        </footer>
      </div>
    </div>
  );
}

function CheckRow({
  step,
  still,
  onReview,
}: {
  step: OnboardingStepState;
  /** Nothing runs, so nothing turns. */
  still: boolean;
  onReview?: () => void;
}) {
  const t = useT();
  const [id] = useState(() => `check-${step.step}`);
  const state = checkState(step);
  const content = (
    <>
      <CheckMark state={state} still={still} />
      <span className="ui-row-text">
        <span className="setup-row-title">{t(rowTitle[step.step])}</span>
        <span className="ui-row-subtitle">{t(checkText[state])}</span>
      </span>
    </>
  );
  if (!onReview || !needsAttention(state)) {
    return (
      <div className="ui-row setup-row" data-testid={id} data-state={state}>
        {content}
      </div>
    );
  }
  return (
    <button type="button" className="ui-row setup-row" data-testid={id} data-state={state} onClick={onReview}>
      {content}
      <span className="ui-row-chevron">
        <Icon name="chevron-right" size={18} />
      </span>
    </button>
  );
}

function CheckMark({ state, still }: { state: CheckState; still: boolean }) {
  if (state === "checking" && !still) {
    return (
      <span className="setup-mark" aria-hidden="true">
        <Spinner size={22} />
      </span>
    );
  }
  return (
    <span className={`setup-mark setup-mark-${state}`} aria-hidden="true">
      {state === "passed" && <Icon name="tick" size={18} stroke={2.6} />}
      {state === "requiredFix" && <Icon name="close" size={16} stroke={2.6} />}
      {(state === "optionalReview" || state === "acknowledgment") && <span className="setup-mark-sign">!</span>}
      {state === "skipped" && <span className="setup-mark-dash" />}
    </span>
  );
}
