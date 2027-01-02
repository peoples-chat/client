// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift, IdentityViewModel.swift,
// EncryptedNsecExportSheet.swift and Onboarding/SensitiveClipboard.swift (a copied key expires after 120 s, on this device
// only); whitenoise-mac/whitenoise-mac/Views/Settings/EncryptedPrivateKeyExportSheet.swift and Core/PrivateKeyExport.swift
// (the protected copy as a file). Layout: m-key-export as revised (5.1.l: the protected copy first; 5.1.n: the keys
// themselves behind "More options")
// Every read of the raw key waits for the user's consent: MDK notes for good that it was handled insecurely.
import { useEffect, useId, useRef, useState } from "react";
import type { AccountItem } from "../../../backend/backend";
import { unwrap } from "../../../backend/call";
import { useBackend } from "../../../backend/context";
import { useLoad } from "../../../backend/hooks";
import { type MessageKey, useLanguage, useT } from "../../../i18n";
import {
  Button,
  ConfirmDialog,
  CopyButton,
  Icon,
  IconButton,
  InfoCard,
  ListRow,
  SectionHeading,
  Sheet,
  TextField,
  toasts,
} from "../../../ui";
import { QrCode } from "../../profile/ShareProfile";
import { backupText, markBackedUp, useBackup } from "./backup";
import { keyExportError, keyFileMessage, keyPasswordLength } from "./rules";

type RawAction = "reveal" | "copy";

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

/**
 * The page "Profile key and ID" opens. With the key on this device it is the export (5.1.l), and the public and private
 * key are one tap further, behind "More options" (5.1.n). A key held elsewhere has nothing to export: its page shows the
 * public key. The signer that holds it has its own row on Advanced, "Signer app" (U13), where White Noise's IdentityView
 * shows it below the public key.
 */
export function Keys({ account }: { account: AccountItem }) {
  const t = useT();
  const [more, setMore] = useState(false);

  if (!account.localSigning) {
    return (
      <>
        <PublicKey account={account} />
        <SectionHeading>{t("accountSettings.private-key")}</SectionHeading>
        <p className="settings-hint" data-testid="cannot-export">
          {t("accountSettings.cannot-export")}
        </p>
      </>
    );
  }

  return (
    <>
      <ExportKey account={account} />
      <ListRow
        label={t("accountSettings.more-options")}
        subtitle={t("accountSettings.more-options-hint")}
        expanded={more}
        trailing={
          <span className="ui-row-chevron">
            <Icon name={more ? "chevron-down" : "chevron-right"} size={18} />
          </span>
        }
        onClick={() => setMore((open) => !open)}
        data-testid="key-more-options"
      />
      {more && (
        <div className="key-more" data-testid="key-more">
          <PublicKey account={account} />
          <PrivateKey account={account} />
        </div>
      )}
    </>
  );
}

function PublicKey({ account }: { account: AccountItem }) {
  const t = useT();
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
    </>
  );
}

/** The plain key, hidden until asked for, and copied only for two minutes (5.1.n; IdentityView's private key). */
function PrivateKey({ account }: { account: AccountItem }) {
  const t = useT();
  const { commands } = useBackend();
  const alive = useAlive();
  const [asking, setAsking] = useState<RawAction | null>(null);
  const [running, setRunning] = useState<RawAction | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { copied, copy } = useSecretCopy();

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
      <SectionHeading>{t("accountSettings.private-key")}</SectionHeading>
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
      {asking && <Consent action={asking} onConfirm={() => void perform(asking)} onClose={() => setAsking(null)} />}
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

type Running = "file" | "qr";

/** Of m-key-export as revised (5.1.l): the warning, the password once, and where the protected copy goes. */
function ExportKey({ account }: { account: AccountItem }) {
  const t = useT();
  const { locale } = useLanguage();
  const { commands } = useBackend();
  const alive = useAlive();
  const backup = useBackup(account.accountIdHex);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<Running | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const field = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const wasShown = useRef(false);
  useEffect(() => {
    // The code is closed, and the button that opened it went off with the password: the field takes the focus.
    if (wasShown.current && exported === null) field.current?.focus({ preventScroll: true });
    wasShown.current = exported !== null;
  }, [exported]);

  const finish = () => {
    if (!alive.current) return;
    setBusy(null);
    // Not kept, however it ended.
    setPassword("");
  };

  const showQr = async () => {
    setBusy("qr");
    setError(null);
    try {
      const key = await unwrap(commands.exportEncryptedSecretKey(account.label, password));
      // Shown, so it can be scanned: that is a backup too (#410).
      markBackedUp(commands, account.accountIdHex, "code");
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
      const { done, error: failure, saved } = keyFileMessage(outcome);
      // Saved, or handed to a share target that took it: a closed panel or sheet is no backup (#410).
      if (done) markBackedUp(commands, account.accountIdHex, "file");
      if (!alive.current) return;
      if (failure) setError(failure);
      if (saved) toasts.success({ title: saved });
    } catch (failure) {
      if (alive.current) setError(keyExportError(failure));
    } finally {
      finish();
    }
  };

  // The shortest password is the core's to say. Until it has, none is long enough.
  const limits = useLoad(commands.limits).state;
  const minimum = limits.status === "ready" ? limits.data.keyPasswordMinimum : null;
  const ready = minimum !== null && keyPasswordLength(password) >= minimum;
  const short = password !== "" && minimum !== null && !ready;
  return (
    <section className="key-export" aria-label={t("accountSettings.export-account-key")} data-testid="key-export">
      {/* Neutral, not a warning: backing up is offered, not alarmed about (#410). */}
      <InfoCard icon="shield" tone="info" title={t("accountSettings.backup-why")} data-testid="backup-why">
        {t("accountSettings.backup-why-text")}
      </InfoCard>
      <p className="settings-hint" role="status" data-testid="backup-state">
        {backup && backupText(backup, t, locale)}
      </p>
      <TextField
        ref={field}
        kind="secure"
        label={t("accountSettings.password")}
        placeholder={minimum === null ? undefined : t("accountSettings.password-placeholder", { minimum })}
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        enterKeyHint="done"
        disabled={busy !== null}
        helper={short ? t("accountSettings.password-too-short", { minimum }) : t("accountSettings.password-helper")}
        data-testid="password"
      />
      {error && (
        <p className="settings-error" role="alert" data-testid="export-error">
          {error}
        </p>
      )}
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
          onClick={() => void showQr()}
        >
          {t("accountSettings.show-as-qr")}
        </Button>
      </div>
      {exported !== null && <ExportedKey value={exported} onClose={() => setExported(null)} />}
    </section>
  );
}

/** The protected copy, as a code to scan and as text. It is let go of when this closes. */
function ExportedKey({ value, onClose }: { value: string; onClose: () => void }) {
  const t = useT();
  const valueId = useId();
  const [error, setError] = useState<string | null>(null);
  const { copied, copy } = useSecretCopy();
  const title = t("accountSettings.protected-copy");

  return (
    <Sheet title={title} onClose={onClose} data-testid="exported">
      <div className="account-sheet">
        <div className="key-qr" data-testid="key-qr">
          <QrCode text={value} label={t("accountSettings.protected-copy-qr")} />
        </div>
        <p className="settings-hint key-qr-hint">{t("accountSettings.protected-copy-hint")}</p>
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
      </div>
    </Sheet>
  );
}
