// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/SettingsView.swift (the profile row and the
// switcher row). Layout: the revised m-settings and d-settings: the profile row opens the profile and its QR icon the code;
// the account's own rows are on the profile, the rest of White Noise's rows under More settings.
import { type ReactNode, useState } from "react";
import { useApp, useNavigation } from "../../../app/context";
import { useT, userFacingError } from "../../../i18n";
import { PaneHeader } from "../../../shell/headers";
import { useLayout } from "../../../shell/layout";
import { BackButton, ErrorState, HeadingLevel, Icon, IconButton, ListRow, LoadingState } from "../../../ui";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { AddSomeoneHereSheet } from "../../profile/AddSomeoneHere";
import { useCanPairRadio } from "../../radio/useRadio";
import { useAccountExit } from "./exit";
import { PaneActionsSlot } from "./paneActions";
import { AccountAvatar, AccountSummary, AvatarStack, ProfileSwitcher } from "./Profiles";
import { homePages, settingsPages } from "./pages";
import { parentOf, profilePageId } from "./pageIds";
import { keyMissingAccounts, nameOf, switcherAccounts } from "./rules";
import "./account.css";
import { useAccounts } from "./useAccounts";

/** What a desktop shows before a page is chosen: the profile, whose row is at the top. */
const firstPage = profilePageId;

/** The page of the home whose row leads to `id`, through the pages between: the radio log is under This radio (#498). */
function homeRowOf(id: string | null): string | null {
  let row = id;
  for (let parent = row === null ? null : parentOf(row); parent !== null; parent = parentOf(parent)) row = parent;
  return row;
}

/** The list of the settings section. `footer` is below everything. */
export function SettingsHome({ footer }: { footer?: ReactNode }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();
  const { columns } = useLayout();
  const phone = usePhoneSystem() !== null;
  const radio = useCanPairRadio();
  // A desktop opens the first page by itself.
  const open = homeRowOf(items.settings ?? (columns === 2 ? firstPage : null));
  return (
    <div className="settings-home" data-testid="settings-home">
      <Profile saysTrouble={columns === 1 || open !== profilePageId} selected={open === profilePageId} />
      <nav aria-label={t("accountSettings.pages")} className="settings-pages">
        {homePages(phone, radio).map(({ id, icon, label, subtitle }) => (
          <ListRow
            key={id}
            icon={icon}
            label={t(label)}
            // d-settings draws the rows beside the pane with one line each.
            subtitle={subtitle && columns === 1 ? t(subtitle) : undefined}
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

/** The rows of a page that opens pages, such as More settings: each opens its page with back to this one. */
export function PageRows({ pages }: { pages: typeof settingsPages }) {
  const t = useT();
  const { navigation } = useApp();
  const { items } = useNavigation();
  return pages.map(({ id, icon, label, subtitle }) => (
    <ListRow
      key={id}
      icon={icon}
      label={t(label)}
      subtitle={subtitle ? t(subtitle) : undefined}
      chevron
      data-testid={`settings-${id}`}
      onClick={() => navigation.select(id, items.settings)}
    />
  ));
}

/** `saysTrouble` is false where the pane beside it says the same. */
function Profile({ saysTrouble, selected }: { saysTrouble: boolean; selected: boolean }) {
  const t = useT();
  const { navigation } = useApp();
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
        <div className="settings-profile settings-profile-row" data-selected={selected || undefined}>
          <button
            type="button"
            className="settings-profile-button"
            aria-label={t("accountSettings.open-profile", { name: nameOf(state.active) })}
            aria-current={selected ? "page" : undefined}
            data-testid="settings-profile"
            onClick={() => navigation.select(profilePageId)}
          >
            {/* m-settings draws 60, d-settings 48. */}
            <AccountSummary account={state.active} size={columns === 2 ? 48 : 60} />
          </button>
          {/* The QR icon of m-settings, also where d-settings draws a chevron: the code stays one click away. */}
          <IconButton
            icon="qr-code"
            size={24}
            label={t("profile.open-share", { name: nameOf(state.active) })}
            popup="dialog"
            data-testid="open-share"
            onClick={() => setSharing(true)}
          />
        </div>
      )}
      {sharing && <AddSomeoneHereSheet mode="profile" onClose={() => setSharing(false)} />}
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
  const { navigation } = useApp();
  const { within } = useNavigation();
  const { columns } = useLayout();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const page = settingsPages.find((candidate) => candidate.id === id);
  if (!page) return null;
  const { Page } = page;
  const title = t(page.title ?? page.label);
  // Where the page's own buttons go: the header's end on a phone, the title's on a computer.
  const slot = <span ref={setActions} className="settings-pane-actions" data-testid="pane-actions" />;
  // Beside the list, a page reached from another page has its way back above its title.
  const back = columns === 2 && within.settings !== null;
  return (
    <PaneActionsSlot value={actions}>
      {columns === 1 && (
        <PaneHeader divided={!page.undivided} actions={slot}>
          <h2 className="settings-pane-title">{title}</h2>
        </PaneHeader>
      )}
      <div className="settings-pane" data-testid={`page-${id}`}>
        <div className="settings-pane-body">
          {columns === 2 &&
            (back ? (
              <div className="settings-pane-heading">
                <BackButton data-testid="page-back" onClick={navigation.back} />
                <h2 className="settings-pane-title">{title}</h2>
              </div>
            ) : (
              <h2 className="settings-pane-title">{title}</h2>
            ))}
          {columns === 2 && slot}
          {/* Its sections are below its title. */}
          <HeadingLevel value={3}>
            <Page />
          </HeadingLevel>
        </div>
      </div>
    </PaneActionsSlot>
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
