// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/SettingsView.swift (the rows Relays, Profile Keys,
// Developer Tools, Delete Profile and the account switcher) and Settings/PrivacySecuritySettingsView.swift (Erase app
// data). Layout: Advanced behind Privacy (UI spec U13, board 7.9.11): each row with one line, the two that remove last.
import { useState } from "react";
import { useT } from "../../../i18n";
import { ListRow } from "../../../ui";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { useAccountExit } from "./exit";
import { pagesWithin } from "./pages";
import { advancedPageId, signerPageId } from "./pageIds";
import { ProfileSwitcher } from "./Profiles";
import { keyMissingAccounts, nameOf, switcherAccounts } from "./rules";
import { PageRows } from "./SettingsHome";
import { useAccounts } from "./useAccounts";

export function AdvancedPage() {
  const t = useT();
  const phone = usePhoneSystem() !== null;
  const { exit, state: exiting } = useAccountExit();
  const { state } = useAccounts();
  const active = state.status === "ready" ? state.active : null;
  // "Signer app" is there only where a signer app holds the key.
  const signer = active !== null && active.externalSigning && !active.localSigning;
  // Whether the key was backed up is said on the profile's "Back up your profile" (#410), not here.
  const pages = pagesWithin(advancedPageId, phone).filter(({ id }) => id !== signerPageId || signer);
  // Before "Chats that could not be opened" come the profile's rows; "Other profiles" is between.
  const split = pages.findIndex(({ id }) => id === "quarantined");
  return (
    <div data-testid="advanced">
      <PageRows pages={pages.slice(0, split)} />
      {state.status === "ready" && <OtherProfiles />}
      <PageRows pages={pages.slice(split)} />
      {active && (
        <ListRow
          icon="trash"
          danger
          label={t("accountSettings.delete-my-profile")}
          subtitle={t("accountSettings.delete-profile-hint")}
          disabled={exiting.busy}
          data-testid="delete-profile"
          onClick={() => exit.ask("deleteProfile", active)}
        />
      )}
      <ListRow
        icon="trash"
        danger
        label={t("accountSettings.erase-everything")}
        subtitle={t("accountSettings.erase-hint")}
        disabled={exiting.busy}
        data-testid="erase-app-data"
        onClick={exit.askErase}
      />
    </div>
  );
}

/**
 * "Other profiles": with none, adds one; else opens the switcher, which adds one too. A profile to sign in to again is
 * reached through it as well.
 */
function OtherProfiles() {
  const t = useT();
  const { exit, state: exiting } = useAccountExit();
  const { state } = useAccounts();
  const [switching, setSwitching] = useState(false);
  if (state.status !== "ready") return null;
  const others = [
    ...switcherAccounts(state.accounts, null).filter(({ label }) => label !== state.active?.label),
    ...keyMissingAccounts(state.accounts),
  ];
  const disabled = exiting.busy || exiting.activating !== null;
  return (
    <>
      <ListRow
        icon="users"
        label={t("accountSettings.other-profiles")}
        subtitle={others.length === 0 ? t("accountSettings.other-profiles-none") : others.map(nameOf).join(", ")}
        chevron
        disabled={disabled}
        data-testid="other-profiles"
        onClick={others.length === 0 ? exit.addProfile : () => setSwitching(true)}
      />
      {switching && <ProfileSwitcher onClose={() => setSwitching(false)} />}
    </>
  );
}
