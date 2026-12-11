// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Devices/NewDeviceLinkView.swift (Link This Device, on a device
// that signed in with the profile key) and Devices/LinkThisDeviceCopy.swift (its title). White Noise asks the other device
// over the relays and has both screens compare MDK's emoji. Devices link by QR code only (Brian, 2026-12-10, #473): this is
// a join by code (spike #474, card 3). The device shows its code for the other device to scan (flow A), or on a phone scans
// the other device's code and shows the three pictures (flow B); the other device's user approves, and the devices check
// MDK's pairing with each other. No key moves and nobody compares anything. Layout: as I have my other device here
// (LinkThisDevice, m-link-new and d-link), in the sheet of m-device-link.
import { useEffect, useRef, useState } from "react";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Button, Sheet } from "../../ui";
import { usePhoneSystem } from "../lock/phoneSystem";
import { CodeScanner } from "../lock/scanner/Scanner";
import { type CodeLinkSide, codeShownFor, defaultDeviceName, looksLikeLinkCode, platformName } from "./codeLink";
import { CheckEmoji, LinkCode, LinkEnded, LinkWaiting } from "./CodeLinkParts";
import { useCodeLink } from "./useCodeLink";
import { useDeviceLinks } from "./useDeviceLinks";

const side: CodeLinkSide = "new";

export function JoinLinkSheet() {
  const t = useT();
  const { commands } = useBackend();
  const { links, state: devices } = useDeviceLinks();
  const scope = devices.scope;
  const phone = usePhoneSystem();
  const camera = phone !== null;
  /** The computer's system; `undefined` until it is known, so the first code goes out with it (#1020). */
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
  const known = camera || desktop !== undefined;

  /** Flow A shows this device's code; flow B (phones only) scans the other device's. */
  const [mode, setMode] = useState<"show" | "scan">("show");
  const { state, run, restart } = useCodeLink();
  /** The code stopped after `codeShownFor` without a scan; "Show a new code" starts again. */
  const [stopped, setStopped] = useState(false);

  const show = () => {
    if (!scope) return;
    setMode("show");
    setStopped(false);
    void run(() => commands.showJoinCode(scope.scopeId, deviceName, platform));
  };
  const scan = async () => {
    await restart();
    setMode("scan");
  };
  const scanned = (text: string) => {
    if (!scope) return;
    void run(() => commands.scanJoinCode(scope.scopeId, text, deviceName, platform));
  };

  // The code is shown at once, once this device knows what it is and its account is open.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !known || !scope) return;
    started.current = true;
    show();
  });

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

  /** Linked: the sheet makes way for the summary of the chats that come over (#424, UI spec U35). */
  const done = (accountIdHex: string) => {
    links.sheetDismissed();
    links.linkedByCode(accountIdHex);
  };

  /** Flow A's screen; without its code while the relays connect (#465). */
  const codeScreen = (code: string | null) => (
    <>
      <div className="link-heading">
        <h2 className="link-title">{t("onboarding.link-show-title")}</h2>
        <p className="link-text">{t("onboarding.link-open-there")}</p>
      </div>
      <LinkCode code={code} label={t("onboarding.link-code-label")} />
      {camera && (
        <Button emphasis="text" data-testid="link-scan-instead" onClick={() => void scan()}>
          {t("onboarding.link-scan-instead")}
        </Button>
      )}
    </>
  );

  const body = () => {
    switch (state.type) {
      case "showingCode":
        return codeScreen(state.code);
      case "waitingForApproval":
      case "connecting":
        return <LinkWaiting text={t("onboarding.link-waiting")} />;
      case "checkEmoji":
        return (
          <>
            <h2 className="link-title">{t("onboarding.link-check-title")}</h2>
            <CheckEmoji emoji={state.emoji} label={t("onboarding.link-check-label")} />
            <LinkWaiting text={t("onboarding.link-waiting")} />
          </>
        );
      case "linking":
        return <LinkWaiting text={t("devices.linking-title")} />;
      case "linked":
        return (
          <>
            <div className="link-heading" role="status" data-testid="link-linked">
              <h2 className="link-title">{t("devices.code-linked-title")}</h2>
              <p className="link-text">{t("devices.linked-message")}</p>
            </div>
            <Button data-testid="link-done" onClick={() => done(state.accountIdHex)}>
              {t("devices.done")}
            </Button>
          </>
        );
      case "ended":
        // A scanned code without an answer may have changed: the camera again (section 7).
        if (mode === "scan" && state.reason === "noAnswer") return <Camera onScan={scanned} onShow={show} noAnswer />;
        return <LinkEnded reason={state.reason} side={side} onRetry={() => (mode === "scan" ? void scan() : show())} />;
      case "idle":
        if (mode === "scan") return <Camera onScan={scanned} onShow={show} />;
        if (stopped) {
          return (
            <div className="link-heading link-stopped" data-testid="link-stopped">
              <h2 className="link-title">{t("onboarding.link-stopped-title")}</h2>
              <p className="link-text">{t("onboarding.link-stopped-text")}</p>
              <Button data-testid="link-show-new" onClick={show}>
                {t("onboarding.link-show-new")}
              </Button>
            </div>
          );
        }
        // The code is on its way.
        return codeScreen(null);
      // A join brings no key, so there is no "Sign in as …?"; the rest are the old device's states.
      case "confirmSignIn":
      case "signingIn":
      case "pickRow":
      case "approve":
      case "sending":
        return <LinkWaiting text={t("onboarding.link-waiting")} />;
    }
  };

  return (
    <Sheet
      title={t(camera ? "onboarding.link-phone" : "onboarding.link-computer")}
      onClose={() => links.sheetDismissed()}
      data-testid="join-link-sheet"
    >
      <div className="device-flow link-flow" data-testid={`link-state-${state.type}`}>
        {body()}
      </div>
    </Sheet>
  );
}

/** Flow B's camera on the new device, with the way back to showing this device's code. */
function Camera({ onScan, onShow, noAnswer = false }: { onScan: (text: string) => void; onShow: () => void; noAnswer?: boolean }) {
  const t = useT();
  return (
    <>
      <div className="link-heading">
        <h2 className="link-title">{t("onboarding.link-scan-title")}</h2>
        <p className="link-text">{t("onboarding.link-open-there")}</p>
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
      <Button emphasis="text" data-testid="link-show-instead" onClick={onShow}>
        {t("onboarding.link-show-instead")}
      </Button>
    </>
  );
}
