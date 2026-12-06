// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/PrivacySecuritySettingsView.swift (App Security,
// and Blocked Users inside privacy settings), and whitenoise-ios/whitenoise-ios/Chats/NewGroupSetupView.swift
// (RetentionPresetPickerView, for the default timer). Layout: m-privacy and d-settings (2.1.8): Blocked with its count
// first, then Messaging, then what applies to the device.
import { useCallback, useState } from "react";
import type { Biometry, LockCapability, PhoneSystem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent, useLoad } from "../../backend/hooks";
import { type MessageKey, type Translate, useT } from "../../i18n";
import { setDefaultTimerSeconds, useDefaultTimerSeconds } from "../chats/preferences";
import { retentionLabel, retentionPresets } from "../groups/new/rules";
import { RadioSharingSetting } from "../radio/RadioSwitches";
import { Footer } from "../settings/system/Subpage";
import { BlockedRow } from "../safety/BlockedRow";
import { ListRow, RadioGroup, SectionHeading, Sheet, SwitchRow } from "../../ui";
import { type GracePeriod, gracePeriods } from "./appLock";
import { useAppLock } from "./LockScreen";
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
  return (
    <div data-testid="privacy">
      <BlockedRow />
      {/* m-privacy (1.8.9): Messaging. Read receipts and typing wait for P23; link previews are in Chats and storage. */}
      <DefaultTimer />
      {/* A computer has no app lock yet (P27), and no app switcher to hide the screen from. */}
      {system && <AppSecurity system={system} />}
      {/* m-privacy (1.8.9): after App security (#1046). */}
      <RadioSharingSetting />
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

function AppSecurity({ system }: { system: PhoneSystem }) {
  const t = useT();
  const { commands } = useBackend();
  const { lock, state } = useAppLock();
  const { state: loaded, reload } = useLoad(useCallback(() => commands.lockCapability(), [commands]));
  // It can have changed in the system's settings. What is known stays until the answer.
  const [known, setKnown] = useState<LockCapability | null>(null);
  if (loaded.status === "ready" && loaded.data !== known) setKnown(loaded.data);
  useBackendEvent("scenePhaseChanged", ({ change }) => change.phase === "active" && reload());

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
