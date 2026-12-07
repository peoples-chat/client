// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/NotificationSettingsView.swift,
// NotificationSettingsViewModel.swift, NotificationPreviewRows.swift and NotificationPreviewModeLabels.swift;
// whitenoise-android/.../state/NotificationDeliveryController.kt (the background connection, on Android);
// whitenoise-ios/Shared/NotificationPreviewStore.swift and MutedChatMentionsStore.swift. Layout: m-notifications
// The account's choice of notifications on this device, and the device's choices for every account. Only a build with push
// (docs/push.md) offers push: Native Push and its developer rows on an iPhone, Delivery on Android (#1089, src/features/push).
// Without it neither is shown, and Android keeps the background connection's switch. The device's choices live in the back end's
// preferences file, which the notifications and the wake collector read: the page only shows and changes them. On a
// phone the system's permission comes first: a button that asks while it was never asked, the way to the system's
// settings once it was refused (docs/notifications.md, "Asking to notify").
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "../../../app/context";
import type {
  NotificationPermission,
  NotificationPreferences,
  NotificationSettings,
  PhoneSystem,
} from "../../../backend/backend";
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { notifyErrorMessage } from "../../notifications/text";
import { pushErrorCode, pushErrorMessage } from "../../push/push";
import { Button, Icon, ListRow, LoadingState, RadioGroup, SectionHeading, SwitchRow } from "../../../ui";
import { KeepConnectedRow } from "../../background/KeepConnectedRow";
import { DeliveryChoice } from "../../push/DeliveryChoice";
import { type ActionGate, NativePushDeveloperRows, NativePushRow, useNativePush } from "../../push/NativePush";
import { CallNotificationsSetting } from "../../calls/CallNotificationsSetting";
import { RadioInRangeSetting } from "../../radio/RadioSwitches";
import { developerMode, type PreviewMode, previewExample, previewModes } from "./rules";
import { RetryRow } from "./Subpage";
import "./system.css";

/** The settings, or the error the command answered, thrown as it is: push's errors have their own text. */
async function answered<Data>(call: Promise<{ status: "ok"; data: Data } | { status: "error"; error: unknown }>) {
  const answer = await call;
  if (answer.status === "error") throw answer.error;
  return answer.data;
}

/** What a device that never chose has, until the file is read: as the back end's settings show an unreadable one. */
const neverChosen: NotificationPreferences = { previewMode: "generic", mentionsBreakThroughMute: true };

export function NotificationsPage() {
  const { activeAccountRef, accounts } = useSession();
  const signedIn = accounts.filter((account) => !account.signedOut).map((account) => account.accountRef);
  return (
    <Notifications
      key={activeAccountRef ?? ""}
      accountRef={activeAccountRef}
      accountRefs={signedIn}
      manyProfiles={accounts.length >= 2}
    />
  );
}

function Notifications({
  accountRef,
  accountRefs,
  manyProfiles,
}: {
  accountRef: string | null;
  accountRefs: readonly string[];
  manyProfiles: boolean;
}) {
  const t = useT();
  const { commands } = useBackend();
  // m-notifications: "Show in notifications" is a row with the choice in force; the choices open under it.
  const [previewOpen, setPreviewOpen] = useState(false);
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  // A computer asks by itself when it first shows one: it has none, and nothing about it is shown here.
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const [system, setSystem] = useState<PhoneSystem | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [device, setDevice] = useState<NotificationPreferences>(neverChosen);
  const [deviceSaving, setDeviceSaving] = useState(false);
  const [deviceError, setDeviceError] = useState<unknown>(null);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  // One action at a time, push's included (White Noise's `runSaving`); a ref, so that a second tap at once waits too.
  const running = useRef(false);
  const gate: ActionGate = {
    busy: saving,
    begin: () => {
      if (running.current) return false;
      running.current = true;
      setSaving(true);
      return true;
    },
    end: () => {
      running.current = false;
      if (current.current) setSaving(false);
    },
  };

  /** What the system says now. A permission given in the system's settings takes back the refusal shown here. */
  const readPermission = useCallback(async () => {
    try {
      const [read, phone] = await Promise.all([commands.notificationPermission(), commands.phoneSystem()]);
      if (!current.current) return;
      setPermission(read);
      setSystem(phone);
      if (read === "granted") {
        setActionError((shown: unknown) => (pushErrorCode(shown) === "permissionDenied" ? null : shown));
      }
    } catch {
      // Nothing about the permission is shown, as before it was read.
    }
  }, [commands]);

  const reload = useCallback(async () => {
    setLoading(true);
    // The device's choices can have been changed from another window.
    commands.notificationPreferences().then(
      (answer) => {
        if (current.current && answer.status === "ok") setDevice(answer.data);
      },
      () => {},
    );
    await readPermission();
    try {
      const loaded = accountRef === null ? null : await answered(commands.notificationSettings(accountRef));
      if (current.current) setSettings(loaded);
    } catch {
      if (current.current) setSettings(null);
    } finally {
      if (current.current) setLoading(false);
    }
  }, [commands, accountRef, readPermission]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // The user comes back from the system's settings.
  useEffect(() => {
    const returned = () => {
      if (document.visibilityState === "visible") void readPermission();
    };
    document.addEventListener("visibilitychange", returned);
    return () => document.removeEventListener("visibilitychange", returned);
  }, [readPermission]);

  /** Turning them on asks the system first, on phones; what it answered is read again either way. */
  async function setLocal(enabled: boolean) {
    if (accountRef === null || !gate.begin()) return;
    setActionError(null);
    try {
      const saved = await answered(commands.setLocalNotificationsEnabled(accountRef, enabled));
      if (current.current) setSettings(saved);
    } catch (error) {
      if (current.current) setActionError(error);
    } finally {
      await readPermission();
      gate.end();
    }
  }

  const push = useNativePush({ accountRef, settings, onSettings: setSettings, permission, readPermission, gate });
  const nativePush = push.offered && system === "ios";
  const delivery = push.offered && system === "android";

  function openSystemSettings() {
    void commands.openNotificationSettings();
  }

  /** What is shown is what was stored: a write that fails keeps showing the choice still in force, and says why. */
  async function saveDevice(write: () => Promise<NotificationPreferences>) {
    if (deviceSaving) return;
    setDeviceSaving(true);
    setDeviceError(null);
    try {
      const saved = await write();
      if (current.current) setDevice(saved);
    } catch (error) {
      if (current.current) setDeviceError(error);
    } finally {
      if (current.current) setDeviceSaving(false);
    }
  }

  // The back end also takes away the notifications that wait, so none is shown in the mode left behind.
  const choosePreview = (next: PreviewMode) =>
    void saveDevice(() => answered(commands.setNotificationPreviewMode(next)));
  const chooseMentions = (next: boolean) =>
    void saveDevice(() => answered(commands.setMentionsBreakThroughMute(next)));
  const mode = device.previewMode;

  // The device's choices only shape notifications this device shows, and only once the system lets it.
  const deviceControls = settings?.localNotificationsEnabled === true && (permission ?? "granted") === "granted";

  return (
    <div className="system-page" data-testid="notifications" aria-busy={loading || saving || deviceSaving}>
      {loading && settings === null ? (
        <LoadingState />
      ) : (
        settings === null && (
          <RetryRow
            message={t("systemSettings.could-not-load-notifications")}
            label={t("systemSettings.retry")}
            onRetry={() => void reload()}
          />
        )
      )}

      {permission === "notDetermined" && (
        <div className="system-permission" data-testid="notification-permission" data-permission={permission}>
          <p className="system-permission-text">
            <Icon name="bell" size={22} />
            <span>{t("systemSettings.allow-notifications-hint")}</span>
          </p>
          <Button
            emphasis="secondary"
            size="standard"
            disabled={saving}
            data-testid="allow-notifications"
            onClick={() => void setLocal(true)}
          >
            {t("systemSettings.allow-notifications")}
          </Button>
        </div>
      )}
      {permission === "denied" && (
        <div className="system-permission" data-testid="notification-permission" data-permission={permission}>
          <p className="system-permission-text">
            <Icon name="bell-off" size={22} />
            <span>
              <span className="system-permission-title">{t("systemSettings.notifications-off")}</span>
              <span className="system-small system-muted">
                {t(system === "android" ? "systemSettings.notifications-off-android" : "systemSettings.notifications-off-ios")}
              </span>
            </span>
          </p>
          <Button
            emphasis="secondary"
            size="standard"
            data-testid="open-notification-settings"
            onClick={openSystemSettings}
          >
            {t("systemSettings.open-settings")}
          </Button>
        </div>
      )}

      {/* m-notifications: "Messages". With more than one profile, White Noise's two headings say which choices are the
          current profile's and which every profile's on this device. */}
      <SectionHeading>
        {t(manyProfiles ? "systemSettings.current-profile" : "systemSettings.messages")}
      </SectionHeading>
      <SwitchRow
        icon="bell"
        label={t("systemSettings.local-notifications")}
        subtitle={t("systemSettings.local-notifications-hint")}
        checked={settings?.localNotificationsEnabled ?? false}
        disabled={settings === null || saving}
        data-testid="local-notifications"
        onChange={(enabled) => void setLocal(enabled)}
      />
      {actionError !== null && (
        <p className="system-error" role="alert" data-testid="local-notifications-error">
          <Icon name="info" size={16} />
          {pushErrorMessage(actionError, "apns")}
        </p>
      )}
      {nativePush && <NativePushRow push={push} settings={settings} gate={gate} />}
      {/* Android only; elsewhere it shows nothing (whitenoise-android NotificationDeliveryController.kt). With push, the
          background connection is Delivery's "Local notifications". */}
      {delivery ? (
        <DeliveryChoice
          accountRef={accountRef}
          accountRefs={accountRefs}
          settings={settings}
          onSettings={setSettings}
          status={push.status}
          permission={permission}
          gate={gate}
        />
      ) : (
        <KeepConnectedRow accountRef={accountRef} />
      )}

      {manyProfiles && <SectionHeading>{t("systemSettings.all-profiles")}</SectionHeading>}
      <ListRow
        icon="eye"
        label={t("systemSettings.notification-preview")}
        value={t(`systemSettings.preview-${mode}`)}
        expanded={previewOpen}
        trailing={
          <span className="ui-row-chevron">
            <Icon name={previewOpen ? "chevron-down" : "chevron-right"} size={18} />
          </span>
        }
        onClick={() => setPreviewOpen((open) => !open)}
        data-testid="show-in-notifications"
      />
      {previewOpen && (
        <>
          <p className="system-hint" data-testid="preview-hint">
            {t("systemSettings.notification-preview-hint")}
          </p>
          <RadioGroup
            label={t("systemSettings.notification-preview")}
            value={mode}
            options={previewModes.map((value) => ({ value, label: t(`systemSettings.preview-${value}`) }))}
            disabled={!deviceControls || deviceSaving}
            onChange={choosePreview}
            data-testid="preview-mode"
          />
          <p
            className={deviceControls ? "system-example" : "system-example system-disabled"}
            aria-label={t("systemSettings.example-label", { text: previewExample(mode, t) })}
            data-testid="preview-example"
          >
            <Icon name="bell" size={18} />
            <span aria-hidden="true">{previewExample(mode, t)}</span>
          </p>
        </>
      )}

      <SwitchRow
        icon="message"
        label={t("systemSettings.mentions-in-muted")}
        subtitle={t("systemSettings.mentions-in-muted-hint")}
        checked={device.mentionsBreakThroughMute}
        disabled={!deviceControls || deviceSaving}
        data-testid="mentions-in-muted"
        onChange={chooseMentions}
      />
      {deviceError !== null && (
        <p className="system-error" role="alert" data-testid="device-notifications-error">
          <Icon name="info" size={16} />
          {notifyErrorMessage(deviceError)}
        </p>
      )}

      {/* m-notifications (1.8.8): "Notify me about calls", the account's choice (design audit P3). */}
      <CallNotificationsSetting />

      {/* m-notifications (1.8.8): the radio's own notice, the account's choice (#1046). */}
      <RadioInRangeSetting />

      {nativePush && developerMode(accountRef) && <NativePushDeveloperRows push={push} gate={gate} />}
    </div>
  );
}
