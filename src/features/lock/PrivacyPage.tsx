// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/PrivacySecuritySettingsView.swift (App Security,
// and Blocked Users inside privacy settings), whitenoise-ios/whitenoise-ios/Chats/NewGroupSetupView.swift
// (RetentionPresetPickerView, for the default timer), and whitenoise-ios/Shared/NotificationPreviewStore.swift (the
// preview mode behind "Hide message text in notifications"). Layout: m-privacy and d-settings (2.1.8): Blocked with its
// count first, then Messaging, then what applies to the device.
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  Biometry,
  DesktopSystem,
  LockCapability,
  NotificationPreviewMode,
  PhoneSystem,
} from "../../backend/backend";
import { useApp } from "../../app/context";
import { useBackend } from "../../backend/context";
import { useBackendEvent, useLoad } from "../../backend/hooks";
import { type MessageKey, type Translate, useT } from "../../i18n";
import { setDefaultTimerSeconds, useDefaultTimerSeconds } from "../chats/preferences";
import { useDesktopSystem } from "../desktop/DesktopIntegration";
import { retentionLabel, retentionPresets } from "../groups/new/rules";
import { notifyErrorMessage } from "../notifications/text";
import { RadioSharingSetting } from "../radio/RadioSwitches";
import { advancedPageId, privacyPageId } from "../settings/account/pageIds";
import { Footer } from "../settings/system/Subpage";
import { BlockedRow } from "../safety/BlockedRow";
import { hidesMessageText, previewModeFor } from "../settings/system/rules";
import { Icon, ListRow, RadioGroup, SectionHeading, Sheet, SwitchRow } from "../../ui";
import { type GracePeriod, gracePeriods } from "./appLock";
import { useAppLock } from "./LockScreen";
import "./lock.css";
import { usePhoneSystem } from "./phoneSystem";

/** The line under "App lock" (m-privacy), by what the phone asks for. */
const asks: Record<Biometry, MessageKey> = {
  faceId: "lock.ask-face-id",
  touchId: "lock.ask-touch-id",
  opticId: "lock.ask-optic-id",
  none: "lock.ask-passcode",
};

const graceName = (t: Translate, grace: GracePeriod) =>
  grace === 0 ? t("lock.immediately") : t("lock.after-minutes", { count: grace / 60 });

export function PrivacyPage() {
  const system = usePhoneSystem();
  const computer = useDesktopSystem();
  return (
    <div data-testid="privacy">
      <BlockedRow />
      {/* m-privacy (1.8.9): Messaging. Read receipts and typing wait for P23; link previews are in Chats and storage. */}
      <DefaultTimer />
      {system && <AppSecurity system={system} />}
      {/* d-settings (2.1.8): a computer has no app switcher to hide the screen from, and hides the message instead. */}
      {computer && <ComputerSecurity computer={computer} />}
      {/* m-privacy (1.8.9): after App security (#1046). */}
      <RadioSharingSetting />
      {/* Last, what most people never need (UI spec U13, #415). */}
      <AdvancedRow />
    </div>
  );
}

function AdvancedRow() {
  const t = useT();
  const { navigation } = useApp();
  return (
    <div className="privacy-advanced">
      <ListRow
        icon="sliders"
        label={t("accountSettings.advanced")}
        subtitle={t("accountSettings.advanced-hint")}
        chevron
        data-testid="settings-advanced"
        onClick={() => navigation.select(advancedPageId, privacyPageId)}
      />
    </div>
  );
}

/** "Default timer for new chats": the new group's choices; a chat or group started on this device begins with it. */
function DefaultTimer() {
  const t = useT();
  const seconds = useDefaultTimerSeconds();
  const [choosing, setChoosing] = useState(false);
  return (
    <section aria-label={t("systemSettings.messaging")} data-testid="messaging">
      <SectionHeading>{t("systemSettings.messaging")}</SectionHeading>
      <ListRow
        icon="timer"
        label={t("systemSettings.default-timer")}
        value={retentionLabel(seconds)}
        chevron
        data-testid="default-timer"
        onClick={() => setChoosing(true)}
      />
      {choosing && (
        <Sheet title={t("systemSettings.default-timer")} onClose={() => setChoosing(false)} data-testid="default-timers">
          {/* As the new group's picker (m-timer): a tap chooses and closes, the arrows only move. */}
          <RadioGroup<`${number}`>
            label={t("systemSettings.default-timer")}
            value={`${seconds}`}
            options={retentionPresets.map((preset) => ({
              value: `${preset}` as const,
              label: retentionLabel(preset),
              "data-testid": `default-timer-${preset}`,
            }))}
            onChange={(preset) => setDefaultTimerSeconds(Number(preset))}
            onPick={() => setChoosing(false)}
          />
          <Footer>{t("systemSettings.default-timer-footer")}</Footer>
        </Sheet>
      )}
    </section>
  );
}

/** What the system can prove the owner with. It can have changed in the system's settings: what is known stays until the
 * answer to the question asked on each return. */
function useLockCapability(): LockCapability | null {
  const { commands } = useBackend();
  const { state: loaded, reload } = useLoad(useCallback(() => commands.lockCapability(), [commands]));
  const [known, setKnown] = useState<LockCapability | null>(null);
  if (loaded.status === "ready" && loaded.data !== known) setKnown(loaded.data);
  useBackendEvent("scenePhaseChanged", ({ change }) => change.phase === "active" && reload());
  return known;
}

function AppSecurity({ system }: { system: PhoneSystem }) {
  const t = useT();
  const { lock, state } = useAppLock();
  const known = useLockCapability();

  const [choosing, setChoosing] = useState(false);
  const available = known?.available ?? false;
  const asksFor = system === "android" ? "lock.ask-screen-lock" : asks[known?.biometry ?? "none"];
  return (
    <>
      <SectionHeading>{t("lock.app-security")}</SectionHeading>
      <SwitchRow
        icon="lock"
        label={t("lock.app-lock")}
        subtitle={t(available || known === null ? asksFor : `lock.no-passcode-${system}`)}
        checked={state.enabled}
        disabled={state.authenticating || (!available && !state.enabled)}
        data-testid="app-lock"
        onChange={(enabled) => void lock.setEnabled(enabled)}
      />
      {state.enabled && available && (
        <ListRow
          icon="clock"
          label={t("lock.auto-lock")}
          value={graceName(t, state.grace)}
          chevron
          disabled={state.authenticating}
          data-testid="auto-lock"
          onClick={() => setChoosing(true)}
        />
      )}
      <SwitchRow
        icon="eye"
        label={t("lock.hide-screen")}
        subtitle={t(`lock.hide-${system}`)}
        checked={state.hideContent}
        data-testid="hide-content"
        onChange={lock.setHideContent}
      />
      {choosing && (
        <Sheet title={t("lock.auto-lock")} onClose={() => setChoosing(false)} data-testid="grace-periods">
          <RadioGroup
            label={t("lock.auto-lock")}
            value={String(state.grace)}
            options={gracePeriods.map((grace) => ({ value: String(grace), label: graceName(t, grace) }))}
            disabled={state.authenticating}
            onChange={(value) => {
              const grace = gracePeriods.find((period) => String(period) === value);
              if (grace !== undefined) void lock.setGracePeriod(grace);
            }}
          />
        </Sheet>
      )}
    </>
  );
}

/** Under "App lock" on a computer (d-settings): what has to be set up first. */
const noPassword: Record<Exclude<DesktopSystem, "linux">, MessageKey> = {
  macos: "lock.no-password-macos",
  windows: "lock.no-password-windows",
};

/**
 * d-settings (2.1.8): the app lock asks for the computer's own prompt, Touch ID or the password on a Mac and Windows Hello
 * on Windows, when the app opens. Linux has no prompt for whoever sits at the computer, so the lock is not offered there
 * (docs/desktop.md, "App lock"). There is no Auto-Lock row: a computer's app is away only while its window is closed.
 */
function ComputerSecurity({ computer }: { computer: DesktopSystem }) {
  const t = useT();
  return (
    <>
      <SectionHeading>{t("lock.app-security")}</SectionHeading>
      {computer !== "linux" && <ComputerLock computer={computer} />}
      <HideMessageText />
    </>
  );
}

function ComputerLock({ computer }: { computer: Exclude<DesktopSystem, "linux"> }) {
  const t = useT();
  const { lock, state } = useAppLock();
  const known = useLockCapability();
  const available = known?.available ?? false;
  return (
    <SwitchRow
      icon="lock"
      label={t("lock.app-lock")}
      subtitle={t(available || known === null ? "lock.ask-computer-password" : noPassword[computer])}
      checked={state.enabled}
      disabled={state.authenticating || (!available && !state.enabled)}
      data-testid="app-lock"
      onChange={(enabled) => void lock.setEnabled(enabled)}
    />
  );
}

/** d-settings: the device's preview mode, seen as one switch (see `hidesMessageText`). */
function HideMessageText() {
  const t = useT();
  const { commands } = useBackend();
  const [mode, setMode] = useState<NotificationPreviewMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    commands.notificationPreferences().then(
      (answer) => {
        if (current.current && answer.status === "ok") setMode(answer.data.previewMode);
      },
      () => {},
    );
    return () => {
      current.current = false;
    };
  }, [commands]);

  // What is shown is what was stored: a write that fails keeps the choice still in force, and says why.
  async function choose(hide: boolean) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const answer = await commands.setNotificationPreviewMode(previewModeFor(hide));
      if (answer.status === "error") throw answer.error;
      if (current.current) setMode(answer.data.previewMode);
    } catch (failure) {
      if (current.current) setError(failure);
    } finally {
      if (current.current) setSaving(false);
    }
  }

  return (
    <>
      <SwitchRow
        icon="eye"
        label={t("lock.hide-message-text")}
        checked={mode !== null && hidesMessageText(mode)}
        disabled={mode === null || saving}
        data-testid="hide-message-text"
        onChange={(hide) => void choose(hide)}
      />
      {error !== null && (
        <p className="ui-field-error" role="alert" data-testid="hide-message-text-error">
          <Icon name="info" size={16} />
          {notifyErrorMessage(error)}
        </p>
      )}
    </>
  );
}
