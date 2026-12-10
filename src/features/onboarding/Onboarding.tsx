// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift. The welcome of an invite link
// (UI spec P0, card 9) is ours: White Noise has no invite links.
import { type ComponentType, useState } from "react";
import { useApp, useSession } from "../../app/context";
import { deviceStorage } from "../../app/session";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { twoColumnsFrom, useWindowWidth } from "../../shell/layout";
import { BackButton, Button, Logo } from "../../ui";
import { deviceLinksOf } from "../devices/useDeviceLinks";
import { oweNotificationQuestion } from "../notifications/question";
import { CreateProfile } from "./CreateProfile";
import { useOptionalSignIn, useSignUp, useSignUpModel } from "./context";
import { useComputer } from "./link/computer";
import { LinkThisDevice, type LinkThisDeviceProps } from "./link/LinkThisDevice";
import "./onboarding.css";
import type { IdentityAccount } from "./service";
import { SignInScreen } from "./setup/SignInScreen";
import { acceptedTermsKey, type Terms, terms as ourTerms } from "./terms";
import { type OtherWayIn, WelcomeBack } from "./WelcomeBack";

export interface OnboardingProps {
  /** Another profile beside those there are: no terms, and a way back. */
  addingProfile?: { onClose: () => void; onDone: () => void };
  /**
   * What "I already have a profile" opens, and the button is there when this is. With a `SignInProvider` it is the import
   * of a key and the setup check.
   */
  SignIn?: ComponentType<{ enter: (account: IdentityAccount) => Promise<void>; onClose: () => void }>;
  /**
   * The ways in beside the key: linking without the key (#1011) and guardians, once they exist. With any, "I already have a
   * profile" opens the chooser of board 1.1.2; without, it opens the key form directly, as White Noise does.
   */
  otherWaysIn?: OtherWayIn[];
  /**
   * "I have my other device here" (docs/device-linking-protocol.md): a way in beside the key, so that "I already have a
   * profile" opens the chooser. The app has it; tests of the key alone go without.
   */
  linksDevices?: boolean;
  terms?: Terms | null;
}

/** No way in beside the key and the link: there are no guardians yet. */
const noOtherWays: OtherWayIn[] = [];

export function Onboarding({
  addingProfile,
  SignIn: GivenSignIn,
  otherWaysIn = noOtherWays,
  linksDevices = false,
  terms = ourTerms,
}: OnboardingProps) {
  const { session } = useApp();
  const backend = useBackend();
  const { accounts } = useSession();
  // What the start signed out: the user may have come here only for them.
  const keyMissing = accounts.filter((account) => account.signedOut && account.keyMissing).map((a) => a.displayName);
  const signUp = useSignUp();
  const signIn = useOptionalSignIn();
  const SignIn = GivenSignIn ?? (signIn ? SignInScreen : undefined);
  const [route, setRoute] = useState<"welcome" | "waysIn" | "signIn" | "signUp" | "link">(() => {
    if (signUp.presents()) return "signUp";
    // A setup that was under way goes on. Adding a profile starts at the welcome, and signing in leads to it.
    return signIn?.setup() && !addingProfile ? "signIn" : "welcome";
  });
  const [accepted, setAccepted] = useState(() => deviceStorage().getItem(acceptedTermsKey) !== null);
  const { state: signUpState } = useSignUpModel();
  // Not for another profile beside those there are, whose links open at once.
  const invite = addingProfile ? null : (signUpState.draft.invite ?? null);
  const toAgree = addingProfile || accepted ? null : terms;
  // A sign-up on a phone has a second step, "Bring your people" (#397); one beside another profile does not, nor one made
  // from an invite (#398, which signs up below without it), and a computer opens the list with its pane (#396).
  const narrow = useWindowWidth() < twoColumnsFrom;
  const twoSteps = !addingProfile && !invite && narrow;

  const enter = async (account: IdentityAccount) => {
    // Asked once it shares an invite or sends a message, not now (#397).
    oweNotificationQuestion(account.accountIdHex);
    if (addingProfile) {
      await session.refreshAccounts();
      session.setActiveAccount(account.accountRef);
      addingProfile.onDone();
    } else {
      // First, so that the accounts are read with it as the active one and no choice of a profile is shown in between.
      session.setActiveAccount(account.accountRef);
      await session.refreshAccounts();
    }
  };

  // A computer's first screen is the code to link (#413): there the key form goes back to it, not to the chooser.
  const computer = useComputer();
  const codeFirst = computer === true && linksDevices && SignIn !== undefined && !addingProfile;

  const ways: OtherWayIn[] = linksDevices
    ? [{ way: "link", onOpen: () => setRoute("link") }, ...otherWaysIn.filter(({ way }) => way !== "link")]
    : otherWaysIn;
  const chooses = ways.length > 0;
  const keyBack = codeFirst || !chooses ? "welcome" : "waysIn";
  if (route === "waysIn" && SignIn && chooses) {
    return <WelcomeBack others={ways} onKey={() => setRoute("signIn")} onClose={() => setRoute("welcome")} />;
  }
  /** Linking without the key: from the chooser, or as a computer's first screen. */
  const linkThisDevice = (where: Pick<LinkThisDeviceProps, "onClose" | "welcome">) => {
    const links = deviceLinksOf(backend);
    return (
      <LinkThisDevice
        enter={enter}
        onSetup={async () => {
          // The source lists the account with its setup, which the sign-in then shows (createSignIn).
          await session.refreshAccounts().catch(() => {});
          setRoute("signIn");
        }}
        onUnlinked={(accountIdHex) => links.noteSetupFinished(accountIdHex)}
        onCompare={(accountIdHex) => links.compareAfterCodeLink(accountIdHex)}
        onImportKey={() => setRoute("signIn")}
        {...where}
      />
    );
  };
  if (route === "link" && SignIn && linksDevices) return linkThisDevice({ onClose: () => setRoute("waysIn") });
  if (route === "signIn" && SignIn) {
    return <SignIn enter={enter} onClose={() => setRoute(keyBack)} />;
  }
  // An invite link opened before there was a profile (UI spec P0, card 9): its welcome is the sign-up, in place of both,
  // once there is nothing to agree to.
  if (invite && !toAgree && (route === "welcome" || route === "signUp")) {
    return (
      <CreateProfile
        enter={enter}
        invite={invite}
        // After a draft that could not be restored was discarded.
        onClose={() => {
          signUp.close();
          setRoute("welcome");
        }}
        onSignIn={SignIn && (() => setRoute(chooses ? "waysIn" : "signIn"))}
      />
    );
  }
  // With an invite, the terms are agreed to on Welcome first.
  if (route === "signUp" && !(invite && toAgree)) {
    return (
      <CreateProfile
        step={twoSteps ? 1 : null}
        enter={async (account) => {
          if (twoSteps) signUp.bringPeople.owe(account.accountIdHex);
          await enter(account);
        }}
        onClose={() => {
          signUp.close();
          setRoute("welcome");
        }}
      />
    );
  }
  // Which Welcome is not known yet: neither, so that a phone opens no session and a computer shows no other buttons.
  if (computer === undefined && linksDevices && SignIn && !addingProfile && !toAgree) {
    return <div className="onboarding" data-testid="welcome-loading" />;
  }
  // After the terms, as White Noise's Welcome: the person agrees before anything is opened on a relay.
  if (codeFirst && !toAgree) return linkThisDevice({ welcome: { onNew: () => setRoute("signUp"), keyMissing } });
  return (
    <Welcome
      keyMissing={addingProfile ? [] : keyMissing}
      terms={toAgree}
      onAccept={() => {
        deviceStorage().setItem(acceptedTermsKey, "true");
        setAccepted(true);
      }}
      onClose={addingProfile?.onClose}
      onSignIn={SignIn && (() => setRoute(chooses ? "waysIn" : "signIn"))}
      onSignUp={() => setRoute("signUp")}
    />
  );
}

function Welcome({
  keyMissing,
  terms,
  onAccept,
  onClose,
  onSignIn,
  onSignUp,
}: {
  /** The names of the profiles whose private key is not on this device. */
  keyMissing: string[];
  /** What is still to be agreed to. */
  terms: Terms | null;
  onAccept: () => void;
  onClose?: () => void;
  onSignIn?: () => void;
  onSignUp: () => void;
}) {
  const t = useT();
  const [agreedNow, setAgreedNow] = useState(false);
  return (
    <div className="onboarding" data-testid="welcome">
      {onClose && (
        <header className="onboarding-header">
          <BackButton onClick={onClose} data-testid="onboarding-back" />
        </header>
      )}
      <main className="welcome">
        <div className="welcome-brand">
          <Logo />
          <h1>{t("app.name")}</h1>
          <p className="welcome-tagline">{t("onboarding.tagline")}</p>
        </div>
        <div className="welcome-actions">
          {keyMissing.length > 0 && (
            <p className="welcome-key-missing" role="status" data-testid="key-missing-notice">
              {t("onboarding.key-missing", { names: keyMissing.join(", ") })}
            </p>
          )}
          {terms ? (
            <>
              <div className="welcome-terms" data-testid="terms">
                <h2>{t("onboarding.welcome")}</h2>
                <p>
                  {t("onboarding.terms-before")}
                  <a href={terms.termsOfService} target="_blank" rel="noreferrer">
                    {t("onboarding.terms-of-service")}
                  </a>
                  {t("onboarding.terms-between")}
                  <a href={terms.acceptableUse} target="_blank" rel="noreferrer">
                    {t("onboarding.acceptable-use")}
                  </a>
                  {t("onboarding.terms-after")}
                </p>
              </div>
              <Button
                data-testid="agree"
                onClick={() => {
                  setAgreedNow(true);
                  onAccept();
                }}
              >
                {t("onboarding.agree-and-continue")}
              </Button>
            </>
          ) : (
            <>
              <Button
                // The button that had the focus is gone.
                ref={(button) => {
                  if (agreedNow) button?.focus();
                }}
                data-testid="create-account"
                onClick={onSignUp}
              >
                {t("onboarding.new-user")}
              </Button>
              {onSignIn && (
                <Button emphasis="secondary" data-testid="sign-in" onClick={onSignIn}>
                  {t("onboarding.have-profile")}
                </Button>
              )}
              <p className="welcome-note">{t("onboarding.no-phone-number")}</p>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
