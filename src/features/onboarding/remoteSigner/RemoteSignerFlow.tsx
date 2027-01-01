// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/remotesigner/
// RemoteSignerFlow.kt, RemoteSignerScreen.kt and RemoteSignerPairingContent.kt. Layout: m-welcome-back's form, as there is
// no screen of the design for it.
// Pairing with a remote signer: choose how, review the grants, pair, and sign in (or pair an account again).
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { PairingCommand, PairingStep, PairingView } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { openExternal } from "../../../backend/external";
import { followSubscription } from "../../../backend/subscription";
import { useT } from "../../../i18n";
import { Button, Icon, IconButton, ListRow, Spinner, TextField, useLatest } from "../../../ui";
import { QrCode } from "../../profile/ShareProfile";
import { useQrPath } from "../../profile/useQrPath";
import { StepBack } from "../StepBack";
import { failureMessage, linkErrorMessage } from "./failure";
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
  /** Opens the app with the account the pairing signed in with. Not with `repair`. */
  enter?: (account: { accountRef: string; accountIdHex: string; signedOut: boolean }) => Promise<void>;
  /** Pairs this account again, in place of signing in. */
  repair?: { accountRef: string; accountIdHex: string };
  /** Starts at the bunker link with this one, from the key field. */
  initialLink?: string;
  onClose: () => void;
  onFinished?: () => void;
}

/** What the page sends the core's pairing (`sendRemoteSignerFlow`); it shows the newest view either way. */
type Send = (command: PairingCommand) => Promise<boolean>;

/** The core's pairing flow (`openRemoteSignerFlow`), begun when this opens and ended when it closes. */
function usePairing(repair: string | undefined, link: string | undefined): [PairingView | null, Send] {
  const backend = useBackend();
  const [view, setView] = useState<PairingView | null>(null);
  const begun = useRef({ repair, link });
  // Views come from the subscription and from the answers: the newest wins.
  const show = useRef((next: PairingView) =>
    setView((shown) => (shown && BigInt(shown.version) > BigInt(next.version) ? shown : next)),
  );
  useEffect(() => {
    const { repair: account, link: given } = begun.current;
    return followSubscription<PairingView>(
      backend,
      (channel) => backend.commands.openRemoteSignerFlow(account ?? null, given ?? null, channel),
      { onSnapshot: show.current, onUpdate: show.current },
    );
  }, [backend]);
  const send = useRef<Send>(async (command) => {
    // A back end that is gone changes nothing on the screen.
    const answer = await backend.commands.sendRemoteSignerFlow(command).catch(() => null);
    if (answer) show.current(answer.view);
    return answer?.handled ?? true;
  });
  return [view, send.current];
}

export function RemoteSignerFlow({ enter, repair, initialLink, onClose, onFinished = onClose }: RemoteSignerFlowProps) {
  const [view, send] = usePairing(repair?.accountRef, initialLink);
  /** The pasted bunker link: a masked field, never sent anywhere but to the pairing. */
  const [link, setLink] = useState(initialLink?.trim() ?? "");
  const field = useRef<string | null>(null);
  const settings = useLatest({ enter, repair, link, onFinished });

  // The core empties the field: going back from it, or when the signer has to give a new link.
  const linkField = view?.linkField ?? null;
  useEffect(() => {
    if (linkField === null) return;
    if (field.current !== null && field.current !== linkField) setLink("");
    field.current = linkField;
  }, [linkField]);

  const done = view?.step.kind === "done" ? view.step.account : null;
  const method = view?.method ?? null;
  useEffect(() => {
    if (!done) return;
    const { enter: signIn, repair: account, link: used, onFinished: finished } = settings.current;
    // The link holds the pairing's secret: once used it leaves the clipboard, as a key does. Before the account opens,
    // which takes this screen away.
    if (method === "bunkerLink" && used.trim()) void clearClipboardIfHolding(used.trim());
    const opened = account ? Promise.resolve() : (signIn?.({ ...done, signedOut: false }) ?? Promise.resolve());
    // It is signed in: if the root cannot open it now, the app shows what the root has open.
    void opened.catch(() => {}).finally(() => finished());
  }, [done]);

  if (!view) return null;
  return (
    <FlowScreen view={view} send={send} link={link} setLink={setLink} onClose={onClose} />
  );
}

interface ScreenProps {
  view: PairingView;
  send: Send;
  link: string;
  setLink: (link: string) => void;
}

function FlowScreen({ view, send, link, setLink, onClose }: ScreenProps & { onClose: () => void }) {
  const t = useT();
  const { step } = view;
  const heading = useRef<HTMLHeadingElement>(null);

  // Each step is a screen of its own: its title has the focus.
  const titled = step.kind === "review";
  useEffect(() => heading.current?.focus(), [titled]);

  const back = () => {
    void send({ type: "back" }).then((handled) => {
      if (!handled) onClose();
    });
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
          <Body view={view} send={send} link={link} setLink={setLink} />
        </main>
        <Actions step={step} send={send} link={link} />
      </div>
    </div>
  );
}

function Body({ view, send, link, setLink }: ScreenProps) {
  const t = useT();
  const { step } = view;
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
              onClick={() => void send({ type: "choose", method: "bunkerLink" })}
              data-testid="signer-method-link"
            />
            <ListRow
              icon="qr-code"
              label={t("remoteSigner.method-code")}
              subtitle={t("remoteSigner.method-code-detail")}
              chevron
              onClick={() => void send({ type: "choose", method: "connectionCode" })}
              data-testid="signer-method-code"
            />
          </div>
        </>
      );
    case "enterLink":
      return <LinkField view={view} send={send} link={link} setLink={setLink} />;
    case "review":
      return <PermissionReview review={step.review} />;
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
function LinkField({ view, send, link, setLink }: ScreenProps) {
  const t = useT();
  const { linkError } = view;
  const edit = (text: string) => {
    setLink(text);
    if (linkError) void send({ type: "linkEdited" });
  };
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  const paste = async () => {
    const text = await Promise.resolve()
      .then(() => navigator.clipboard.readText())
      .catch(() => null);
    if (text) edit(text.trim());
    field.current?.focus();
  };
  return (
    <TextField
      ref={field}
      kind="secure"
      label={t("remoteSigner.link-label")}
      placeholder={t("remoteSigner.link-placeholder")}
      value={link}
      onChange={edit}
      helper={linkError ? undefined : t("remoteSigner.link-help")}
      error={linkError ? t(linkErrorMessage[linkError]) : undefined}
      enterKeyHint="go"
      onSubmit={() => void send({ type: "submitLink", link })}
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
function Actions({ step, send, link }: { step: PairingStep; send: Send; link: string }) {
  const t = useT();
  const [opened, setOpened] = useState<string | null>(null);
  if (step.kind === "choose" || step.kind === "signingIn" || step.kind === "done") return null;
  let primary: ReactNode = null;
  switch (step.kind) {
    case "enterLink":
      primary = (
        <Button data-testid="signer-continue" onClick={() => void send({ type: "submitLink", link })}>
          {t("remoteSigner.continue")}
        </Button>
      );
      break;
    case "review":
      primary = (
        <Button data-testid="signer-approve" onClick={() => void send({ type: "approve" })}>
          {t("remoteSigner.review-approve")}
        </Button>
      );
      break;
    case "approval":
      // "I've finished" is there only once the page was opened: a check is never confirmed unseen.
      primary = (
        <>
          {opened === step.requestId && (
            <Button data-testid="signer-approval-done" onClick={() => void send({ type: "approvalFinished" })}>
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
        <Button data-testid="signer-retry" onClick={() => void send({ type: "retry" })}>
          {t(step.startsOver ? "remoteSigner.start-over" : "remoteSigner.try-again")}
        </Button>
      );
      break;
  }
  return (
    <footer className="profile-footer signer-actions">
      {primary}
      {step.kind !== "enterLink" && (
        <Button emphasis="secondary" data-testid="signer-cancel" onClick={() => void send({ type: "back" })}>
          {t("ui.cancel")}
        </Button>
      )}
    </footer>
  );
}
