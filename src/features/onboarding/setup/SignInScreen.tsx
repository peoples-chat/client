// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityView.swift and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/OnboardingSignInView.swift and OnboardingKeyField.swift; the scanner and the
// password-protected copy: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/IdentityEntryForm.kt
// and whitenoise-ios/whitenoise-ios/Onboarding/PrivateKeyQRScanner.swift; the remote signer's way in:
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/onboarding/SignInScreen.kt and OnboardingScreen.kt
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp, useSession } from "../../../app/context";
import type { KeyInput } from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { hasCode } from "../../../backend/call";
import { presentError, useT } from "../../../i18n";
import { Button, ConfirmDialog, IconButton, LoadingState, Sheet, TextField, toasts } from "../../../ui";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { CodeScanner } from "../../lock/scanner/Scanner";
import { useAccountSetup, useSignIn } from "../context";
import { RemoteSignerFlow } from "../remoteSigner/RemoteSignerFlow";
import { createRecovery, type RecoveryProfile } from "../relays/recovery";
import { RecoveryIdentity, RecoveryScreen } from "../relays/RecoveryScreen";
import type { IdentityAccount } from "../service";
import { StepBack } from "../StepBack";
import { AccountSetupScreen } from "./AccountSetupScreen";
import { pastedKey } from "./nsec";
import { createPasteTracker } from "./sensitiveClipboard";
import "./setup.css";
import type { SignInQuestion } from "./signIn";

export interface SignInProps {
  /** Opens the app with the account. */
  enter: (account: IdentityAccount) => Promise<void>;
  onClose: () => void;
}

export function SignInScreen(props: SignInProps) {
  const setup = useAccountSetup();
  if (setup) return <AccountSetupScreen key={setup.accountIdHex} setup={setup} {...props} />;
  return <SignInStart {...props} />;
}

/** The profiles that cannot be opened, when there are any, and the form for a key. */
function SignInStart({ enter, onClose }: SignInProps) {
  const t = useT();
  const backend = useBackend();
  const { session } = useApp();
  const { activeAccountRef } = useSession();
  const active = useRef(activeAccountRef);
  useEffect(() => {
    active.current = activeAccountRef;
  }, [activeAccountRef]);
  const [recovery] = useState(() =>
    createRecovery({
      backend,
      isActive: ({ label, accountIdHex }) => active.current === label || active.current === accountIdHex,
      refresh: () => session.refreshAccounts(),
    }),
  );
  const state = useSyncExternalStore(recovery.subscribe, recovery.state);
  /** The form that was chosen over the profiles. */
  const [form, setForm] = useState<{ profile: RecoveryProfile | null; message?: string } | null>(null);
  /** While a key is imported its form stays, whatever becomes of the profiles. */
  const [importing, setImporting] = useState(false);
  /** The remote signer's flow is open, with the bunker link that was put in the key field. */
  const [remoteSigner, setRemoteSigner] = useState<{ link?: string } | null>(null);

  useEffect(() => void recovery.load(), [recovery]);
  useBackendEvent("accountsChanged", () => void recovery.load());
  useBackendEvent("runtimeStateChanged", ({ state: runtime }) => {
    if (runtime.phase === "running") void recovery.load();
  });

  if (remoteSigner) {
    return (
      <RemoteSignerFlow
        enter={enter}
        initialLink={remoteSigner.link}
        onClose={() => setRemoteSigner(null)}
        onFinished={() => setRemoteSigner(null)}
      />
    );
  }
  if (state.status === "loading") {
    return (
      <div className="onboarding onboarding-form" data-testid="sign-in-loading">
        <div className="onboarding-panel">
          <header className="onboarding-header">
            <StepBack onClick={onClose} />
            <h1>{t("onboarding.sign-in")}</h1>
          </header>
          <LoadingState label={t("relaySetup.recovery-loading")} />
        </div>
      </div>
    );
  }
  if (!form && !importing && recovery.hasProfiles()) {
    return (
      <RecoveryScreen
        state={state}
        onRun={(action, account) =>
          void recovery.run(action, account).then((done) => {
            if (recovery.hasProfiles()) return;
            setForm({ profile: null, message: done && action === "remove" ? t("relaySetup.removed") : undefined });
          })
        }
        onSignIn={(profile) => setForm({ profile })}
        onClose={onClose}
      />
    );
  }
  return (
    <KeyForm
      enter={enter}
      profile={form?.profile ?? null}
      message={form?.message}
      onUseRemoteSigner={(link) => setRemoteSigner({ link })}
      onImporting={(imports) => {
        setImporting(imports);
        // A failed import can leave a profile to recover.
        if (!imports) void recovery.load();
      }}
      onClose={() => {
        if (recovery.hasProfiles()) setForm(null);
        else onClose();
      }}
    />
  );
}

const noKey: KeyInput = { type: "none" };

/**
 * What the core says the key field holds (`classifyKeyInput`). `kind` is for what the form shows: the answer to the text
 * as it stands, the last answer while the next is on its way, and "unknown" before the first. `known` is the answer to
 * the text as it stands, once it came; `ask` answers for a text to act on before that.
 */
function useKeyInput(text: string) {
  const { commands } = useBackend();
  const asked = useRef<{ text: string; answer: Promise<KeyInput> } | null>(null);
  const [ask] = useState(() => (text: string): Promise<KeyInput> => {
    if (asked.current?.text !== text) {
      const answer =
        text.trim() === "" ? Promise.resolve(noKey) : commands.classifyKeyInput(text, "field").catch(() => noKey);
      asked.current = { text, answer };
    }
    return asked.current.answer;
  });
  const [answered, setAnswered] = useState<{ text: string; input: KeyInput } | null>(null);
  useEffect(() => {
    let current = true;
    // An emptied field's answer takes the last key's place here.
    void ask(text).then((input) => {
      if (current) setAnswered({ text, input });
    });
    return () => {
      current = false;
    };
  }, [ask, text]);
  const kind: KeyInput["type"] | "unknown" =
    text.trim() === "" ? "none" : answered && answered.text.trim() !== "" ? answered.input.type : "unknown";
  return { kind, known: answered?.text === text ? answered.input : null, ask };
}

function KeyForm({
  enter,
  profile,
  message,
  onImporting,
  onUseRemoteSigner,
  onClose,
}: SignInProps & {
  /** Whose key is asked for. Another one is taken too. */
  profile: RecoveryProfile | null;
  message?: string;
  onImporting: (importing: boolean) => void;
  /** Opens the remote signer's flow; `link` is a bunker link put in the key field. */
  onUseRemoteSigner: (link?: string) => void;
}) {
  const t = useT();
  const signIn = useSignIn();
  const { session } = useApp();
  const backend = useBackend();
  /** A pasted key goes from the clipboard after the sign-in, or when the form is left (SensitiveClipboard). */
  const [pastes] = useState(() => createPasteTracker(backend));
  const [key, setKey] = useState("");
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<SignInQuestion | null>(null);
  const answer = useRef<((goesOn: boolean) => void) | null>(null);
  const field = useRef<HTMLInputElement>(null);
  /** The field is disabled meanwhile; `busy` in the state comes too late for a second press. */
  const importing = useRef(false);
  /** The core is asked what the field holds, for a press that came before its answer. */
  const deciding = useRef(false);
  /** The password-protected copy that waits for its password. */
  const [locked, setLocked] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  /** What a scan, a file or the back end said about the key; it goes with the next change. */
  const [keyError, setKeyError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  /** Scanning is for phones; a computer pastes or opens a file. */
  const canScan = usePhoneSystem() !== null;
  const fileInput = useRef<HTMLInputElement>(null);

  const empty = key.trim() === "";
  const keyInput = useKeyInput(key);
  const { commands } = backend;
  /** Not known to be none of what the form takes: nothing is called wrong before the core answered. */
  const invalid = !empty && keyInput.kind === "none";
  const valid = !empty && keyInput.kind !== "none" && keyInput.kind !== "unknown";

  const resolve = (goesOn: boolean) => {
    answer.current?.(goesOn);
    answer.current = null;
  };

  useEffect(() => {
    field.current?.focus();
    return () => {
      // Nobody answers any more.
      answer.current?.(false);
      void pastes.dismiss();
    };
  }, [pastes]);

  // A failed import leaves an empty field, to try again in.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && !question) field.current?.focus();
    wasBusy.current = busy;
  }, [busy, question]);

  const change = (next: string) => {
    // Typed spaces are left to see; what was put in at once is a key that was copied with them.
    const value = next.length - key.length > 1 ? pastedKey(next) : next;
    setKey(value);
    setKeyError(null);
    pastes.changed(value);
    if (value === "") setShown(false);
  };

  const paste = async () => {
    pastes.pasting();
    let text = "";
    try {
      text = pastedKey(await navigator.clipboard.readText());
      if (text) {
        setKey(text);
        setKeyError(null);
      }
    } catch {
      // The system said no. The keyboard's way still works.
    }
    pastes.changed(text);
    field.current?.focus();
  };

  /** A protected copy asks for its password at once; a private key is only filled in, to be checked first (IdentityEntryForm). */
  const take = (read: KeyInput | null, unreadable: string) => {
    if (read?.type === "privateKey") {
      setKeyError(null);
      setKey(read.nsec);
      pastes.changed(read.nsec);
      field.current?.focus();
      return;
    }
    if (read?.type !== "protectedKey") {
      setKeyError(unreadable);
      return;
    }
    setKeyError(null);
    setKey("");
    setShown(false);
    setPasswordError(null);
    setLocked(read.copy);
  };

  /** What a code or a file holds, as the core reads it. */
  const readKey = (text: string) => commands.classifyKeyInput(text, "read").catch(() => null);
  // The camera sees the same code many times: the core is asked about it once.
  const lastScan = useRef<{ payload: string; read: ReturnType<typeof readKey> } | null>(null);
  const scanned = (payload: string) => {
    if (lastScan.current?.payload !== payload) lastScan.current = { payload, read: readKey(payload) };
    return lastScan.current.read;
  };
  const holdsKey = (read: KeyInput | null) => read?.type === "privateKey" || read?.type === "protectedKey";

  const openFile = async (file: File | undefined) => {
    if (!file) return;
    // A key file holds one line; anything much longer is no key file.
    if (file.size > 4096) {
      take(null, t("onboarding.not-a-key-file"));
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setKeyError(t("onboarding.key-file-unreadable"));
      return;
    }
    take(await readKey(text), t("onboarding.not-a-key-file"));
  };

  const submit = () => {
    if (empty || importing.current || deciding.current) return;
    const text = key;
    if (keyInput.known) {
      void goOn(text, keyInput.known);
      return;
    }
    // Pressed before the core said what the field holds.
    deciding.current = true;
    void keyInput.ask(text).then((input) => {
      deciding.current = false;
      void goOn(text, input);
    });
  };

  /** Goes on with what the core said `text`, the field's, is. */
  const goOn = async (text: string, input: KeyInput) => {
    if (input.type === "none" || importing.current) return;
    if (input.type === "bunkerLink") {
      onUseRemoteSigner(text.trim());
      return;
    }
    if (input.type === "protectedKey") {
      take(input, "");
      return;
    }
    importing.current = true;
    // The key is gone from the screen before anything is waited for.
    setKey("");
    setShown(false);
    setBusy(true);
    onImporting(true);
    // The core clears by the paste it knows of when the sign-in ends.
    await pastes.settled();
    await runImport(input.nsec);
  };

  /** Opens the protected copy with `password` in the back end, and signs in with what it holds. */
  const unlock = async (password: string) => {
    const protectedCopy = locked;
    if (protectedCopy === null || password === "" || importing.current) return;
    importing.current = true;
    setPasswordError(null);
    setBusy(true);
    onImporting(true);
    const opened = await backend.commands.openProtectedKey(protectedCopy, password).catch(() => null);
    if (opened?.type === "opened") {
      await runImport(opened.nsec);
      // Signed in, or back at the key to try again: the copy has done its part.
      setLocked(null);
      return;
    }
    importing.current = false;
    setBusy(false);
    onImporting(false);
    if (opened === null) {
      toasts.error({ title: t("onboarding.import-failed"), message: t("onboarding.key-invalid") });
    } else if (opened.type === "wrongPassword") {
      setPasswordError(t("onboarding.wrong-password"));
    } else {
      // Not one to open here: back to the key, to see what it is.
      setLocked(null);
      setKey(protectedCopy);
      setKeyError(t(opened.type === "unsupported" ? "onboarding.key-unsupported" : "onboarding.key-invalid"));
    }
  };

  /**
   * Signs in with a private key. `importing` is set already. A key that was pasted goes from the clipboard when the core
   * has begun the sign-in with it, whatever became of it (White Noise: the clear in runImport's defer).
   */
  const runImport = async (taken: string) => {
    const ask = (asked: SignInQuestion) =>
      new Promise<boolean>((resolveAnswer) => {
        answer.current = resolveAnswer;
        setQuestion(asked);
      });
    try {
      const account = await signIn.importKey(taken, ask);
      if (!account) return;
      await enter(account);
      toasts.success({ title: t("onboarding.imported-title"), message: t("onboarding.imported-text") });
    } catch (error) {
      await session.refreshAccounts().catch(() => {});
      const fallback = hasCode(error, "InvalidIdentity")
        ? t("onboarding.key-invalid")
        : hasCode(error, "Publish")
          ? t("onboarding.import-resume")
          : undefined;
      toasts.error(presentError(t("onboarding.import-failed"), error, fallback));
    } finally {
      importing.current = false;
      setBusy(false);
      onImporting(false);
    }
  };

  const confirm = question && (
    <ConfirmDialog
      title={t(question === "recover" ? "onboarding.recover-question" : "onboarding.unlinked-question")}
      message={t(question === "recover" ? "onboarding.recover-message" : "onboarding.unlinked-message")}
      action={{
        label: t(question === "recover" ? "onboarding.recover-identity" : "onboarding.remove-and-sign-in"),
        destructive: true,
      }}
      // It closes first, and only then is it confirmed.
      onConfirm={() => resolve(true)}
      onClose={() => {
        setQuestion(null);
        queueMicrotask(() => resolve(false));
      }}
      data-testid="import-question"
    />
  );

  if (locked !== null) {
    return (
      <>
        <PasswordStep
          busy={busy}
          error={passwordError}
          onEdit={() => setPasswordError(null)}
          onSubmit={(password) => void unlock(password)}
          onBack={() => {
            setLocked(null);
            setPasswordError(null);
          }}
        />
        {confirm}
      </>
    );
  }

  return (
    <div className="onboarding onboarding-form" data-testid="sign-in-screen">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <StepBack disabled={busy} onClick={onClose} />
          <h1>{t("onboarding.welcome-back")}</h1>
        </header>
        <form
          className="profile-form"
          aria-label={t("onboarding.welcome-back")}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <main className="profile-fields">
            {profile && <RecoveryIdentity profile={profile} size={64} />}
            {message && (
              <p className="sign-in-message" role="status" data-testid="sign-in-message">
                {message}
              </p>
            )}
            <TextField
              ref={field as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
              label={t("onboarding.profile-key")}
              placeholder={t(profile ? "relaySetup.enter-profile-key" : "onboarding.profile-key-placeholder")}
              kind={shown ? "text" : "secure"}
              value={key}
              onChange={change}
              helper={
                keyError || invalid
                  ? undefined
                  : t(keyInput.kind === "protectedKey" ? "onboarding.protected-key-hint" : "onboarding.profile-key-hint")
              }
              error={keyError ?? (invalid ? t("onboarding.key-invalid") : undefined)}
              disabled={busy}
              enterKeyHint="go"
              onSubmit={submit}
              onPaste={() => pastes.pasting()}
              trailing={
                empty ? (
                  <IconButton
                    icon="copy"
                    size={20}
                    label={t("ui.paste")}
                    disabled={busy}
                    onClick={() => void paste()}
                    data-testid="key-paste"
                  />
                ) : (
                  <>
                    <IconButton
                      icon="eye"
                      size={20}
                      label={t(shown ? "onboarding.hide-key" : "onboarding.show-key")}
                      onClick={() => setShown(!shown)}
                      data-testid="key-reveal"
                    />
                    <IconButton
                      icon="close"
                      size={18}
                      label={t("ui.clear")}
                      onClick={() => {
                        change("");
                        field.current?.focus();
                      }}
                      data-testid="key-clear"
                    />
                  </>
                )
              }
              data-testid="key"
            />
            <div className="sign-in-sources">
              {canScan && (
                <Button
                  icon="qr-code"
                  emphasis="secondary"
                  size="standard"
                  disabled={busy}
                  onClick={() => setScanning(true)}
                  data-testid="key-scan"
                >
                  {t("lock.scan")}
                </Button>
              )}
              <Button
                icon="file"
                emphasis="secondary"
                size="standard"
                disabled={busy}
                onClick={() => fileInput.current?.click()}
                data-testid="key-file"
              >
                {t("onboarding.open-key-file")}
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept=".txt,text/plain"
                hidden
                tabIndex={-1}
                aria-hidden="true"
                onChange={(event) => {
                  const chosen = event.currentTarget.files?.[0];
                  // The same file can be chosen again.
                  event.currentTarget.value = "";
                  void openFile(chosen);
                }}
                data-testid="key-file-input"
              />
              <Button
                emphasis="secondary"
                size="standard"
                disabled={busy}
                data-testid="use-remote-signer"
                onClick={() => onUseRemoteSigner()}
              >
                {t("remoteSigner.use")}
              </Button>
            </div>
          </main>
          <footer className="profile-footer">
            <Button type="submit" loading={busy} disabled={!busy && !valid} data-testid="submit-key">
              {t(busy ? "onboarding.signing-in" : "onboarding.sign-in")}
            </Button>
            <p className="ui-visually-hidden" role="status">
              {busy ? t("onboarding.signing-in") : ""}
            </p>
          </footer>
        </form>
      </div>
      {scanning && (
        <Sheet title={t("lock.scan")} onClose={() => setScanning(false)} data-testid="key-scanner">
          <CodeScanner
            validate={async (payload) => holdsKey(await scanned(payload))}
            onScan={(payload) => {
              setScanning(false);
              void scanned(payload).then((read) => take(read, t("onboarding.not-a-key-code")));
            }}
            hint={t("onboarding.scan-key-hint")}
            invalidHint={t("onboarding.not-a-key-code")}
          />
        </Sheet>
      )}
      {confirm}
    </div>
  );
}

/** The password of a protected copy. It is let go of as soon as it is sent, and never shown unless asked. */
function PasswordStep({
  busy,
  error,
  onEdit,
  onSubmit,
  onBack,
}: {
  busy: boolean;
  error: string | null;
  onEdit: () => void;
  onSubmit: (password: string) => void;
  onBack: () => void;
}) {
  const t = useT();
  const [password, setPassword] = useState("");
  const [shown, setShown] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const empty = password === "";

  // At first, and after a password that did not open it.
  useEffect(() => {
    if (!busy) field.current?.focus();
  }, [busy]);

  const submit = () => {
    if (empty || busy) return;
    const sent = password;
    setPassword("");
    setShown(false);
    onSubmit(sent);
  };

  return (
    <div className="onboarding onboarding-form" data-testid="key-password-step">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <StepBack disabled={busy} onClick={onBack} />
          <h1>{t("onboarding.key-password-title")}</h1>
        </header>
        <form
          className="profile-form"
          aria-label={t("onboarding.key-password-title")}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <main className="profile-fields">
            <p className="sign-in-intro">{t("onboarding.key-password-text")}</p>
            <TextField
              ref={field as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
              label={t("onboarding.key-password")}
              kind={shown ? "text" : "secure"}
              value={password}
              onChange={(value) => {
                setPassword(value);
                if (error) onEdit();
              }}
              error={error ?? undefined}
              disabled={busy}
              enterKeyHint="go"
              autoComplete="current-password"
              onSubmit={submit}
              trailing={
                !empty && (
                  <IconButton
                    icon="eye"
                    size={20}
                    label={t(shown ? "onboarding.hide-password" : "onboarding.show-password")}
                    onClick={() => setShown(!shown)}
                    data-testid="key-password-reveal"
                  />
                )
              }
              data-testid="key-password"
            />
          </main>
          <footer className="profile-footer">
            <Button type="submit" loading={busy} disabled={!busy && empty} data-testid="submit-password">
              {t(busy ? "onboarding.signing-in" : "onboarding.sign-in")}
            </Button>
            <p className="ui-visually-hidden" role="status">
              {busy ? t("onboarding.opening-key") : ""}
            </p>
          </footer>
        </form>
      </div>
    </div>
  );
}
