// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerFlow.kt, RemoteSignerScreen.kt and RemoteSignerPairingContent.kt. Layout: m-welcome-back's form, as there is
// no screen of the design for it.
// Pairing with a remote signer: choose how, review the grants, pair, and sign in (or pair an account again).
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { openExternal } from "../../../backend/external";
import { useT } from "../../../i18n";
import { Button, Icon, IconButton, ListRow, Spinner, TextField, useLatest } from "../../../ui";
import { QrCode } from "../../profile/ShareProfile";
import { useQrPath } from "../../profile/useQrPath";
import { StepBack } from "../StepBack";
import { failureMessage, startsOver } from "./failure";
import { createPairing, type Pairing, type Step } from "./pairing";
import { PermissionReview } from "./PermissionReview";
import "./remoteSigner.css";

/** As White Noise's copySensitiveToClipboard: a copied code leaves the clipboard after a minute. */
export const clipboardClearMs = 60_000;

/** Clears the clipboard while it still holds `value`, or when it cannot be read. */
export async function clearClipboardIfHolding(value: string) {
  const clipboard = navigator.clipboard as Clipboard | undefined;
  if (!clipboard) return;
  const held = await clipboard.readText().catch(() => null);
  if (held !== null && held.trim() !== value) return;
  await clipboard.writeText("").catch(() => {});
}

export interface RemoteSignerFlowProps {
  /** Signs in with the account of the connected pairing. Not with `repair`. */
  enter?: (account: { accountRef: string; accountIdHex: string; signedOut: boolean }) => Promise<void>;
  /** Pairs this account again, in place of signing in. */
  repair?: { accountRef: string; accountIdHex: string };
  /** Starts at the bunker link with this one, from the key field. */
  initialLink?: string;
  onClose: () => void;
  onFinished?: () => void;
}

export function RemoteSignerFlow({ enter, repair, initialLink, onClose, onFinished = onClose }: RemoteSignerFlowProps) {
  const { commands } = useBackend();
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const settings = useRef({ enter, repair, initialLink });

  useEffect(() => {
    const { enter: signIn, repair: account, initialLink: link } = settings.current;
    const created = createPairing({
      commands,
      expectedAccountHex: account?.accountIdHex,
      finish: async (pairingId) => {
        // The link holds the pairing's secret: once used it leaves the clipboard, as a key does. Before the account
        // opens, which takes this screen away.
        const { method, link: used } = created.state();
        const forget = () => {
          if (method === "bunkerLink" && used.trim()) void clearClipboardIfHolding(used.trim());
        };
        if (account) {
          await unwrap(commands.pairRemoteSignerAgain(pairingId, account.accountRef));
          forget();
          return;
        }
        const { account: signedIn } = await unwrap(commands.signInWithRemoteSigner(pairingId));
        forget();
        await signIn?.({ accountRef: signedIn.label, accountIdHex: signedIn.accountIdHex, signedOut: false });
      },
    });
    if (link !== undefined) created.choose("bunkerLink", link);
    setPairing(created);
    return () => created.dispose();
  }, [commands]);

  if (!pairing) return null;
  return <FlowScreen pairing={pairing} onClose={onClose} onFinished={onFinished} />;
}

function FlowScreen({ pairing, onClose, onFinished }: { pairing: Pairing; onClose: () => void; onFinished: () => void }) {
  const t = useT();
  const state = useSyncExternalStore(pairing.subscribe, pairing.state);
  const { step } = state;
  const heading = useRef<HTMLHeadingElement>(null);
  const finished = useLatest(onFinished);

  useEffect(() => {
    if (step.kind === "done") finished.current();
  }, [step.kind]);

  // Each step is a screen of its own: its title has the focus.
  const titled = step.kind === "review";
  useEffect(() => heading.current?.focus(), [titled]);

  const back = () => {
    if (!pairing.back()) onClose();
  };

  return (
    <div className="onboarding onboarding-form" data-testid="remote-signer">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <StepBack disabled={step.kind === "signingIn"} onClick={back} />
          <h1 ref={heading} tabIndex={-1}>
            {t(titled ? "remoteSigner.review-title" : "remoteSigner.title")}
          </h1>
        </header>
        <main className="profile-fields signer-body">
          <Body pairing={pairing} step={step} />
        </main>
        <Actions pairing={pairing} step={step} />
      </div>
    </div>
  );
}

function Body({ pairing, step }: { pairing: Pairing; step: Step }) {
  const t = useT();
  switch (step.kind) {
    case "choose":
      return (
        <>
          <p className="signer-lead">{t("remoteSigner.intro")}</p>
          <div className="signer-methods">
            <ListRow
              icon="link"
              label={t("remoteSigner.method-link")}
              subtitle={t("remoteSigner.method-link-detail")}
              chevron
              onClick={() => pairing.choose("bunkerLink")}
              data-testid="signer-method-link"
            />
            <ListRow
              icon="qr-code"
              label={t("remoteSigner.method-code")}
              subtitle={t("remoteSigner.method-code-detail")}
              chevron
              onClick={() => pairing.choose("connectionCode")}
              data-testid="signer-method-code"
            />
          </div>
        </>
      );
    case "enterLink":
      return <LinkField pairing={pairing} />;
    case "review":
      return <PermissionReview permissions={step.permissions} />;
    case "connecting":
      return <Progress title={t("remoteSigner.connecting")} detail={t("remoteSigner.connecting-detail")} />;
    case "waiting":
      return <ConnectionCode offer={step.offer} />;
    case "approval":
      return (
        <section className="signer-approval" data-testid="signer-approval">
          <h2>{t("remoteSigner.approval-title")}</h2>
          <p className="signer-hint">{t("remoteSigner.approval-body", { host: step.host })}</p>
        </section>
      );
    case "signingIn":
    case "done":
      return <Progress title={t("remoteSigner.signing-in")} />;
    case "failed":
      return (
        <section className="signer-error" aria-live="polite" data-testid="signer-error">
          <Icon name="info" size={22} />
          <p>{t(failureMessage[step.failure])}</p>
        </section>
      );
  }
}

/** Progress of a step, said as it changes. */
function Progress({ title, detail }: { title: string; detail?: string }) {
  return (
    <section className="signer-progress" role="status" data-testid="signer-progress">
      <Spinner size={28} />
      <p className="signer-progress-title">{title}</p>
      {detail && <p className="signer-hint">{detail}</p>}
    </section>
  );
}

/** A masked field with paste: the link is a secret, never shown back. */
function LinkField({ pairing }: { pairing: Pairing }) {
  const t = useT();
  const { link, linkError } = useSyncExternalStore(pairing.subscribe, pairing.state);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const paste = async () => {
    const text = await Promise.resolve()
      .then(() => navigator.clipboard.readText())
      .catch(() => null);
    if (text) pairing.setLink(text.trim());
    field.current?.focus();
  };
  return (
    <TextField
      ref={field}
      kind="secure"
      label={t("remoteSigner.link-label")}
      placeholder={t("remoteSigner.link-placeholder")}
      value={link}
      onChange={pairing.setLink}
      helper={linkError ? undefined : t("remoteSigner.link-help")}
      error={linkError ? t(linkError) : undefined}
      enterKeyHint="go"
      onSubmit={pairing.submitLink}
      trailing={
        link === "" ? (
          <IconButton
            icon="copy"
            size={20}
            label={t("ui.paste")}
            onClick={() => void paste()}
            data-testid="signer-link-paste"
          />
        ) : undefined
      }
      data-testid="signer-link"
    />
  );
}

/** The code for the signer: a QR code where it fits one, and a copy as its text alternative. */
function ConnectionCode({ offer }: { offer: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => void clearClipboardIfHolding(offer), clipboardClearMs);
    return () => clearTimeout(timer);
  }, [copied, offer]);
  const copy = async () => {
    await Promise.resolve()
      .then(() => navigator.clipboard.writeText(offer))
      .then(
      () => setCopied(true),
      () => setCopied(false),
    );
  };
  // White Noise asks the user to scan; where the code is too long for a QR code, only copying is offered.
  const scannable = useQrPath(offer) !== null;
  return (
    <section className="signer-code" data-testid="signer-code">
      <h2>{t(scannable ? "remoteSigner.code-title" : "remoteSigner.code-copy-title")}</h2>
      <p className="signer-hint">{t(scannable ? "remoteSigner.code-body" : "remoteSigner.code-copy-body")}</p>
      {scannable && <QrCode text={offer} label={t("remoteSigner.code-description")} />}
      <Button emphasis="secondary" icon="copy" data-testid="signer-code-copy" onClick={() => void copy()}>
        {t("remoteSigner.code-copy")}
      </Button>
      <p className="signer-hint" role="status">
        {copied ? t("remoteSigner.code-copied") : ""}
      </p>
      <p className="signer-hint signer-waiting">
        <Spinner size={16} />
        {t("remoteSigner.waiting")}
      </p>
    </section>
  );
}

/** The step's actions at the foot; choosing a method and signing in have none. */
function Actions({ pairing, step }: { pairing: Pairing; step: Step }) {
  const t = useT();
  const [opened, setOpened] = useState<string | null>(null);
  if (step.kind === "choose" || step.kind === "signingIn" || step.kind === "done") return null;
  let primary: ReactNode = null;
  switch (step.kind) {
    case "enterLink":
      primary = (
        <Button data-testid="signer-continue" onClick={pairing.submitLink}>
          {t("remoteSigner.continue")}
        </Button>
      );
      break;
    case "review":
      primary = (
        <Button data-testid="signer-approve" onClick={pairing.approve}>
          {t("remoteSigner.review-approve")}
        </Button>
      );
      break;
    case "approval":
      // "I've finished" is there only once the page was opened: a check is never confirmed unseen.
      primary = (
        <>
          {opened === step.requestId && (
            <Button data-testid="signer-approval-done" onClick={pairing.approvalFinished}>
              {t("remoteSigner.approval-done")}
            </Button>
          )}
          <Button
            emphasis="secondary"
            data-testid="signer-approval-open"
            onClick={() => {
              setOpened(step.requestId);
              void openExternal(step.url);
            }}
          >
            {t("remoteSigner.approval-open")}
          </Button>
        </>
      );
      break;
    case "failed":
      primary = (
        <Button data-testid="signer-retry" onClick={pairing.retry}>
          {t(startsOver(step.failure) ? "remoteSigner.start-over" : "remoteSigner.try-again")}
        </Button>
      );
      break;
  }
  return (
    <footer className="profile-footer signer-actions">
      {primary}
      {step.kind !== "enterLink" && (
        <Button emphasis="secondary" data-testid="signer-cancel" onClick={() => pairing.back()}>
          {t("ui.cancel")}
        </Button>
      )}
    </footer>
  );
}
