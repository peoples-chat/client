// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift (Profile Keys) and
// whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/RemoteSignerAccountSection.kt (the signer).
// Layout: m-key-export, and Advanced's "Profile key and ID" and "Signer app" rows (UI spec U13, #415).
import type { ComponentType } from "react";
import type { AccountItem } from "../../../backend/backend";
import { useT, userFacingError } from "../../../i18n";
import { ErrorState, LoadingState } from "../../../ui";
import { Keys } from "./Keys";
import { RemoteSignerSection } from "./RemoteSigner";
import { useAccounts } from "./useAccounts";

/** A page about the active account. */
function ActiveAccountPage({ Content }: { Content: ComponentType<{ account: AccountItem }> }) {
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
    <Content key={active.label} account={active} />
  ) : (
    <p className="settings-hint">{t("accountSettings.no-active-account")}</p>
  );
}

export const ProfileKeyPage = () => <ActiveAccountPage Content={Keys} />;

/** Who holds the key, how the signer is, and the way back where it needs one. */
export const SignerPage = () => <ActiveAccountPage Content={RemoteSignerSection} />;
