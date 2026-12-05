// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift, IdentityViewModel.swift,
// EncryptedNsecExportSheet.swift and Onboarding/SensitiveClipboard.swift (a copied key expires after 120 s, on this device
// only); whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift and Core/PrivateKeyExport.swift
// (the protected copy as a file). Layout: m-account, m-key-export
// Every read of the raw key waits for the user's consent: MDK notes for good that it was handled insecurely.
import { useEffect, useId, useRef, useState } from "react";
import type { AccountItem } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { type MessageKey, useT } from "../../../i18n";
import {
  Button,
  ConfirmDialog,
  CopyButton,
  IconButton,
  InfoCard,
  ListRow,
  RadioGroup,
  SectionHeading,
  Sheet,
  TextField,
  toasts,
} from "../../../ui";
import { QrCode } from "../../profile/ShareProfile";
import { RemoteSignerSection } from "./RemoteSigner";
import { isKeyPasswordLongEnough, keyExportError, keyFileMessage } from "./rules";

type RawAction = "reveal" | "copy" | "export";

const questions: Record<RawAction, { title: MessageKey; message: MessageKey; action: MessageKey }> = {
  reveal: {
    title: "accountSettings.show-question",
    message: "accountSettings.handle-key-message",
    action: "accountSettings.show-key",
  },
  copy: {
    title: "accountSettings.copy-question",
    message: "accountSettings.handle-key-message",
    action: "accountSettings.copy-key",
  },
  export: {
    title: "accountSettings.export-question",
    message: "accountSettings.export-message",
    action: "accountSettings.export-key",
  },
};

const copiedMs = 2000;

/** False once the component is gone: a key that comes later is dropped. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

/**
 * Copies a key through the back end, which takes it off the clipboard after two minutes and keeps it from other devices
 * (`copySecretText`). `copied` says so for two seconds.
 */
function useSecretCopy() {
  const t = useT();
  const { commands } = useBackend();
  const alive = useAlive();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), copiedMs);
    return () => clearTimeout(timer);
  }, [copied]);
  /** Null when it was copied, else what to tell the user. */
  const copy = async (key: string): Promise<string | null> => {
    const outcome = await commands.copySecretText(key).catch(() => ({ type: "failed" as const }));
    if (outcome.type === "failed") return t("accountSettings.could-not-copy");
    if (alive.current) setCopied(true);
    return null;
  };
  return { copied, copy };
}

/** A long value on one line: where there is no room its middle is left out, not its end. */
const MiddleCut = ({ value }: { value: string }) => (
  <>
    <span className="key-head">{value.slice(0, -8)}</span>
    <span>{value.slice(-8)}</span>
  </>
);

export function Keys({ account }: { account: AccountItem }) {
  const t = useT();
  const { commands } = useBackend();
  const alive = useAlive();
  const [asking, setAsking] = useState<RawAction | null>(null);
  const [running, setRunning] = useState<RawAction | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const { copied, copy } = useSecretCopy();
  const remoteSigner = account.externalSigning && !account.localSigning;

  const ask = (action: RawAction) => {
    if (running) return;
    setError(null);
    setAsking(action);
  };

  const perform = async (action: RawAction) => {
    setRunning(action);
    setError(null);
    try {
      const nsec = await unwrap(commands.revealNsec(account.label));
      if (!alive.current) return;
      if (action === "reveal") setRevealed(nsec);
      else {
        const failure = await copy(nsec);
        if (alive.current) setError(failure);
      }
    } catch (failure) {
      if (alive.current) setError(keyExportError(failure));
    } finally {
      if (alive.current) setRunning(null);
    }
  };

  return (
    <>
      <SectionHeading>{t("accountSettings.public-key")}</SectionHeading>
      {account.npub ? (
        <div className="key-row">
          <span className="key-value ui-mono" data-testid="public-key">
            <MiddleCut value={account.npub} />
          </span>
          {/* The public key is no secret: the ordinary copy. */}
          <CopyButton value={account.npub} label={t("ui.copy-named", { name: t("accountSettings.public-key") })} />
        </div>
      ) : (
        <p className="settings-hint">{t("accountSettings.unavailable")}</p>
      )}
      <p className="settings-hint">{t("accountSettings.public-key-hint")}</p>

      {!remoteSigner && <SectionHeading>{t("accountSettings.private-key")}</SectionHeading>}
      {remoteSigner ? (
        // A remote signer holds the key: its section is in place of the key's.
        <RemoteSignerSection account={account} />
      ) : account.localSigning ? (
        <>
          <div className="key-row">
            <span className="key-value ui-mono" aria-hidden="true" data-testid="private-key">
              {revealed === null ? <span className="key-dots">{"•".repeat(63)}</span> : <MiddleCut value={revealed} />}
            </span>
            <IconButton
              icon={copied ? "tick" : "copy"}
              size={20}
              label={copied ? t("ui.copied") : t("accountSettings.copy-private-key")}
              loading={running === "copy"}
              disabled={running !== null && running !== "copy"}
              data-testid="copy-private-key"
              onClick={() => ask("copy")}
            />
            <IconButton
              icon="eye"
              size={20}
              label={t(revealed === null ? "accountSettings.show-private-key" : "accountSettings.hide-private-key")}
              loading={running === "reveal"}
              disabled={running !== null && running !== "reveal"}
              data-testid="show-private-key"
              onClick={() => (revealed === null ? ask("reveal") : setRevealed(null))}
            />
          </div>
          <span className="ui-visually-hidden" role="status">
            {copied ? t("ui.copied") : ""}
          </span>
          <p className="settings-hint" data-testid="private-key-hint">
            {copied ? t("accountSettings.copied-for-a-while") : t("accountSettings.private-key-hint")}
          </p>
          {error && (
            <p className="settings-error" role="alert" data-testid="key-error">
              {error}
            </p>
          )}
          <ListRow
            icon="download"
            label={t("accountSettings.export-account-key")}
            subtitle={t("accountSettings.export-account-key-hint")}
            chevron
            disabled={running !== null}
            data-testid="export-key"
            onClick={() => {
              setRevealed(null);
              setError(null);
              setExporting(true);
            }}
          />
        </>
      ) : (
        <p className="settings-hint" data-testid="cannot-export">
          {t("accountSettings.cannot-export")}
        </p>
      )}

      {asking && <Consent action={asking} onConfirm={() => void perform(asking)} onClose={() => setAsking(null)} />}
      {exporting && <ExportKey account={account} onClose={() => setExporting(false)} />}
    </>
  );
}

function Consent({ action, onConfirm, onClose }: { action: RawAction; onConfirm: () => void; onClose: () => void }) {
  const t = useT();
  const question = questions[action];
  return (
    <ConfirmDialog
      title={t(question.title)}
      message={t(question.message)}
      action={{ label: t(question.action), destructive: true }}
      onConfirm={onConfirm}
      onClose={onClose}
      data-testid="key-consent"
    />
  );
}

type Kind = "protected" | "plain";
type Running = "file" | "qr" | "plain";

/** Of m-key-export: the kind of copy, the password once, and where the protected copy goes. */
function ExportKey({ account, onClose }: { account: AccountItem; onClose: () => void }) {
  const t = useT();
  const { commands } = useBackend();
  const alive = useAlive();
  const [kind, setKind] = useState<Kind>("protected");
  const [password, setPassword] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<Running | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);

  const finish = () => {
    if (!alive.current) return;
    setBusy(null);
    // Not kept, however it ended.
    setPassword("");
  };

  const show = async (running: Running, read: () => ReturnType<typeof commands.revealNsec>) => {
    setBusy(running);
    setError(null);
    try {
      const key = await unwrap(read());
      if (alive.current) setExported(key);
    } catch (failure) {
      if (alive.current) setError(keyExportError(failure));
    } finally {
      finish();
    }
  };

  const saveFile = async () => {
    setBusy("file");
    setError(null);
    try {
      const outcome = await unwrap(
        commands.saveAccountKey(account.label, password, t("accountSettings.key-file-name"), t("share.chooser-title")),
      );
      if (!alive.current) return;
      const { done, error: failure, saved } = keyFileMessage(outcome);
      if (failure) setError(failure);
      if (saved) toasts.success({ title: saved });
      if (done) onClose();
    } catch (failure) {
      if (alive.current) setError(keyExportError(failure));
    } finally {
      finish();
    }
  };

  if (exported !== null) return <ExportedKey kind={kind} value={exported} onClose={onClose} />;

  const ready = isKeyPasswordLongEnough(password);
  const short = password !== "" && !ready;
  return (
    <Sheet
      title={t("accountSettings.export-account-key")}
      onClose={onClose}
      dismissible={busy === null}
      data-testid="export-sheet"
    >
      <div className="account-sheet">
        <InfoCard icon="shield" tone="warning" title={t("accountSettings.handle-with-care")}>
          {t("accountSettings.handle-with-care-text")}
        </InfoCard>
        <div className="account-sheet-wide">
          <RadioGroup<Kind>
            label={t("accountSettings.kind-of-copy")}
            value={kind}
            disabled={busy !== null}
            options={[
              {
                value: "protected",
                label: t("accountSettings.protected"),
                subtitle: t("accountSettings.protected-hint"),
                icon: "lock",
              },
              { value: "plain", label: t("accountSettings.plain"), subtitle: t("accountSettings.plain-hint"), icon: "eye" },
            ]}
            onChange={(next) => {
              setKind(next);
              setError(null);
              setPassword("");
            }}
            data-testid="kind"
          />
        </div>
        {kind === "protected" && (
          <TextField
            kind="secure"
            label={t("accountSettings.password")}
            placeholder={t("accountSettings.password-placeholder")}
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            enterKeyHint="done"
            disabled={busy !== null}
            helper={t(short ? "accountSettings.password-too-short" : "accountSettings.password-helper")}
            data-testid="password"
          />
        )}
        {error && (
          <p className="settings-error" role="alert" data-testid="export-error">
            {error}
          </p>
        )}
        {kind === "protected" ? (
          <div className="key-export-actions">
            <Button
              icon="download"
              loading={busy === "file"}
              disabled={(!ready || busy !== null) && busy !== "file"}
              data-testid="save-key-file"
              onClick={() => void saveFile()}
            >
              {t("accountSettings.save-as-file")}
            </Button>
            <Button
              icon="qr-code"
              emphasis="secondary"
              loading={busy === "qr"}
              disabled={(!ready || busy !== null) && busy !== "qr"}
              data-testid="show-key-qr"
              onClick={() => void show("qr", () => commands.exportEncryptedSecretKey(account.label, password))}
            >
              {t("accountSettings.show-as-qr")}
            </Button>
          </div>
        ) : (
          <Button icon="eye" loading={busy === "plain"} data-testid="show-plain-key" onClick={() => setAsking(true)}>
            {t("accountSettings.show-plain-key")}
          </Button>
        )}
      </div>
      {asking && (
        <Consent
          action="export"
          onConfirm={() => void show("plain", () => commands.revealNsec(account.label))}
          onClose={() => setAsking(false)}
        />
      )}
    </Sheet>
  );
}

/** The copy, for the user to put somewhere: the protected one also as a code to scan. It is let go of when this closes. */
function ExportedKey({ kind, value, onClose }: { kind: Kind; value: string; onClose: () => void }) {
  const t = useT();
  const valueId = useId();
  const [error, setError] = useState<string | null>(null);
  const { copied, copy } = useSecretCopy();
  const title = t(kind === "protected" ? "accountSettings.protected-copy" : "accountSettings.private-key");

  const share = async () => {
    setError(null);
    try {
      await navigator.share({ text: value });
    } catch (failure) {
      // Closing the system's sheet is not a failure.
      if ((failure as { name?: string } | null)?.name !== "AbortError") setError(t("accountSettings.could-not-share"));
    }
  };

  return (
    <Sheet title={title} onClose={onClose} data-testid="exported">
      <div className="account-sheet">
        {kind === "plain" && (
          <InfoCard icon="shield" tone="warning" title={t("accountSettings.handle-with-care")}>
            {t("accountSettings.handle-with-care-text")}
          </InfoCard>
        )}
        {kind === "protected" && (
          <>
            <div className="key-qr" data-testid="key-qr">
              <QrCode text={value} label={t("accountSettings.protected-copy-qr")} />
            </div>
            <p className="settings-hint key-qr-hint">{t("accountSettings.protected-copy-hint")}</p>
          </>
        )}
        <div className="exported-key">
          <span id={valueId} className="ui-mono" data-testid="exported-key">
            {value}
          </span>
          <IconButton
            icon={copied ? "tick" : "copy"}
            size={20}
            label={copied ? t("ui.copied") : t("ui.copy-named", { name: title })}
            data-testid="copy-exported-key"
            onClick={() => {
              setError(null);
              void copy(value).then(setError);
            }}
          />
        </div>
        <p className="settings-hint" role="status" data-testid="exported-copied">
          {copied ? t("accountSettings.copied-for-a-while") : ""}
        </p>
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
        {kind === "plain" && "share" in navigator && (
          <Button icon="share" data-testid="share-key" onClick={() => void share()}>
            {t("accountSettings.share")}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
