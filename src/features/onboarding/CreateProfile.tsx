// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Onboarding/CreateIdentityView.swift (sign-up),
// SignUpFailurePresentation.swift, Components/WNProfileFormSections.swift and WNProfileFailureAlert.swift.
// The fields are the design's (m-profile-create): photo and name, no About, no public-profile note, and the name
// starts empty.
import { useEffect, useRef, useState } from "react";
import { useApp } from "../../app/context";
import { useBackendEvent } from "../../backend/hooks";
import { type MessageKey, useT } from "../../i18n";
import {
  Button,
  ConfirmDialog,
  ErrorState,
  InfoCard,
  LoadingState,
  Menu,
  TextField,
} from "../../ui";
import {
  hasValidName,
  isBusy,
  isResetPending,
  isSubmitting,
  offersRetry,
  type SignUpFailure,
  type SignUpState,
} from "./createIdentity";
import { useSignUp, useSignUpModel } from "./context";
import type { Invite } from "../lock/links";
import { InvitedHeader } from "./InvitedHeader";
import { hasCamera } from "./photo";
import { ProfilePhotoField } from "./ProfilePhotoField";
import type { Stamp } from "../../ui/stamp";
import type { IdentityAccount, ProfilePhoto } from "./service";
import { StampPicker } from "./StampPicker";
import { stampPhoto, suggestedStamp } from "./stampPhoto";
import { StepBack } from "./StepBack";

const failureText: Record<SignUpFailure, MessageKey> = {
  creation: "onboarding.failure-creation",
  setup: "onboarding.failure-setup",
  photoUpload: "onboarding.failure-photo-upload",
  profile: "onboarding.failure-profile",
  draftStorage: "onboarding.failure-draft-storage",
  restore: "onboarding.failure-restore",
  restart: "onboarding.failure-restart",
  tooLarge: "errors.too-large-other",
};

function actionTitle(state: SignUpState, action: MessageKey = "onboarding.thats-me"): MessageKey {
  if (isResetPending(state)) return "onboarding.start-over";
  if (state.phase === "finishingSetup") return "onboarding.finishing-setup";
  if (state.phase === "savingProfile") return "onboarding.saving";
  if (isSubmitting(state)) return "onboarding.signing-up";
  return action;
}

/** Longer than drawing a stamp takes anywhere. After it they go on without its picture. */
const drawingMs = 3000;
const sleep = (ms: number) => new Promise<null>((done) => setTimeout(() => done(null), ms));

export function CreateProfile({
  step = null,
  enter,
  onClose,
  invite,
  onSignIn,
}: {
  /** Its place among the sign-up's two steps (#397); none when "Bring your people" does not follow. */
  step?: 1 | null;
  /** Opens the app with the account. */
  enter: (account: IdentityAccount) => Promise<void>;
  onClose: () => void;
  /**
   * The invite link that was opened (UI spec P0, card 9, board 7.2.2): the form is the inviter's welcome, in place of
   * Welcome and "Your profile", with no way back.
   */
  invite?: Invite | null;
  /** "I already have a profile" on that welcome. */
  onSignIn?: () => void;
}) {
  const t = useT();
  const { session } = useApp();
  const signUp = useSignUp();
  const { model, state } = useSignUpModel();
  const [ready, setReady] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [asks, setAsks] = useState<"startOver" | "discard" | null>(null);
  const [discardFailed, setDiscardFailed] = useState(false);
  /** The failures before it are not shown: reopening the form does not repeat them. */
  const [seenOf, setSeen] = useState(() => ({ model, count: state.failures }));
  const seen = seenOf.model === model ? seenOf.count : 0;
  const work = useRef(new AbortController());

  const signal = () => {
    if (work.current.signal.aborted) work.current = new AbortController();
    return work.current.signal;
  };

  const prepare = async () => {
    const own = signal();
    signUp.open();
    const opened = signUp.model();
    await opened.prepare(own);
    if (own.aborted) return;
    opened.save();
    setReady(true);
  };
  const latestPrepare = useRef(prepare);
  useEffect(() => {
    latestPrepare.current = prepare;
  });

  useEffect(() => {
    void latestPrepare.current();
    const flush = () => {
      if (document.visibilityState === "hidden") signUp.model().save();
    };
    document.addEventListener("visibilitychange", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      work.current.abort();
      signUp.model().save();
    };
  }, [signUp]);

  // The runtime closes for the background, and what was being done ends with it.
  useBackendEvent("runtimeStateChanged", ({ state: runtime }) => {
    if (runtime.phase === "running") {
      void prepare();
    } else {
      work.current.abort();
      model.save();
    }
  });

  // Their stamp, until they choose a photo (or take the stamp's picture away again). It is made a photo when they go on.
  const [stamp, setStamp] = useState<Stamp | null>(suggestedStamp);
  const [stamped, setStamped] = useState<ProfilePhoto | null>(null);
  const own = state.photo !== null && state.photo === stamped;
  const lastStamp = useRef(stamp ?? { pattern: "weave", ink: "leaf" } as Stamp);
  const [printing, setPrinting] = useState(false);

  const busy = isBusy(state) || retrying || printing;
  const blocked = state.restorationBlocked;
  const resetPending = isResetPending(state);
  const failure =
    ready && !busy && !blocked && state.failures > seen && !(own && state.failure === "photoUpload") ? state.failure : null;
  const forget = () => setSeen({ model, count: state.failures });

  const submit = () => {
    if (resetPending) setAsks("startOver");
    else void send();
  };

  const send = async () => {
    const until = signal();
    if (!invite && stamp && model.state().photo === null) {
      setPrinting(true);
      // Without a picture the others see the key's own print: a stamp that cannot be drawn keeps nobody out.
      const photo = await Promise.race([stampPhoto(stamp), sleep(drawingMs)]).catch(() => null);
      setPrinting(false);
      if (until.aborted) return;
      try {
        await model.acceptPhoto(photo);
        setStamped(photo);
      } catch {
        // Not kept on this device: it goes on without one.
      }
    }
    await model.submit(until, enter);
  };
  // Nor does one that cannot be uploaded: only a photo somebody took themselves is worth asking about.
  const latestEnter = useRef(enter);
  useEffect(() => {
    latestEnter.current = enter;
    if (stamp) lastStamp.current = stamp;
  });
  useEffect(() => {
    if (state.failure !== "photoUpload" || !stamped || model.state().photo !== stamped) return;
    setStamp(null);
    setStamped(null);
    // The photo goes before it is submitted again: the core takes one command after the other.
    void model.acceptPhoto(null).catch(() => {});
    void model.submit(signal(), latestEnter.current);
  }, [state.failure, stamped, model]);

  const startOver = async () => {
    forget();
    const own = signal();
    if (await model.startOver(own)) await model.prepare(own);
  };

  const retryRestoration = async () => {
    setRetrying(true);
    await signUp.retryRestoration(session.refreshAccounts);
    await prepare();
    setRetrying(false);
  };

  const discard = async () => {
    if (!(await model.discardUnrestorableDraft())) {
      setDiscardFailed(true);
      return;
    }
    // The accounts are as they were; what was held back because of the draft is not any more.
    await session.refreshAccounts().catch(() => {});
    onClose();
  };

  const more = ready && !busy && !blocked && !resetPending && state.submitted && (
    <Menu
      label={t("onboarding.more")}
      items={[{ id: "startOver", label: t("onboarding.start-over"), icon: "trash", danger: true }]}
      onSelect={setAsks}
      data-testid="sign-up-more"
    />
  );
  const photoField = (size?: number) => (
    <ProfilePhotoField
      name={state.displayName}
      photo={state.photo}
      size={size}
      disabled={busy || resetPending}
      camera={hasCamera()}
      tools={signUp.photos}
      stamp={invite ? undefined : (stamp ?? undefined)}
      onChange={async (photo) => {
        await model.acceptPhoto(photo);
        if (photo === null) setStamp(null);
      }}
    />
  );

  return (
    <div
      className={invite ? "onboarding onboarding-form onboarding-invited" : "onboarding onboarding-form"}
      data-testid={invite ? "invited-welcome" : "create-profile"}
    >
      <div className="onboarding-panel">
        {invite ? (
          <>
            <header className="onboarding-header invited-top">{more}</header>
            <InvitedHeader npub={invite.npub} />
          </>
        ) : (
          <header className="onboarding-header">
            <StepBack disabled={!ready || busy} onClick={onClose} />
            <h1 className="title-cut">{t("onboarding.nice-to-meet-you")}</h1>
            {step !== null && (
              <p className="ui-visually-hidden" data-testid="create-profile-step">
                {t("onboarding.step-of", { step, steps: 2 })}
              </p>
            )}
            {more}
          </header>
        )}

        {!ready && (
          <main className="onboarding-state">
            <LoadingState />
          </main>
        )}

        {ready && blocked && (
          <main className="onboarding-state" data-testid="restoration-failed">
            <ErrorState
              title={t("onboarding.failure-restore")}
              message={[t("onboarding.restore-hint"), discardFailed && t("onboarding.failure-draft-storage")]
                .filter(Boolean)
                .join(" ")}
              retrying={retrying}
              onRetry={() => void retryRestoration()}
            />
            <Button
              emphasis="danger-text"
              size="compact"
              disabled={busy}
              data-testid="discard-draft"
              onClick={() => setAsks("discard")}
            >
              {t("onboarding.discard-draft")}
            </Button>
          </main>
        )}

        {ready && !blocked && (
          <form
            className="profile-form"
            aria-label={t("onboarding.your-profile")}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <main className="profile-fields">
              {!invite && photoField(128)}
              <TextField
                label={t("onboarding.name")}
                hideLabel={!invite}
                placeholder={invite ? undefined : t("onboarding.name-placeholder")}
                helper={invite ? t("onboarding.name-helper") : undefined}
                value={state.displayName}
                onChange={(displayName) => model.edit({ displayName })}
                disabled={busy || resetPending}
                autoComplete="name"
                autoCapitalize="words"
                enterKeyHint="go"
                onSubmit={() => {
                  // The one field: Return is Continue, as long as Continue could be pressed.
                  if (hasValidName(state)) submit();
                }}
                data-testid="name"
              />
              {invite && (
                <div className="invited-photo" data-testid="invited-photo">
                  {photoField(48)}
                  {/* The photo's button says the same to a screen reader; a press on the words presses it. */}
                  <span
                    aria-hidden="true"
                    onClick={(event) =>
                      event.currentTarget.parentElement?.querySelector<HTMLElement>(".profile-photo-button button")?.click()
                    }
                  >
                    {t(state.photo ? "onboarding.change-photo" : "onboarding.add-photo")}
                  </span>
                </div>
              )}
              {invite && <InfoCard icon="key">{t("onboarding.key-on-device")}</InfoCard>}
              {!invite && (
                <StampPicker
                  stamp={stamp ?? lastStamp.current}
                  chosen={stamp !== null && (state.photo === null || own)}
                  disabled={busy || resetPending}
                  onChange={(next) => {
                    if (state.photo !== null) void model.acceptPhoto(null).catch(() => {});
                    setStamp(next);
                  }}
                />
              )}
            </main>
            <footer className="profile-footer">
              <Button
                type="submit"
                loading={isSubmitting(state) || state.resetting || printing}
                disabled={!busy && !resetPending && !hasValidName(state)}
                data-testid="continue"
              >
                {t(invite ? actionTitle(state, "onboarding.continue") : actionTitle(state))}
              </Button>
              {invite && onSignIn && (
                <Button emphasis="text" disabled={busy} onClick={onSignIn} data-testid="invited-sign-in">
                  {t("onboarding.have-profile")}
                </Button>
              )}
              <p className="ui-visually-hidden" role="status">
                {isSubmitting(state) ? t(actionTitle(state)) : ""}
              </p>
            </footer>
          </form>
        )}
      </div>

      {asks === "discard" && (
        <ConfirmDialog
          title={t("onboarding.discard-question")}
          message={t("onboarding.discard-message")}
          action={{ label: t("onboarding.discard-draft"), destructive: true }}
          onConfirm={() => void discard()}
          onClose={() => setAsks(null)}
          data-testid="discard-question"
        />
      )}
      {asks === "startOver" && (
        <ConfirmDialog
          title={t("onboarding.start-over-question")}
          message={t("onboarding.start-over-message")}
          action={{ label: t("onboarding.start-over"), destructive: true }}
          onConfirm={() => void startOver()}
          onClose={() => setAsks(null)}
          data-testid="start-over-question"
        />
      )}
      {asks === null && failure === "restart" && (
        <ConfirmDialog
          title={t("onboarding.could-not-restart")}
          message={t(failureText.restart)}
          action={{ label: t("ui.retry"), destructive: true }}
          onConfirm={() => void startOver()}
          onClose={forget}
          data-testid="sign-up-failure"
        />
      )}
      {asks === null && failure !== null && failure !== "restart" && (
        <ConfirmDialog
          title={t(failure === "photoUpload" ? "onboarding.could-not-upload" : "onboarding.could-not-finish")}
          message={t(failureText[failure])}
          action={offersRetry(failure) ? { label: t("ui.retry") } : undefined}
          cancelLabel={t(failure === "photoUpload" ? "ui.cancel" : "ui.close")}
          onConfirm={submit}
          onClose={forget}
          data-testid="sign-up-failure"
        />
      )}
    </div>
  );
}
