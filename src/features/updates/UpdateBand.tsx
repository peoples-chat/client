// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/updates/AppUpdateUi.kt
// (AppUpdateIconButton: shown on every screen while a newer version is there; app_update_available_title) and the
// "Restart now" of docs/updates-plan.md 10.3. Looks: the design's full-width call banner (m-group-chat, d-group).
import { useT } from "../../i18n";
import { Button, Icon } from "../../ui";
import { bandOf } from "./rules";
import { useUpdatesContext } from "./UpdatesProvider";
import "./updates.css";

export function UpdateBand() {
  const t = useT();
  const { status, openDialog, download, restart } = useUpdatesContext();
  const phase = status?.phase;
  const band = phase ? bandOf(phase) : null;
  if (!phase || band === null || !("version" in phase) || phase.version === null) {
    return <div aria-live="polite" />;
  }
  const content = {
    available: { title: t("updates.available-title"), detail: t("updates.row-available", { version: phase.version }) },
    downloading: { title: t("updates.downloading"), detail: t("updates.row-downloading", { version: phase.version }) },
    ready: { title: t("updates.ready-title"), detail: t("updates.band-ready", { version: phase.version }) },
    failed: { title: t("updates.error-title"), detail: t(phase.type === "failed" && phase.stage === "install" ? "updates.install-failed" : "updates.download-failed") },
  }[band];
  return (
    <div aria-live="polite" className="offline">
      <div className="update-band" data-testid="update-band" data-band={band}>
        <Icon name={band === "ready" ? "tick" : band === "failed" ? "info" : "download"} size={20} />
        <div className="update-band-text">
          <p className="update-band-title">{content.title}</p>
          <p className="update-band-detail">{content.detail}</p>
        </div>
        {band === "ready" ? (
          <Button size="compact" data-testid="update-band-restart" onClick={() => void restart()}>
            {t("updates.restart-now")}
          </Button>
        ) : band === "failed" ? (
          <Button size="compact" emphasis="secondary" data-testid="update-band-retry" onClick={() => void download()}>
            {t("ui.retry")}
          </Button>
        ) : (
          <Button size="compact" emphasis="secondary" data-testid="update-band-open" onClick={openDialog}>
            {t(band === "available" ? "updates.update" : "updates.show")}
          </Button>
        )}
      </div>
    </div>
  );
}
