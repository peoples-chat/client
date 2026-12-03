// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/SettingsView.swift. Layout: m-settings, d-settings
import { type ReactNode, useState } from "react";
import { useApp, useNavigation } from "../../../app/context";
import { useT, userFacingError } from "../../../i18n";
import { PaneHeader } from "../../../shell/headers";
import { useLayout } from "../../../shell/layout";
import { ErrorState, HeadingLevel, Icon, ListRow, LoadingState } from "../../../ui";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { ShareProfileSheet } from "../../profile/ShareProfile";
import { useAccountExit } from "./exit";
import { AccountAvatar, AccountSummary, AvatarStack, ProfileSwitcher } from "./Profiles";
import { settingsPages } from "./pages";
import { keyMissingAccounts, nameOf, switcherAccounts } from "./rules";
import "./account.css";
import { useAccounts } from "./useAccounts";

const firstPage = settingsPages[0]?.id ?? "";

/** The list of the settings section. `footer` is below everything. */
export function SettingsHome({ footer }: { footer?: ReactNode }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();
  const { columns } = useLayout();
  const phone = usePhoneSystem() !== null;
  // A desktop opens the first page by itself.
  const open = items.settings ?? (columns === 2 ? firstPage : null);
  return (
    <div className="settings-home" data-testid="settings-home">
      <Profile saysTrouble={columns === 1 || open !== "account"} />
      <nav aria-label={t("accountSettings.pages")} className="settings-pages">
        {settingsPages.filter((page) => (!page.phone || phone) && (!page.desktop || !phone)).map(({ id, icon, label }) => (
          <ListRow
            key={id}
            icon={icon}
            label={t(label)}
            chevron={columns === 1}
            selected={open === id}
            data-testid={`settings-${id}`}
            onClick={() => navigation.select(id)}
          />
        ))}
      </nav>
      {footer}
    </div>
  );
}

/** `saysTrouble` is false where the pane beside it says the same. */
function Profile({ saysTrouble }: { saysTrouble: boolean }) {
  const t = useT();
  const { columns } = useLayout();
  const { exit, state: exiting } = useAccountExit();
  const { state, reload } = useAccounts();
  const [switching, setSwitching] = useState(false);
  const [sharing, setSharing] = useState(false);

  if (state.status !== "ready" && !saysTrouble) return null;
  if (state.status === "loading") return <LoadingState />;
  if (state.status === "failed") {
    return (
      <ErrorState title={t("accountSettings.could-not-load")} message={userFacingError(state.error)} onRetry={reload} />
    );
  }
  // A profile to sign in to again is reached through the switcher too.
  const others = [
    ...switcherAccounts(state.accounts, null).filter(({ label }) => label !== state.active?.label),
    ...keyMissingAccounts(state.accounts),
  ];
  const [only] = others;
  const disabled = exiting.busy || exiting.activating !== null;
  const openSwitcher = () => setSwitching(true);
  return (
    <>
      {state.active && (
        <button
          type="button"
          className="settings-profile settings-profile-button"
          aria-label={t("profile.open-share", { name: nameOf(state.active) })}
          aria-haspopup="dialog"
          data-testid="open-share"
          onClick={() => setSharing(true)}
        >
          {/* m-settings draws 60, d-settings 48. */}
          <AccountSummary account={state.active} size={columns === 2 ? 48 : 60} />
          <Icon name="qr-code" size={24} />
        </button>
      )}
      {sharing && <ShareProfileSheet onClose={() => setSharing(false)} />}
      {!only ? (
        <ListRow
          icon="user-plus"
          iconTone="accent"
          label={t("accountSettings.add-profile")}
          disabled={disabled}
          data-testid="add-profile"
          onClick={exit.addProfile}
        />
      ) : (
        <ListRow
          avatar={others.length === 1 ? <AccountAvatar account={only} size={32} /> : <AvatarStack accounts={others} />}
          label={others.length === 1 ? nameOf(only) : t("accountSettings.switch-profile")}
          chevron
          disabled={disabled}
          data-testid="switch-profile"
          onClick={openSwitcher}
        />
      )}
      {switching && <ProfileSwitcher onClose={() => setSwitching(false)} />}
    </>
  );
}

/** A page of the settings. */
export function SettingsPane({ id }: { id: string }) {
  const t = useT();
  const { columns } = useLayout();
  const page = settingsPages.find((candidate) => candidate.id === id);
  if (!page) return null;
  const { Page } = page;
  const title = t(page.label);
  return (
    <>
      {columns === 1 && (
        <PaneHeader divided={!page.undivided}>
          <h2 className="settings-pane-title">{title}</h2>
        </PaneHeader>
      )}
      <div className="settings-pane" data-testid={`page-${id}`}>
        <div className="settings-pane-body">
          {columns === 2 && <h2 className="settings-pane-title">{title}</h2>}
          {/* Its sections are below its title. */}
          <HeadingLevel value={3}>
            <Page />
          </HeadingLevel>
        </div>
      </div>
    </>
  );
}

/** What a desktop shows before a page is chosen. */
export const SettingsEmptyPane = () => <SettingsPane id={firstPage} />;

/** A warning or a tick in front of a line, with what it means for who does not see it. */
export function Mark({ warning, label }: { warning: boolean; label: string }) {
  return (
    <span className={warning ? "mark mark-warning" : "mark"}>
      <Icon name={warning ? "info" : "tick"} size={20} label={label} />
    </span>
  );
}
