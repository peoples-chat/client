// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/RootView.swift,
// whitenoise-mac/whitenoise-mac/Views/MessengerShellView.swift (DetailPaneView, StartupView, FailureView) and
// whitenoise-mac/whitenoise-mac/Views/TopNoticeViews.swift (OfflineNoticeBand); the update dialog at the root, as
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/WhiteNoiseApp.kt shows AppSelfUpdateDialog
import { Fragment, useEffect } from "react";
import { answeredError } from "../backend/backend";
import { InviteJoinedNotices } from "../features/invites/InviteJoinedNotices";
import { NotificationQuestion } from "../features/notifications/NotificationQuestion";
import { useNicknameAccounts } from "../features/profile/nicknames";
import { radioConnected, useRadioLive } from "../features/radio/live";
import { usePushNotices } from "../features/push/push";
import { UpdateBand } from "../features/updates/UpdateBand";
import { UpdateDialog } from "../features/updates/UpdateDialog";
import { UpdatesProvider } from "../features/updates/UpdatesProvider";
import { t as translate, useT, userFacingError } from "../i18n";
import { asRuntimeError, runtimeErrorMessage } from "../runtime/runtimeError";
import { Shell } from "../shell/Shell";
import { ErrorBoundary, ErrorState, Icon, LoadingState, Logo, Spinner, ToastHost } from "../ui";
import "./App.css";
import { bandOf, useOffline, useRuntimeStarting } from "./connectivity";
import { GroupNotices } from "./GroupNotices";
import { AppProvider, useApp, useNavigation, useSession } from "./context";
import { appScreens, type Screens } from "./screens";
import { type AccountsSource, resolvePresentation } from "./session";

/** A start from nothing: what threw may have left the stores outside React as they should not be. */
const reloadWindow = () => window.location.reload();

export function App({
  screens = appScreens,
  accounts,
  reload = reloadWindow,
}: {
  screens?: Screens;
  accounts: AccountsSource;
  /** The way out of an app that could not be drawn. */
  reload?: () => void;
}) {
  return (
    <ErrorBoundary fallback={() => <Crashed reload={reload} />}>
      <AppProvider accounts={accounts}>
        <UpdatesProvider>
          <Root screens={screens} />
          {screens.Overlay && <screens.Overlay />}
          <UpdateDialog />
          <ToastHost />
        </UpdatesProvider>
      </AppProvider>
    </ErrorBoundary>
  );
}

/** In place of a blank window. Nothing under the app could be drawn, so this knows no session and no navigation. */
function Crashed({ reload }: { reload: () => void }) {
  return (
    <div className="app">
      <main className="startup">
        <ErrorState
          title={translate("ui.render-failed")}
          message={translate("app.crashed-hint")}
          retryLabel={translate("ui.reload")}
          onRetry={reload}
          data-testid="app-crashed"
        />
      </main>
    </div>
  );
}

function Root({ screens }: { screens: Screens }) {
  const { navigation } = useApp();
  const state = useSession();
  const presentation = resolvePresentation(state);
  const { Onboarding, ProfileSelection, AfterSignUp = Fragment } = screens;
  usePushNotices();
  useNicknameAccounts();

  useEffect(() => {
    if (presentation !== "main") navigation.reset();
  }, [navigation, presentation]);

  return (
    <div className="app">
      <Band signedIn={presentation === "main"} />
      <UpdateBand />
      {/* Each root has its own stack: nothing is carried from one to the next. */}
      <div key={presentation} className="app-root" data-testid={`root-${presentation}`}>
        {presentation === "bootstrap" && <Startup />}
        {presentation === "failed" && <Failure />}
        {presentation === "onboarding" && Onboarding && <Onboarding />}
        {presentation === "profileSelection" && ProfileSelection && <ProfileSelection />}
        {presentation === "main" && (
          <>
            <AfterSignUp>
              <Shell key={state.activeAccountRef} screens={screens} />
            </AfterSignUp>
            <NotificationQuestion />
            <PendingProfile screens={screens} />
            <GroupNotices />
            <InviteJoinedNotices />
          </>
        )}
      </div>
    </div>
  );
}

function Startup() {
  const t = useT();
  return (
    <main className="startup">
      <Logo />
      <LoadingState label={t("app.starting")} />
    </main>
  );
}

function startupMessage(error: unknown): string {
  const runtimeError = asRuntimeError(answeredError(error));
  return runtimeError ? translate(runtimeErrorMessage(runtimeError)) : userFacingError(error);
}

function Failure() {
  const t = useT();
  const { session } = useApp();
  const { phase } = useSession();
  if (phase.kind !== "failed") return null;
  return (
    <main className="startup">
      <ErrorState
        title={t("app.startup-failed")}
        message={startupMessage(phase.error)}
        retrying={phase.retrying}
        onRetry={() => void session.retry()}
      />
    </main>
  );
}

function PendingProfile({ screens: { Profile } }: { screens: Screens }) {
  const { navigation } = useApp();
  const { pendingProfile } = useNavigation();
  if (!Profile || pendingProfile === null) return null;
  return <Profile key={pendingProfile} npub={pendingProfile} onClose={navigation.clearPendingProfile} />;
}

/**
 * The one band (#409), true on every screen and not to be dismissed; the first that holds of: no internet with a radio
 * connected, told once over the chat list (`RadioBanner`) and in an open chat by its pill, so nothing here (UI spec U23,
 * #427); no internet, neutral, as honey means radio (UI spec U15); and, in the signed-in app, the runtime starting again,
 * "Connecting…" as a chat's header says.
 */
function Band({ signedIn }: { signedIn: boolean }) {
  const t = useT();
  const offline = useOffline();
  const radio = radioConnected(useRadioLive());
  const starting = useRuntimeStarting();
  const band = bandOf({ offline, radio, connecting: signedIn && starting });
  const shown = band === "offline" || band === "connecting";
  return (
    <div aria-live="polite" className={shown ? "offline" : undefined}>
      {band === "offline" && (
        <div className="offline-band" data-testid="offline-band">
          <Icon name="info" size={18} />
          <span>{t("app.offline")}</span>
        </div>
      )}
      {band === "connecting" && (
        <div className="offline-band offline-band-connecting" data-testid="connecting-band">
          <Spinner size={16} />
          <span>{t("app.connecting")}</span>
        </div>
      )}
    </div>
  );
}
