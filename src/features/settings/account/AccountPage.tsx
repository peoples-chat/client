// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/IdentityView.swift, the exits of
// Settings/SettingsView.swift and the device data of Settings/PrivacySecuritySettingsView.swift. Layout: m-account
import { useT, userFacingError } from "../../../i18n";
import { useLayout } from "../../../shell/layout";
import { ErrorState, ListRow, LoadingState, SectionHeading } from "../../../ui";
import { useAccountExit } from "./exit";
import { Keys } from "./Keys";
import { AccountSummary } from "./Profiles";
import { useAccounts } from "./useAccounts";

export function AccountPage() {
  const t = useT();
  const { exit, state: exiting } = useAccountExit();
  const { state, reload } = useAccounts();
  const { columns } = useLayout();

  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return (
      <ErrorState title={t("accountSettings.could-not-load")} message={userFacingError(state.error)} onRetry={reload} />
    );
  }
  const { active } = state;
  return (
    <>
      {active ? (
        <>
          {/* Beside the list, its profile block is already in view (d-settings). */}
          {columns === 1 && (
            <div className="settings-profile">
              <AccountSummary account={active} size={60} />
            </div>
          )}
          {/* Nothing of one account's keys stays for another. */}
          <Keys key={active.label} account={active} />
        </>
      ) : (
        <p className="settings-hint">{t("accountSettings.no-active-account")}</p>
      )}
      <SectionHeading>{t("accountSettings.leave")}</SectionHeading>
      <ListRow
        icon="arrow-up-right"
        label={t("accountSettings.sign-out")}
        disabled={!active || exiting.busy}
        data-testid="sign-out"
        onClick={() => active && exit.ask("signOut", active)}
      />
      <ListRow
        icon="trash"
        danger
        label={t("accountSettings.delete-profile")}
        subtitle={t("accountSettings.delete-profile-hint")}
        disabled={!active || exiting.busy}
        data-testid="delete-profile"
        onClick={() => active && exit.ask("deleteProfile", active)}
      />
      <SectionHeading>{t("accountSettings.device-data")}</SectionHeading>
      <ListRow
        icon="trash"
        danger
        label={t("accountSettings.erase-app-data")}
        subtitle={t("accountSettings.erase-hint")}
        disabled={exiting.busy}
        data-testid="erase-app-data"
        onClick={exit.askErase}
      />
    </>
  );
}
