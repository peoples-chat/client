// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source for the link by code: White Noise has no keyless linking (its whitenoise-ios
// Devices/AddDeviceView.swift tells the user to sign in with the key on the new device and waits for its request). This is
// the old device's side of docs/device-linking-protocol.md: flow A (it scans), flow B (it shows a code, then the user picks
// the new device's row), worded as section 9. Layout: m-device-link (board 1.9.2) and the code tile of d-link.
// Devices link by QR code only, in both directions (Brian, 2026-12-10, #473): a phone offers both, scanning first; a
// device without a camera only shows its code. A request of a device that signed in with its key waits until this sheet is
// closed, and then says that devices link by code (ApprovalSheet).
import { useEffect, useState } from "react";
import { useSession } from "../../app/context";
import { useBackend } from "../../backend/context";
import { useT } from "../../i18n";
import { Button, Icon, Sheet } from "../../ui";
import { appLockOf } from "../lock/appLock";
import { usePhoneSystem } from "../lock/phoneSystem";
import { CodeScanner } from "../lock/scanner/Scanner";
import { looksLikeLinkCode } from "./codeLink";
import { EmojiRow, LinkCode, LinkEnded, LinkWaiting } from "./CodeLinkParts";
import { useCodeLink } from "./useCodeLink";
import { useDeviceLinks } from "./useDeviceLinks";

type Step = "warning" | "scan" | "show";

export function CodeLinkSheet() {
  const t = useT();
  const backend = useBackend();
  const { commands } = backend;
  const { links, state: devices } = useDeviceLinks();
  const { accounts } = useSession();
  const scope = devices.scope;
  // Phones scan; a computer has no camera in this app, so it shows its code (flow B first, 4.2).
  const camera = usePhoneSystem() !== null;
  const [step, setStep] = useState<Step>("warning");
  const { state, run, cancel, restart } = useCodeLink();
  const [notProven, setNotProven] = useState(false);
  const [busy, setBusy] = useState(false);

  // Flow B's code is kept out of recordings and the app switcher while it is on the screen (6.6 item 4).
  const showsCode = state.type === "showingCode";
  useEffect(() => (showsCode ? appLockOf(backend).hideWhileShown() : undefined), [backend, showsCode]);

  const owner = accounts.find(({ accountIdHex }) => accountIdHex === scope?.accountIdHex)?.displayName ?? "";
  const reason = t("devices.code-auth-reason");

  const showCode = () => {
    if (!scope) return;
    setNotProven(false);
    setStep("show");
    void run(() => commands.showSourceLinkCode(scope.scopeId));
  };
  const scan = async () => {
    setNotProven(false);
    await restart();
    setStep("scan");
  };
  const begin = () => (camera ? void scan() : showCode());
  const scanned = (text: string) => {
    if (!scope) return;
    void run(() => commands.scanLinkCode(scope.scopeId, text));
  };
  const answer = async (action: () => Promise<{ status: "ok"; data: boolean } | { status: "error"; error: unknown }>) => {
    setBusy(true);
    setNotProven(false);
    try {
      const result = await action();
      // False with the question still on the screen: the owner was not proven (6.6 item 2).
      if (result.status === "ok" && !result.data) setNotProven(true);
    } catch {
      setNotProven(true);
    } finally {
      setBusy(false);
    }
  };

  /** Flow B's screen; without its code while the relays connect (#465). */
  const showing = (code: string | null) => (
    <>
      <div className="link-heading">
        <h2 className="link-title">{t("devices.code-show-title")}</h2>
        <p className="link-text">{t("devices.code-show-text")}</p>
      </div>
      <LinkCode code={code} label={t("devices.code-label")} />
      {camera && (
        <Button emphasis="text" data-testid="link-scan-instead" onClick={() => void scan()}>
          {t("devices.code-scan-instead")}
        </Button>
      )}
    </>
  );

  const body = () => {
    switch (state.type) {
      case "showingCode":
        return showing(state.code);
      case "connecting":
        return <LinkWaiting text={t("devices.code-connecting")} />;
      case "approve":
        return (
          <>
            <NewDevice name={state.deviceName} platform={state.platform} />
            <div className="link-heading">
              <h2 className="link-title">{t("devices.code-approve-title", { name: owner })}</h2>
              <p className="link-text">{t("devices.code-approve-text")}</p>
            </div>
            <NotProven shown={notProven} />
            <div className="link-actions">
              <Button
                loading={busy}
                data-testid="link-approve"
                onClick={() => void answer(() => commands.approveCodeLink(reason))}
              >
                {t("devices.code-link")}
              </Button>
              <Button emphasis="text" disabled={busy} data-testid="link-cancel" onClick={() => void cancel()}>
                {t("devices.code-cancel")}
              </Button>
            </div>
          </>
        );
      case "pickRow":
        return (
          <>
            <NewDevice name={state.deviceName} platform={state.platform} />
            <div className="link-heading">
              <h2 className="link-title">{t("devices.code-rows-title", { name: state.deviceName })}</h2>
              <p className="link-text">{t("devices.code-rows-text")}</p>
            </div>
            <div className="link-rows" data-testid="link-rows">
              {state.rows.map((row, index) => (
                <EmojiRow
                  key={index}
                  emoji={row}
                  position={index + 1}
                  disabled={busy}
                  onPick={() => void answer(() => commands.pickLinkRow(index, reason))}
                />
              ))}
            </div>
            <p className="link-text">{t("devices.code-rows-warning")}</p>
            <NotProven shown={notProven} />
            <Button
              emphasis="text"
              disabled={busy}
              data-testid="link-none"
              onClick={() => void answer(() => commands.pickLinkRow(null, reason))}
            >
              {t("devices.code-none")}
            </Button>
          </>
        );
      case "sending":
      case "linking":
        return <LinkWaiting text={t("devices.code-sending")} />;
      case "compareCodes":
        // The devices could not compare MDK's emoji themselves (6.7 step 5). Devices link by code only, so nobody is
        // asked to compare them (#473): the new device has the profile and is not linked.
        return (
          <>
            <LinkEnded reason="linkFailed" side="old" />
            <Button data-testid="link-done" onClick={() => links.sheetDismissed()}>
              {t("devices.done")}
            </Button>
          </>
        );
      case "linked":
        return (
          <>
            <div className="link-heading" role="status" data-testid="link-linked">
              <h2 className="link-title">{t("devices.code-linked-title")}</h2>
              <p className="link-text">{t("devices.code-linked-text")}</p>
            </div>
            <Button data-testid="link-done" onClick={() => links.sheetDismissed()}>
              {t("devices.done")}
            </Button>
          </>
        );
      case "ended":
        // A scanned code without an answer may have changed: the camera again (section 7).
        if (step === "scan" && state.reason === "noAnswer") return <Camera onScan={scanned} noAnswer />;
        return <LinkEnded reason={state.reason} side="old" onRetry={begin} />;
      case "checkEmoji":
      case "waitingForApproval":
      case "confirmSignIn":
      case "signingIn":
        // The new device's states: not this device's.
        return <LinkWaiting text={t("devices.code-connecting")} />;
      case "idle":
        if (step === "warning") {
          return (
            <>
              <div className="link-warning" data-testid="link-warning">
                <Icon name="shield" size={24} />
                <div className="link-heading">
                  <h2 className="link-title">{t("devices.code-warning-title")}</h2>
                  <p className="link-text">{t("devices.code-warning-text")}</p>
                </div>
              </div>
              <Button disabled={!scope} data-testid="link-continue" onClick={begin}>
                {t("devices.code-continue")}
              </Button>
            </>
          );
        }
        if (step === "scan") {
          return (
            <>
              <Camera onScan={scanned} />
              <p className="link-instead">
                <span>{t("devices.code-no-camera-here")}</span>
                <Button emphasis="text" size="standard" data-testid="link-show-instead" onClick={showCode}>
                  {t("devices.code-show-instead")}
                </Button>
              </p>
            </>
          );
        }
        // The code is on its way.
        return showing(null);
    }
  };

  return (
    <Sheet title={t("devices.add-device")} onClose={() => links.sheetDismissed()} data-testid="code-link-sheet">
      <div className="device-flow link-flow" data-testid={`link-state-${state.type}`}>
        {body()}
      </div>
    </Sheet>
  );
}

/** Flow A's camera: only the live camera, on this screen (6.6 item 3). */
function Camera({ onScan, noAnswer = false }: { onScan: (text: string) => void; noAnswer?: boolean }) {
  const t = useT();
  return (
    <>
      <div className="link-heading">
        <h2 className="link-title">{t("devices.code-scan-title")}</h2>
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
          hint={t("devices.code-scan-title")}
          invalidHint={t("devices.code-not-a-code-hint")}
        />
      </div>
    </>
  );
}

/** The systems of the phones this app runs on, as `platformName` says them. */
const phoneSystems = ["iOS", "Android"];

/** The new device as it names itself: a claim, shown and never trusted (6.4). */
function NewDevice({ name, platform }: { name: string; platform: string }) {
  return (
    <div className="link-device" data-testid="link-device">
      <span className="link-device-icon" aria-hidden="true">
        <Icon name={phoneSystems.includes(platform) ? "smartphone" : "computer"} size={20} />
      </span>
      <span className="link-device-text">
        <span className="link-device-name">{name}</span>
        {platform && <span className="link-device-platform">{platform}</span>}
      </span>
    </div>
  );
}

function NotProven({ shown }: { shown: boolean }) {
  const t = useT();
  if (!shown) return null;
  return (
    <p className="device-error" role="alert" data-testid="link-not-proven">
      <Icon name="info" size={20} />
      <span>{t("devices.code-not-proven")}</span>
    </p>
  );
}
