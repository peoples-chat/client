// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/SettingsView.swift (the rows Notifications, Data
// Usage, Manage Storage, Relays and Developer Tools) and Settings/PrivacySecuritySettingsView.swift (Erase app data).
// Layout: m-settings-more, the page behind the revised m-settings' "More settings": the everyday pages, then "Advanced".
import { useT } from "../../../i18n";
import { ListRow, SectionHeading } from "../../../ui";
import { usePhoneSystem } from "../../lock/phoneSystem";
import { useAccountExit } from "./exit";
import { pagesWithin } from "./pages";
import { morePageId } from "./pageIds";
import { PageRows } from "./SettingsHome";

export function MoreSettingsPage() {
  const t = useT();
  const phone = usePhoneSystem() !== null;
  const { exit, state: exiting } = useAccountExit();
  const pages = pagesWithin(morePageId, phone);
  return (
    <div data-testid="more-settings">
      <PageRows pages={pages.filter((page) => !page.advanced)} />
      <SectionHeading>{t("accountSettings.advanced")}</SectionHeading>
      <p className="settings-hint settings-section-hint">{t("accountSettings.advanced-hint")}</p>
      <PageRows pages={pages.filter((page) => page.advanced)} />
      <ListRow
        icon="trash"
        danger
        label={t("accountSettings.erase-app-data")}
        subtitle={t("accountSettings.erase-hint")}
        disabled={exiting.busy}
        data-testid="erase-app-data"
        onClick={exit.askErase}
      />
    </div>
  );
}
