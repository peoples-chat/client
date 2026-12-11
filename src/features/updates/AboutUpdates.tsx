// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/SettingsAppUpdates.kt
// (AppUpdateGroup: one "App updates" row with its status; runSettingsAppUpdateAction). Brian's answer 2 (11 December 2026)
// adds the switch for the automatic checks, and docs/updates-plan.md 10.3 puts both in Settings > About. A build its store
// updates shows none of it, as White Noise's store builds have no row.
import { useT } from "../../i18n";
import { Button, ListRow, SectionHeading, SwitchRow, toasts } from "../../ui";
import { hasUpdater, rowAction, rowSubtitle } from "./rules";
import { useUpdatesContext } from "./UpdatesProvider";
import "./updates.css";

export function AboutUpdates() {
  const t = useT();
  const { status, checkNow, openDialog, restart, setAutomatic } = useUpdatesContext();
  if (!hasUpdater(status)) return null;
  const { key, version } = rowSubtitle(status);
  const action = rowAction(status.phase);
  const checking = status.phase.type === "checking";
  // A .deb or an .rpm is the package manager's; the switch would change nothing (Brian's answer 8).
  const choosable = !(status.phase.type === "off" && status.phase.reason === "packageManaged");

  const button = (() => {
    switch (action) {
      case "check":
        return (
          <Button size="compact" emphasis="secondary" loading={checking} data-testid="about-update-check" onClick={() => void checkNow()}>
            {t("updates.check-now")}
          </Button>
        );
      case "download":
      case "show":
        return (
          <Button size="compact" data-testid="about-update-open" onClick={openDialog}>
            {t(action === "download" ? "updates.update" : "updates.show")}
          </Button>
        );
      case "restart":
        return (
          <Button size="compact" data-testid="about-update-restart" onClick={() => void restart()}>
            {t("updates.restart-now")}
          </Button>
        );
      default:
        return null;
    }
  })();

  return (
    <section aria-label={t("updates.section")}>
      <SectionHeading>{t("updates.section")}</SectionHeading>
      <ListRow
        icon="download"
        label={t("updates.title")}
        subtitle={<span role="status">{t(key, { version: version ?? "" })}</span>}
        trailing={button && <span className="about-update-action">{button}</span>}
        data-testid="about-updates"
      />
      {choosable && (
        <SwitchRow
          icon="clock"
          label={t("updates.automatic")}
          subtitle={t("updates.automatic-hint")}
          checked={status.automaticChecks}
          onChange={(enabled) =>
            void setAutomatic(enabled).catch(() => toasts.error({ title: t("updates.automatic-failed") }))
          }
          data-testid="about-update-automatic"
        />
      )}
    </section>
  );
}
