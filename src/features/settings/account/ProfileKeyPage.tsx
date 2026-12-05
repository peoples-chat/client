// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift (Profile Keys). Layout: the
// revised m-profile, whose "Profile key" row opens it, and m-key-export
import { useT, userFacingError } from "../../../i18n";
import { ErrorState, LoadingState } from "../../../ui";
import { Keys } from "./Keys";
import { useAccounts } from "./useAccounts";

export function ProfileKeyPage() {
  const t = useT();
  const { state, reload } = useAccounts();

  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return (
      <ErrorState title={t("accountSettings.could-not-load")} message={userFacingError(state.error)} onRetry={reload} />
    );
  }
  const { active } = state;
  // Nothing of one account's keys stays for another.
  return active ? (
    <Keys key={active.label} account={active} />
  ) : (
    <p className="settings-hint">{t("accountSettings.no-active-account")}</p>
  );
}
