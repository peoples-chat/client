// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no such step, and its sign-up ends on the chat list
// (whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityView.swift). "Bring your people", step 2 of a sign-up on a phone
// (#397, board 7.1.3; the design's m-invite), with the wording of the card.
import { type ReactNode, useState } from "react";
import { useActiveScopeId, useSession } from "../../app/context";
import { useT } from "../../i18n";
import { Button, Icon, type IconName } from "../../ui";
import { AddSomeoneHereSheet } from "../profile/AddSomeoneHere";
import { useInvites } from "../profile/useInvites";
import { useOptionalSignUp } from "./context";

/** The step's screen. "Start a group" waits for group links. */
export function BringPeople({
  sharing,
  canShare,
  onShare,
  onAddHere,
  onLater,
}: {
  /** The share sheet is open. */
  sharing: boolean;
  /** Whether a link can be made yet. */
  canShare: boolean;
  onShare: () => void;
  onAddHere: () => void;
  onLater: () => void;
}) {
  const t = useT();
  return (
    <div className="onboarding onboarding-form" data-testid="bring-people">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <div className="onboarding-title">
            <h1>{t("onboarding.bring-people")}</h1>
            <p className="onboarding-step" data-testid="bring-people-step">
              {t("onboarding.step-of", { step: 2, steps: 2 })}
            </p>
          </div>
        </header>
        <main className="ways-in">
          <p className="ways-in-intro">{t("onboarding.bring-people-text")}</p>
          <Row
            icon="user-plus"
            title={t("onboarding.send-invite-link")}
            busy={sharing || !canShare}
            onClick={onShare}
            testId="bring-people-share"
          />
          <Row icon="qr-code" title={t("profile.add-here")} onClick={onAddHere} testId="bring-people-here" />
        </main>
        <footer className="profile-footer">
          <Button emphasis="text" disabled={sharing} onClick={onLater} data-testid="bring-people-later">
            {t("onboarding.do-this-later")}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function Row({
  icon,
  title,
  busy = false,
  onClick,
  testId,
}: {
  icon: IconName;
  title: string;
  busy?: boolean;
  onClick: () => void;
  testId: string;
}) {
  return (
    <button type="button" className="way-in" disabled={busy} aria-busy={busy} onClick={onClick} data-testid={testId}>
      <span className="way-in-icon">
        <Icon name={icon} size={24} />
      </span>
      <span className="way-in-text">
        <span className="way-in-title">{title}</span>
      </span>
      <span className="way-in-chevron">
        <Icon name="chevron-right" size={18} />
      </span>
    </button>
  );
}

/**
 * The signed-in app, or "Bring your people" first while the active account owes it. Sharing a link and "Do this later" lead
 * to the chat list; "Add someone who is here" opens that screen over it (#392).
 */
export function AfterSignUp({ children }: { children: ReactNode }) {
  const signUp = useOptionalSignUp();
  const { accounts, activeAccountRef } = useSession();
  const invites = useInvites();
  // An invite is made in the account's scope, which opens with the app.
  const scopeOpen = useActiveScopeId() !== null;
  const [owed, setOwed] = useState(() => signUp?.bringPeople.owed() ?? null);
  const [sharing, setSharing] = useState(false);
  const [adding, setAdding] = useState(false);
  const active = accounts.find(
    ({ accountRef, accountIdHex }) => accountRef === activeAccountRef || accountIdHex === activeAccountRef,
  );

  const done = () => {
    signUp?.bringPeople.done();
    setOwed(null);
  };

  /** In one tap: a new invite link to the share sheet (#393). A cancelled sheet stays on the step. */
  const share = async () => {
    setSharing(true);
    const shared = await invites.share(null);
    setSharing(false);
    if (shared) done();
  };

  if (owed === null || active?.accountIdHex !== owed) {
    return (
      <>
        {children}
        {adding && <AddSomeoneHereSheet mode="invite" onClose={() => setAdding(false)} />}
      </>
    );
  }
  return (
    <BringPeople
      sharing={sharing}
      canShare={scopeOpen}
      onShare={() => void share()}
      onAddHere={() => {
        done();
        setAdding(true);
      }}
      onLater={done}
    />
  );
}
