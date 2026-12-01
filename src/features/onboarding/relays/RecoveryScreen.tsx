// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/OnboardingRecoverySection.swift and
// OnboardingRecoveryPresentation.swift (OnboardingRecoveryProfileSummary)
// The profiles that cannot be opened, before the form for a key.
import { useEffect, useRef, useState } from "react";
import type { AccountItem } from "../../../backend/backend";
import { useT } from "../../../i18n";
import { Avatar, BackButton, Button, ConfirmDialog, CopyChip } from "../../../ui";
import type { RecoveryAction, RecoveryProfile, RecoveryState } from "./recovery";
import "./relays.css";

const shortKey = (npub: string) => (npub.length > 21 ? `${npub.slice(0, 14)}…${npub.slice(-4)}` : npub);

export function RecoveryIdentity({ profile, size }: { profile: RecoveryProfile; size: number }) {
  const t = useT();
  const { account, address } = profile;
  const name = profile.name ?? t("relaySetup.unnamed-profile");
  return (
    <div className={`recovery-identity${size > 64 ? " recovery-identity-large" : ""}`} data-testid="recovery-identity">
      <Avatar name={name} publicKey={account.accountIdHex} size={size} icon={profile.name ? undefined : "user"} />
      <div className="recovery-identity-text">
        <h3>{name}</h3>
        {address && size > 64 && <p dir="ltr">{address}</p>}
        {account.npub && <CopyChip value={account.npub} display={shortKey(account.npub)} name={t("relaySetup.npub")} />}
      </div>
    </div>
  );
}

export function RecoveryScreen({
  state,
  onRun,
  onSignIn,
  onClose,
}: {
  state: RecoveryState;
  onRun: (action: RecoveryAction, account: AccountItem) => void;
  /** `null`: another account. */
  onSignIn: (profile: RecoveryProfile | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  const [asks, setAsks] = useState<{ action: RecoveryAction; account: AccountItem } | null>(null);
  const { broken, ready, running, failure } = state;
  const busy = running !== null;

  useEffect(() => heading.current?.focus(), []);
  // The card the focus was on is gone.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && (!document.activeElement || document.activeElement === document.body)) {
      heading.current?.focus();
    }
    wasBusy.current = busy;
  }, [busy]);

  const error = (action: RecoveryAction, { accountIdHex }: AccountItem) =>
    failure?.action === action &&
    failure.accountIdHex === accountIdHex && (
      <p className="relay-problem" role="alert">
        {t(action === "remove" ? "relaySetup.not-removed" : "relaySetup.not-recovered")}
      </p>
    );
  const runs = (action: RecoveryAction, { accountIdHex }: AccountItem) =>
    running?.action === action && running.accountIdHex === accountIdHex;

  return (
    <div className="onboarding onboarding-form" data-testid="recovery-screen">
      <div className="onboarding-panel">
        <header className="onboarding-header">
          <BackButton disabled={busy} onClick={onClose} data-testid="onboarding-back" />
          <h1 ref={heading} tabIndex={-1}>
            {t("relaySetup.recovery-title")}
          </h1>
        </header>
        <main className="profile-fields">
          {broken.length > 0 && (
            <section className="recovery-section" data-testid="recovery-broken">
              <h2>{t("relaySetup.reset-title")}</h2>
              <p>{t("relaySetup.reset-text", { count: broken.length })}</p>
              {broken.map((profile) => {
                const { account } = profile;
                return (
                  <article key={account.accountIdHex} className="recovery-card" data-testid={`broken-${account.accountIdHex}`}>
                    <RecoveryIdentity profile={profile} size={96} />
                    <Button
                      emphasis="secondary"
                      loading={runs("recover", account)}
                      disabled={busy && !runs("recover", account)}
                      data-testid="recover"
                      onClick={() => setAsks({ action: "recover", account })}
                    >
                      {t("relaySetup.recover-setup")}
                    </Button>
                    {error("recover", account)}
                    <Button
                      emphasis="danger-text"
                      loading={runs("remove", account)}
                      disabled={busy && !runs("remove", account)}
                      data-testid="remove"
                      onClick={() => setAsks({ action: "remove", account })}
                    >
                      {t("relaySetup.remove-profile")}
                    </Button>
                    {error("remove", account)}
                  </article>
                );
              })}
            </section>
          )}
          {ready.length > 0 && (
            <section className="recovery-section" data-testid="recovery-ready">
              <h2>{t("relaySetup.ready-title")}</h2>
              <p>{t("relaySetup.ready-text", { count: ready.length })}</p>
              {ready.map((profile) => (
                <article
                  key={profile.account.accountIdHex}
                  className="recovery-card"
                  data-testid={`ready-${profile.account.accountIdHex}`}
                >
                  <RecoveryIdentity profile={profile} size={64} />
                  <Button emphasis="secondary" disabled={busy} data-testid="ready-sign-in" onClick={() => onSignIn(profile)}>
                    {t("onboarding.sign-in")}
                  </Button>
                </article>
              ))}
            </section>
          )}
        </main>
        <footer className="profile-footer">
          <Button disabled={busy} data-testid="sign-in-other" onClick={() => onSignIn(null)}>
            {t("relaySetup.sign-in-other")}
          </Button>
        </footer>
      </div>
      {asks && (
        <ConfirmDialog
          title={t(asks.action === "remove" ? "relaySetup.remove-question" : "relaySetup.recover-question")}
          message={
            asks.action === "remove" ? (
              t("relaySetup.remove-question-text")
            ) : (
              <>
                {t("relaySetup.recover-question-text")}
                <br />
                <br />
                {t("relaySetup.recover-question-evidence")}
              </>
            )
          }
          action={{
            label: t(asks.action === "remove" ? "relaySetup.remove-confirm" : "relaySetup.recover-setup"),
            destructive: true,
          }}
          onConfirm={() => onRun(asks.action, asks.account)}
          onClose={() => setAsks(null)}
          data-testid="recovery-question"
        />
      )}
    </div>
  );
}
