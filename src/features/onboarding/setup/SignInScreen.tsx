// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/ImportIdentityView.swift and
// whitenoise-mac/whitenoise-mac/Views/Onboarding/OnboardingSignInView.swift and OnboardingKeyField.swift
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../../app/context";
import { hasCode } from "../../../backend/call";
import { presentError, useT } from "../../../i18n";
import { BackButton, Button, ConfirmDialog, IconButton, TextField, toasts } from "../../../ui";
import { useAccountSetup, useSignIn } from "../context";
import type { IdentityAccount } from "../service";
import { AccountSetupScreen } from "./AccountSetupScreen";
import { normalizedNsec, pastedKey } from "./nsec";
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
  return <KeyForm {...props} />;
}

function KeyForm({ enter, onClose }: SignInProps) {
  const t = useT();
  const signIn = useSignIn();
  const { session } = useApp();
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
    // Nobody answers any more.
    return () => answer.current?.(false);
  }, []);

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
    if (value === "") setShown(false);
  };

  const paste = async () => {
    try {
      const text = pastedKey(await navigator.clipboard.readText());
      if (text) setKey(text);
    } catch {
      // The system said no. The keyboard's way still works.
    }
    field.current?.focus();
  };

  const submit = async () => {
    if (!valid || importing.current) return;
    importing.current = true;
    const taken = key;
    // The key is gone from the screen before anything is waited for.
    setKey("");
    setShown(false);
    setBusy(true);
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
    }
  };

  return (
    <div className="onboarding onboarding-form" data-testid="sign-in-screen">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <BackButton disabled={busy} onClick={onClose} data-testid="onboarding-back" />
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
            <TextField
              ref={field as React.Ref<HTMLInputElement | HTMLTextAreaElement>}
              label={t("onboarding.private-key")}
              placeholder={t("onboarding.enter-private-key")}
              kind={shown ? "text" : "secure"}
              value={key}
              onChange={change}
              helper={empty || valid ? t("onboarding.key-hint") : undefined}
              error={empty || valid ? undefined : t("onboarding.key-invalid")}
              disabled={busy}
              enterKeyHint="go"
              onSubmit={() => void submit()}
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
