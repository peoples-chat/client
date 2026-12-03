// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityView.swift and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/OnboardingSignInView.swift and OnboardingKeyField.swift
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApp, useSession } from "../../../app/context";
import { useBackend } from "../../../backend/context";
import { useBackendEvent } from "../../../backend/hooks";
import { hasCode } from "../../../backend/call";
import { presentError, useT } from "../../../i18n";
import { Button, ConfirmDialog, IconButton, LoadingState, TextField, toasts } from "../../../ui";
import { useAccountSetup, useSignIn } from "../context";
import { createRecovery, type RecoveryProfile } from "../relays/recovery";
import { RecoveryIdentity, RecoveryScreen } from "../relays/RecoveryScreen";
import type { IdentityAccount } from "../service";
import { StepBack } from "../StepBack";
import { AccountSetupScreen } from "./AccountSetupScreen";
import { normalizedNsec, pastedKey } from "./nsec";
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

  useEffect(() => void recovery.load(), [recovery]);
  useBackendEvent("accountsChanged", () => void recovery.load());
  useBackendEvent("runtimeStateChanged", ({ state: runtime }) => {
    if (runtime.phase === "running") void recovery.load();
  });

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

function KeyForm({
  enter,
  profile,
  message,
  onImporting,
  onClose,
}: SignInProps & {
  /** Whose key is asked for. Another one is taken too. */
  profile: RecoveryProfile | null;
  message?: string;
  onImporting: (importing: boolean) => void;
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

  const empty = key.trim() === "";
  const valid = normalizedNsec(key) !== null;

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
    pastes.changed(value);
    if (value === "") setShown(false);
  };

  const paste = async () => {
    pastes.pasting();
    let text = "";
    try {
      text = pastedKey(await navigator.clipboard.readText());
      if (text) setKey(text);
    } catch {
      // The system said no. The keyboard's way still works.
    }
    pastes.changed(text);
    field.current?.focus();
  };

  const submit = async () => {
    if (!valid || importing.current) return;
    importing.current = true;
    const taken = key;
    const clearPasted = pastes.consume(taken);
    // The key is gone from the screen before anything is waited for.
    setKey("");
    setShown(false);
    setBusy(true);
    onImporting(true);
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
      // Whatever became of it, as runImport's defer does.
      void clearPasted();
      importing.current = false;
      setBusy(false);
      onImporting(false);
    }
  };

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
            void submit();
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
              label={t("onboarding.private-key")}
              placeholder={t(profile ? "relaySetup.enter-profile-key" : "onboarding.enter-private-key")}
              kind={shown ? "text" : "secure"}
              value={key}
              onChange={change}
              helper={empty || valid ? t("onboarding.key-hint") : undefined}
              error={empty || valid ? undefined : t("onboarding.key-invalid")}
              disabled={busy}
              enterKeyHint="go"
              onSubmit={() => void submit()}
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
      {question && (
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
      )}
    </div>
  );
}
