// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/NotificationSettingsView.swift (the Native Push
// toggle, "Native Push setup is incomplete." with Try Again, checkNotificationSetup, the Developer section) and
// NotificationSettingsViewModel.swift (setNativePush, requestApnsToken, refreshApnsToken, syncNativeRegistration,
// nativePushToggleUnavailable, canRefreshApnsToken). Layout: m-notifications' rows; the design has no push (#1089).
//! Native Push on an iPhone, in a build with push. The account's switch, what is missing while it is on, and for
//! developers the token, the server and the registration.
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  NotificationPermission,
  NotificationSettings,
  PushRegistration,
  PushStatus,
} from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent } from "../../backend/hooks";
import { useT } from "../../i18n";
import { Button, Icon, ListRow, SectionHeading, SwitchRow } from "../../ui";
import { pushErrorMessage } from "./push";

export type PushAction = "nativePush" | "setup" | "developerSetup";

/** The settings' action gate: one action at a time, local notifications' included (`runSaving`). */
export interface ActionGate {
  busy: boolean;
  begin(): boolean;
  end(): void;
}

/** The build has push, and this device is a phone: what the settings offer push in (`pushStatus`, docs/push.md). */
export const buildHasPush = (status: PushStatus | null) =>
  status !== null && status.unavailable !== "notConfigured" && status.unavailable !== "unsupported";

async function answered<Data>(call: Promise<{ status: "ok"; data: Data } | { status: "error"; error: unknown }>) {
  const answer = await call;
  if (answer.status === "error") throw answer.error;
  return answer.data;
}

/**
 * The device's push status and the account's registration, and the actions on them. `settings` are the page's, which
 * the switch writes back through `onSettings`; `readPermission` reads the system's permission again after an action.
 */
export function useNativePush({
  accountRef,
  settings,
  onSettings,
  permission,
  readPermission,
  gate,
}: {
  accountRef: string | null;
  settings: NotificationSettings | null;
  onSettings: (settings: NotificationSettings) => void;
  permission: NotificationPermission | null;
  readPermission: () => Promise<void>;
  gate: ActionGate;
}) {
  const { commands } = useBackend();
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [registration, setRegistration] = useState<PushRegistration | null>(null);
  const [errors, setErrors] = useState<Partial<Record<PushAction, unknown>>>({});
  const [active, setActive] = useState<PushAction | null>(null);
  const [registrationFailed, setRegistrationFailed] = useState(false);
  // White Noise says nothing about setup until the first read is done (`!model.isLoading`).
  const [loaded, setLoaded] = useState(false);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const read = await commands.pushStatus().catch(() => null);
    if (!current.current || read === null || read.status !== "ok") return;
    setStatus(read.data);
    if (buildHasPush(read.data) && accountRef !== null) {
      const registered = await commands.pushRegistration(accountRef).catch(() => null);
      if (current.current && registered?.status === "ok") setRegistration(registered.data);
    }
    if (current.current) setLoaded(true);
  }, [commands, accountRef]);

  useEffect(() => {
    void reload();
  }, [reload]);
  // A token that comes, or fails, later; the registration that follows it.
  useBackendEvent("pushStatusChanged", () => void reload());
  useBackendEvent("pushRegistrationFailed", () => setRegistrationFailed(true));

  const offered = buildHasPush(status);
  const nativeOn = settings?.nativePushEnabled === true;
  const serverConfigured = status !== null && status.unavailable !== "notConfigured";
  const tokenReceived = status?.tokenReceived === true;
  const needsAttention = loaded && nativeOn && (!serverConfigured || !tokenReceived || registration === null);
  const allowed = permission === "granted";
  const canRefreshToken = !gate.busy && allowed;
  const canSync = !gate.busy && nativeOn && tokenReceived && serverConfigured;
  // `nativePushToggleUnavailable`: once on it can always be turned off.
  const toggleUnavailable = settings === null || (!nativeOn && !serverConfigured);

  // Setup is complete again, also after something outside an action: its old failure goes.
  useEffect(() => {
    if (nativeOn && !needsAttention) setErrors((shown) => (shown.setup === undefined ? shown : { ...shown, setup: undefined }));
  }, [nativeOn, needsAttention]);

  async function run(action: PushAction, body: () => Promise<void>) {
    if (!gate.begin()) return;
    setActive(action);
    setErrors((shown) => ({ ...shown, [action]: undefined }));
    try {
      await body();
    } catch (error) {
      if (current.current) setErrors((shown) => ({ ...shown, [action]: error }));
    } finally {
      await readPermission();
      if (current.current) setActive(null);
      gate.end();
    }
  }

  const setNativePush = (enabled: boolean) =>
    run("nativePush", async () => {
      if (accountRef === null) return;
      const saved = await answered(commands.setNativePushEnabled(accountRef, enabled));
      const registered = enabled ? await commands.pushRegistration(accountRef).catch(() => null) : null;
      if (!current.current) return;
      onSettings(saved);
      if (!enabled) setRegistration(null);
      else if (registered?.status === "ok") setRegistration(registered.data);
      // Turning it on completes registration; turning it off makes setup unnecessary.
      setErrors((shown) => ({ ...shown, setup: undefined }));
      await reload();
    });

  const requestToken = (feedback: PushAction = "setup") =>
    run(feedback, async () => {
      await answered(commands.requestPushToken());
      await reload();
    });

  const refreshToken = (feedback: PushAction = "setup") =>
    run(feedback, async () => {
      await answered(commands.refreshPushToken());
      await reload();
    });

  const syncRegistration = (feedback: PushAction = "setup") =>
    run(feedback, async () => {
      if (accountRef === null) return;
      const registered = await answered(commands.syncPushRegistration(accountRef));
      if (current.current) setRegistration(registered);
    });

  /** Try Again (`checkNotificationSetup`): what is missing first. */
  const trySetup = () => {
    if (settings === null) return void reload();
    if (settings.localNotificationsEnabled && !canRefreshToken) return void requestToken();
    if (settings.nativePushEnabled && !tokenReceived) return void requestToken();
    if (settings.nativePushEnabled) return void syncRegistration();
    return void reload();
  };

  return {
    status,
    registration,
    errors,
    active,
    offered,
    needsAttention,
    toggleUnavailable,
    canRefreshToken,
    canSync,
    tokenReceived,
    serverConfigured,
    registrationFailed,
    reload,
    setNativePush,
    requestToken,
    refreshToken,
    syncRegistration,
    trySetup,
  };
}

export type NativePush = ReturnType<typeof useNativePush>;

function ActionError({ push, action }: { push: NativePush; action: PushAction }) {
  const error = push.errors[action];
  if (error === undefined) return null;
  return (
    <p className="system-error" role="alert" data-testid={`push-error-${action}`}>
      <Icon name="info" size={16} />
      {pushErrorMessage(error, push.status?.platform ?? "apns")}
    </p>
  );
}

/** The account's Native Push switch, under its local notifications. */
export function NativePushRow({
  push,
  settings,
  gate,
}: {
  push: NativePush;
  settings: NotificationSettings | null;
  gate: ActionGate;
}) {
  const t = useT();
  return (
    <>
      <SwitchRow
        icon="smartphone"
        label={t("notifications.native-push")}
        subtitle={t("notifications.native-push-hint")}
        checked={settings?.nativePushEnabled ?? false}
        disabled={push.toggleUnavailable || gate.busy}
        data-testid="native-push"
        onChange={(enabled) => void push.setNativePush(enabled)}
      />
      <ActionError push={push} action="nativePush" />
      {settings !== null && push.needsAttention && (
        <div className="system-permission" data-testid="native-push-incomplete">
          <p className="system-permission-text">
            <Icon name="info" size={22} />
            <span>{t("notifications.native-push-incomplete")}</span>
          </p>
          <Button
            emphasis="secondary"
            size="standard"
            disabled={gate.busy}
            data-testid="native-push-try-again"
            onClick={push.trySetup}
          >
            {t("notifications.try-again")}
          </Button>
        </div>
      )}
      <ActionError push={push} action="setup" />
    </>
  );
}

/** White Noise's Developer section, while developer tools are on. */
export function NativePushDeveloperRows({ push, gate }: { push: NativePush; gate: ActionGate }) {
  const t = useT();
  return (
    <section data-testid="push-developer">
      <SectionHeading>{t("notifications.developer")}</SectionHeading>
      <ListRow
        label={t("notifications.apns-token")}
        value={t(push.tokenReceived ? "notifications.token-received" : "notifications.token-not-received")}
        data-testid="push-token-state"
      />
      <ListRow
        label={t("notifications.push-server")}
        value={t(push.serverConfigured ? "notifications.push-server-configured" : "notifications.push-server-not-configured")}
        data-testid="push-server-state"
      />
      {push.registration !== null && (
        <ListRow
          label={t("notifications.token-fingerprint")}
          value={<span className="system-mono">{push.registration.tokenFingerprint}</span>}
          data-testid="push-token-fingerprint"
        />
      )}
      {push.registrationFailed && (
        <p className="system-error" role="alert" data-testid="push-registration-failed">
          <Icon name="info" size={16} />
          {t("notifications.registration-failed")}
        </p>
      )}
      <div className="system-actions system-actions-stack">
        {push.tokenReceived ? (
          <>
            <Button
              emphasis="secondary"
              size="standard"
              disabled={!push.canRefreshToken}
              data-testid="push-refresh-token"
              onClick={() => void push.refreshToken("developerSetup")}
            >
              {t("notifications.refresh-apns-token")}
            </Button>
            <Button
              emphasis="secondary"
              size="standard"
              disabled={!push.canSync}
              data-testid="push-sync-registration"
              onClick={() => void push.syncRegistration("developerSetup")}
            >
              {t("notifications.sync-native-registration")}
            </Button>
          </>
        ) : (
          <Button
            emphasis="secondary"
            size="standard"
            disabled={gate.busy}
            data-testid="push-request-token"
            onClick={() => void push.requestToken("developerSetup")}
          >
            {t("notifications.request-apns-token")}
          </Button>
        )}
      </div>
      <ActionError push={push} action="developerSetup" />
    </section>
  );
}
