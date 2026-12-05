// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/PrivacySecuritySettingsView.swift (App Security,
// and Blocked Users inside privacy settings). Layout: m-privacy and d-settings (2.1.8): Blocked with its count first, then
// what applies to the device.
import { useCallback, useState } from "react";
import type { Biometry, LockCapability, PhoneSystem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent, useLoad } from "../../backend/hooks";
import { type MessageKey, type Translate, useT } from "../../i18n";
import { LinkPreviewSetting } from "../conversation/previews/LinkPreviewSetting";
import { RadioSharingSetting } from "../radio/RadioSwitches";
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
      <LinkPreviewSetting />
      {/* A computer has no app lock yet (P27), and no app switcher to hide the screen from. */}
      {system && <AppSecurity system={system} />}
      {/* m-privacy (1.8.9): after App security (#1046). */}
      <RadioSharingSetting />
    </div>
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
