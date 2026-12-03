// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/PrivacySecuritySettingsView.swift (App Security).
// Layout: m-privacy
import { useCallback, useState } from "react";
import type { Biometry, LockCapability, PhoneSystem } from "../../backend/backend";
import { useBackend } from "../../backend/context";
import { useBackendEvent, useLoad } from "../../backend/hooks";
import { type MessageKey, type Translate, useT } from "../../i18n";
import { LinkPreviewSetting } from "../conversation/previews/LinkPreviewSetting";
import { ListRow, RadioGroup, SectionHeading, Sheet, SwitchRow } from "../../ui";
import { type GracePeriod, gracePeriods } from "./appLock";
import { useAppLock } from "./LockScreen";
import { usePhoneSystem } from "./phoneSystem";

const required: Record<Biometry, MessageKey> = {
  faceId: "lock.require-face-id",
  touchId: "lock.require-touch-id",
  opticId: "lock.require-optic-id",
  none: "lock.require-passcode",
};

const graceName = (t: Translate, grace: GracePeriod) =>
  grace === 0 ? t("lock.immediately") : t("lock.after-minutes", { count: grace / 60 });

export function PrivacyPage() {
  const system = usePhoneSystem();
  // A computer has no app security.
  return (
    <>
      {system && <AppSecurity system={system} />}
      <LinkPreviewSetting />
    </>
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
  const label = system === "android" ? "lock.require-device" : required[known?.biometry ?? "none"];
  return (
    <>
      <SectionHeading>{t("lock.app-security")}</SectionHeading>
      <SwitchRow
        icon="lock"
        label={t(label)}
        subtitle={t(available || known === null ? `lock.lock-${system}` : `lock.no-passcode-${system}`)}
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
        label={t("lock.hide")}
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
