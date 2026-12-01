// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/AccountSetupRecoveryLayout.swift,
// AccountSetupActions.swift and AccountSetupCheckView.swift, and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/AccountSetupStepScreen.swift
// What the screens of the steps have in common.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type MessageKey, useT } from "../../../i18n";
import { BackButton, Button, ConfirmDialog, Icon, type IconName, Spinner } from "../../../ui";
import type { AccountSetup, SetupCommand, SetupState } from "./accountSetup";
import { failureText, type Line } from "./presentation";

export interface StepProps {
  setup: AccountSetup;
  state: SetupState;
  onBack: () => void;
  onCancelSignIn: () => void;
}

/** Which of a step's buttons was pressed, and whether it, or what came of it, still runs. */
export function useAction<Action extends string>({ setup, state }: Pick<StepProps, "setup" | "state">) {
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

export function StepLayout({
  title,
  testId,
  state,
  setup,
  onBack,
  actions,
  children,
}: Pick<StepProps, "setup" | "state" | "onBack"> & {
  title: MessageKey;
  testId: string;
  actions: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="onboarding onboarding-form" data-testid={testId}>
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <BackButton disabled={state.running !== null} onClick={onBack} data-testid="onboarding-back" />
          <h1 ref={heading} tabIndex={-1}>
            {t(title)}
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

export function Callout({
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

export function CancelSignIn({ disabled, onCancel }: { disabled: boolean; onCancel: () => void }) {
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
export const failureLines = ({ running, failure }: SetupState): Line[] =>
  running === null && failure ? [{ text: failureText[failure] }] : [];
