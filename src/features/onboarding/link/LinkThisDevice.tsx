// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no keyless linking; its new device signs in with the key first
// (whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityView.swift) and then asks to link. This is the new device's side
// of docs/device-linking-protocol.md: it shows its code (flow A), or on a phone scans the old device's (flow B) and shows the
// three pictures, then asks "Sign in as …?" before anything is stored (6.4). Worded as section 9; layout: m-link-new
// (board 1.1.4) on a phone, d-link (board 2.1.10) on a computer. Without a camera it offers the import of the key (#1010).
// On a computer it is also the first screen (#413, UI spec U11, board 7.1.11), in place of White Noise's Welcome
// (whitenoise-ios/whitenoise-ios/Onboarding/WelcomeView.swift), whose two ways it keeps as quiet buttons.
import { useEffect, useRef, useState } from "react";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { Avatar, Button, LoadingState, Logo } from "../../../ui";
import { type CodeLinkSide, looksLikeLinkCode, platformName } from "../../devices/codeLink";
import { CheckEmoji, LinkCode, LinkEnded, LinkWaiting } from "../../devices/CodeLinkParts";
import { defaultDeviceName } from "../../devices/NewDeviceLinkSheet";
import { useCodeLink } from "../../devices/useCodeLink";
import { deviceLinksOf } from "../../devices/useDeviceLinks";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { CodeScanner } from "../../lock/scanner/Scanner";
import type { IdentityAccount } from "../service";
import { StepBack } from "../StepBack";
import "./link.css";

const side: CodeLinkSide = "new";

export interface LinkThisDeviceProps {
  /** Opens the app with the account that the key brought. */
  enter: (account: IdentityAccount) => Promise<void>;
  /** The key is installed, but the account's setup needs the user (`setupNeeded`). */
  onSetup: () => Promise<void>;
  /** The key arrived but MDK did not link: the app offers linking again ("Signed in on another device?"). */
  onUnlinked: (accountIdHex: string) => void;
  /** MDK's emoji are the user's to compare after all (6.7 step 5). */
  onCompare: (accountIdHex: string) => void;
  /** The import of the key: paste, a file, or a scan of its code (#1010). */
  onImportKey: () => void;
  /** Back to where the screen was opened from; the first screen has no way back. */
  onClose?: () => void;
  /**
   * The first screen of a computer (#413, UI spec U11; board 7.1.11): the code at once, with "I am new here" and "Use my
   * profile key" as the quiet ways.
   */
  welcome?: {
    /** The sign-up. */
    onNew: () => void;
    /** The names of the profiles whose private key is not on this device. */
    keyMissing: string[];
  };
}

/**
 * A code that nobody scanned stops renewing after this long, and the screen offers a new one (#413): showing a code keeps
 * a session open on a relay, and a new one every two minutes (6.8, 6.11).
 */
export const codeShownFor = 10 * 60 * 1000;

export function LinkThisDevice({ enter, onSetup, onUnlinked, onCompare, onImportKey, onClose, welcome }: LinkThisDeviceProps) {
  const t = useT();
  const backend = useBackend();
  const { commands } = backend;
  const phone = usePhoneSystem();
  const camera = phone !== null;
  /** The computer's system; `undefined` until it is known (#1020: the first code went out without it). */
  const [desktop, setDesktop] = useState<Awaited<ReturnType<typeof commands.desktopSystem>> | undefined>(undefined);
  useEffect(() => {
    if (camera) return;
    let current = true;
    commands.desktopSystem().then(
      (system) => current && setDesktop(system),
      () => current && setDesktop(null),
    );
    return () => {
      current = false;
    };
  }, [commands, camera]);
  const deviceName = defaultDeviceName(phone, t);
  const platform = platformName(phone, desktop ?? null);
  /** What this device tells the other (S1) is known: a phone's system, or a computer's once asked. */
  const known = camera || desktop !== undefined;

  /** Flow A shows this device's code; flow B (phones only) scans the other device's. */
  const [mode, setMode] = useState<"show" | "scan">("show");
  const { state, run, restart } = useCodeLink();
  /** The code stopped after `codeShownFor` without a scan; "Show a new code" starts again. */
  const [stopped, setStopped] = useState(false);
  const [entering, setEntering] = useState(false);
  /** The account the key brought, once a state named it: a link that failed after it still opens it. */
  const [signedIn, setSignedIn] = useState<string | null>(null);
  const named = state.type === "confirmSignIn" || state.type === "linking" ? state.accountIdHex : null;
  useEffect(() => {
    if (named !== null) setSignedIn(named);
  }, [named]);

  const show = () => {
    setMode("show");
    setStopped(false);
    void run(() => commands.showLinkCode(deviceName, platform));
  };

  // Ten minutes from the first code, as long as each was only renewed: then the session ends, without telling of it.
  const showing = state.type === "showingCode";
  useEffect(() => {
    if (!showing) return;
    const timer = setTimeout(() => {
      setStopped(true);
      void restart();
    }, codeShownFor);
    return () => clearTimeout(timer);
  }, [showing, restart]);
  const scan = async () => {
    await restart();
    setMode("scan");
  };

  // The code is shown at once, as soon as this device knows what it is, and a new one comes by itself every two minutes.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !known) return;
    started.current = true;
    show();
  });

  /** Into the app with the account the link signed in, as the account list names it. */
  const open = async (accountIdHex: string) => {
    setEntering(true);
    try {
      const listed = await commands.listAccounts();
      const item = listed.status === "ok" ? listed.data.accounts.find((it) => it.accountIdHex === accountIdHex) : undefined;
      await enter({ accountRef: item?.label ?? accountIdHex, accountIdHex, signedOut: false });
    } finally {
      setEntering(false);
    }
  };

  // Where the link leads on by itself: the devices could not compare MDK's emoji, or the setup needs the user.
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const key = state.type === "ended" ? state.reason : state.type;
    if (handled.current === key) return;
    if (state.type === "compareCodes") {
      handled.current = key;
      void open(state.accountIdHex).then(() => onCompare(state.accountIdHex));
    } else if (state.type === "ended" && state.reason === "setupNeeded") {
      handled.current = key;
      void onSetup();
    }
  });

  // Leaving the screen ends a handover that runs (useCodeLink).
  const back = onClose;

  // Once the key moved, this device is signed in: the way on is into the chats, not back.
  const keyMoved = ["signingIn", "linking", "compareCodes", "linked"].includes(state.type);
  const title = t(camera ? "onboarding.link-phone" : "onboarding.link-computer");
  // The first screen's quiet ways. Leaving the screen ends the session at once (useCodeLink).
  const instead = welcome ? (
    <div className="link-welcome-ways" data-testid="welcome-ways">
      <Button emphasis="text" size="standard" data-testid="create-account" onClick={welcome.onNew}>
        {t("onboarding.new-here")}
      </Button>
      <Button emphasis="text" size="standard" icon="key" data-testid="sign-in" onClick={onImportKey}>
        {t("onboarding.use-key")}
      </Button>
    </div>
  ) : camera ? (
    <p className="link-instead">
      <span>{t("onboarding.link-no-camera-other")}</span>
      <Button emphasis="text" size="standard" data-testid="link-scan-instead" onClick={() => void scan()}>
        {t("onboarding.link-scan-instead")}
      </Button>
    </p>
  ) : (
    // No camera here: the key's own import, which needs none (Brian, 2026-12-03).
    <Button emphasis="text" size="standard" icon="key" data-testid="link-import-key" onClick={importKey}>
      {t("onboarding.link-import-key")}
    </Button>
  );
  function importKey() {
    onImportKey();
  }

  const body = () => {
    switch (state.type) {
      case "showingCode":
        return (
          <div className="link-new-split">
            <div className="link-new-text">
              <div className="link-heading">
                <h2 className="link-title link-new-title">{t("onboarding.link-show-title")}</h2>
                <p className="link-text link-new-intro">{t("onboarding.link-open-there")}</p>
              </div>
              {instead}
            </div>
            <LinkCode code={state.code} label={t("onboarding.link-code-label")} />
          </div>
        );
      case "waitingForApproval":
      case "connecting":
        return (
          <>
            <LinkWaiting text={t("onboarding.link-waiting")} />
            {welcome && instead}
          </>
        );
      case "checkEmoji":
        return (
          <>
            <h2 className="link-title link-new-title">{t("onboarding.link-check-title")}</h2>
            <CheckEmoji emoji={state.emoji} label={t("onboarding.link-check-label")} />
            <LinkWaiting text={t("onboarding.link-waiting")} />
          </>
        );
      case "confirmSignIn":
        return (
          <ConfirmSignIn
            name={state.displayName}
            npub={state.npub}
            onAnswer={(accept) => void commands.answerLinkSignIn(accept).catch(() => false)}
          />
        );
      case "signingIn":
      case "linking":
      case "compareCodes":
        return <LinkWaiting text={t("onboarding.link-signing-in")} />;
      case "linked":
        return (
          <>
            <div className="link-heading" role="status" data-testid="link-linked">
              <h2 className="link-title link-new-title">{t("onboarding.link-done-title")}</h2>
              <p className="link-text link-new-intro">{t("onboarding.link-done-text")}</p>
            </div>
            <Button
              loading={entering}
              data-testid="link-open-chats"
              onClick={() => {
                // The link ends in the summary of its chats over them (#424, UI spec U35).
                deviceLinksOf(backend).linkedByCode(state.accountIdHex);
                void open(state.accountIdHex);
              }}
            >
              {t("onboarding.link-open-chats")}
            </Button>
          </>
        );
      case "ended": {
        const { reason } = state;
        if (reason === "setupNeeded") return <LinkWaiting text={t("onboarding.link-signing-in")} />;
        // A scanned code without an answer may have changed: the camera again (section 7).
        if (mode === "scan" && reason === "noAnswer") return <Camera onScan={scanned} noAnswer onShow={show} />;
        if (reason === "linkFailed") {
          const id = signedIn;
          return (
            <>
              <LinkEnded reason={reason} side={side} />
              {id !== null && (
                <Button
                  loading={entering}
                  data-testid="link-open-chats"
                  onClick={() => void open(id).then(() => onUnlinked(id))}
                >
                  {t("onboarding.link-open-chats")}
                </Button>
              )}
            </>
          );
        }
        return (
          <>
            <LinkEnded reason={reason} side={side} onRetry={() => (mode === "scan" ? void scan() : show())} />
            {!camera && instead}
          </>
        );
      }
      case "idle":
        if (mode === "scan") return <Camera onScan={scanned} onShow={show} />;
        if (stopped) {
          return (
            <div className="link-new-text link-stopped" data-testid="link-stopped">
              <div className="link-heading">
                <h2 className="link-title link-new-title">{t("onboarding.link-stopped-title")}</h2>
                <p className="link-text link-new-intro">{t("onboarding.link-stopped-text")}</p>
              </div>
              <Button data-testid="link-show-new" onClick={show}>
                {t("onboarding.link-show-new")}
              </Button>
              {!camera && instead}
            </div>
          );
        }
        // A slow relay must not keep a new person from the sign-up.
        if (welcome) {
          return (
            <>
              <LoadingState label={t("ui.loading")} />
              {instead}
            </>
          );
        }
        return <LoadingState label={t("ui.loading")} />;
      // The old device's states: not this device's.
      case "pickRow":
      case "approve":
      case "sending":
        return <LinkWaiting text={t("onboarding.link-waiting")} />;
    }
  };

  function scanned(text: string) {
    void run(() => commands.scanSourceLinkCode(text, deviceName, platform));
  }

  return (
    <div
      className={`onboarding onboarding-form link-new${welcome ? " link-welcome" : ""}`}
      data-testid={welcome ? "welcome" : "link-this-device"}
    >
      <div className="onboarding-panel link-new-panel">
        {welcome ? (
          <header className="link-welcome-brand">
            <Logo size={48} />
            <h1>{t("app.name")}</h1>
          </header>
        ) : (
          <header className="onboarding-header">
            {back && <StepBack disabled={entering || keyMoved} onClick={back} />}
            <h1>{title}</h1>
          </header>
        )}
        {welcome && welcome.keyMissing.length > 0 && (
          <p className="welcome-key-missing link-welcome-key-missing" role="status" data-testid="key-missing-notice">
            {t("onboarding.key-missing", { names: welcome.keyMissing.join(", ") })}
          </p>
        )}
        <main className="link-new-main" data-testid={`link-state-${state.type}`}>
          {body()}
        </main>
      </div>
    </div>
  );
}

/** Flow B's camera on the new device, with the way back to showing this device's code. */
function Camera({ onScan, onShow, noAnswer = false }: { onScan: (text: string) => void; onShow: () => void; noAnswer?: boolean }) {
  const t = useT();
  return (
    <>
      <div className="link-heading">
        <h2 className="link-title link-new-title">{t("onboarding.link-scan-title")}</h2>
        <p className="link-text link-new-intro">{t("onboarding.link-open-there")}</p>
        {noAnswer && (
          <p className="link-text" role="status" data-testid="link-no-answer">
            {t("devices.code-no-answer")} {t("devices.code-no-answer-text")}
          </p>
        )}
      </div>
      <div className="link-camera">
        <CodeScanner
          validate={looksLikeLinkCode}
          onScan={onScan}
          hint={t("onboarding.link-scan-title")}
          invalidHint={t("devices.code-not-a-code-hint")}
        />
      </div>
      <Button emphasis="text" size="standard" data-testid="link-show-instead" onClick={onShow}>
        {t("onboarding.link-show-instead")}
      </Button>
    </>
  );
}

/** "Sign in as …?" (6.4): the name and picture are the other device's claims, so this guards against mistakes only. */
function ConfirmSignIn({ name, npub, onAnswer }: { name: string; npub: string; onAnswer: (accept: boolean) => void }) {
  const t = useT();
  const [answered, setAnswered] = useState(false);
  const answer = (accept: boolean) => {
    if (answered) return;
    setAnswered(true);
    onAnswer(accept);
  };
  const shown = name.trim() || npub;
  return (
    <div className="link-confirm" data-testid="link-confirm">
      <Avatar name={shown} size={88} />
      <h2 className="link-title link-new-title">{t("onboarding.link-confirm-title", { name: shown })}</h2>
      <div className="link-actions">
        <Button disabled={answered} data-testid="link-confirm-yes" onClick={() => answer(true)}>
          {t("onboarding.link-confirm-yes")}
        </Button>
        <Button emphasis="text" disabled={answered} data-testid="link-confirm-no" onClick={() => answer(false)}>
          {t("onboarding.link-confirm-no")}
        </Button>
      </div>
    </div>
  );
}
