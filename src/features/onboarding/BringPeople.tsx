// SPDX-License-Identifier: AGPL-3.0-only
// Not translated: White Noise has no such step, and its sign-up ends on the chat list
// (whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityView.swift). "Bring your people", step 2 of a sign-up on a phone
// (#397, board 7.1.3; the design's m-invite), with the wording of the card.
import { type ReactNode, useState } from "react";
import { useActiveScopeId, useSession } from "../../app/context";
import { useT } from "../../i18n";
import { Button, LiveArt } from "../../ui";
import { together } from "../../ui/art/LiveArt";
import { AddSomeoneHereSheet } from "../profile/AddSomeoneHere";
import { useInvites } from "../profile/useInvites";
import { useOptionalSignUp } from "./context";

/** The step's screen. "Start a group" waits for group links. */
export function BringPeople({
  name,
  sharing,
  canShare,
  onShare,
  onAddHere,
  onLater,
}: {
  /** The new person's own. */
  name: string;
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
        <main className="bring">
          <LiveArt className="bring-people-art" draw={together} />
          <h1 className="title-cut">{t("onboarding.bring-people", { name })}</h1>
          <p className="ui-visually-hidden" data-testid="bring-people-step">
            {t("onboarding.step-of", { step: 2, steps: 2 })}
          </p>
          <p className="bring-text">{t("onboarding.bring-people-text")}</p>
          <button type="button" className="link-button bring-here" data-testid="bring-people-here" onClick={onAddHere}>
            {t("profile.add-here")}
          </button>
        </main>
        <footer className="profile-footer bring-footer">
          <Button loading={sharing} disabled={!canShare} onClick={onShare} data-testid="bring-people-share">
            {t("onboarding.send-invite-link")}
          </Button>
          <Button emphasis="secondary" disabled={sharing} onClick={onLater} data-testid="bring-people-later">
            {t("onboarding.do-this-later")}
          </Button>
        </footer>
      </div>
    </div>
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
      name={active.displayName ?? ""}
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
