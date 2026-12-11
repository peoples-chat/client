// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/AppSelfUpdateDialog.kt
// (AppSelfUpdateContent: Confirming, Downloading, Verified and Error; formatApkSize). The download is the back end's and
// cannot be cancelled (docs/updates.md), so the progress dialog is hidden instead; the band keeps showing it.
import { formattedLimit } from "../conversation/attach/admission";
import { useT } from "../../i18n";
import { AlertDialog, Button } from "../../ui";
import { downloadShare } from "./rules";
import { useUpdatesContext } from "./UpdatesProvider";
import "./updates.css";

export function UpdateDialog() {
  const t = useT();
  const { status, dialogOpen, closeDialog, download, restart } = useUpdatesContext();
  if (!dialogOpen || status === null) return null;
  const { phase } = status;
  const size = (bytes: number) => formattedLimit(bytes);

  switch (phase.type) {
    case "available":
      return (
        <AlertDialog
          title={t("updates.confirm-title")}
          message={t("updates.confirm-message", { version: phase.version })}
          onClose={closeDialog}
          data-testid="update-dialog"
        >
          {phase.notes && (
            <div className="update-notes" data-testid="update-notes">
              <p className="update-notes-title">{t("updates.notes")}</p>
              <p>{phase.notes}</p>
            </div>
          )}
          <Button size="standard" data-autofocus data-testid="update-download" onClick={() => void download()}>
            {t("updates.download")}
          </Button>
          <Button size="standard" emphasis="secondary" data-testid="update-cancel" onClick={closeDialog}>
            {t("ui.cancel")}
          </Button>
        </AlertDialog>
      );
    case "downloading": {
      const share = downloadShare(phase);
      return (
        <AlertDialog
          title={t("updates.downloading")}
          message={
            phase.total !== null && phase.total > 0
              ? t("updates.progress", { downloaded: size(phase.downloaded), total: size(phase.total) })
              : t("updates.progress-unknown", { downloaded: size(phase.downloaded) })
          }
          onClose={closeDialog}
          data-testid="update-dialog"
        >
          <progress
            className="update-progress"
            aria-label={t("updates.downloading")}
            value={share ?? undefined}
            max={1}
            data-testid="update-progress"
          />
          <Button size="standard" emphasis="secondary" data-autofocus data-testid="update-hide" onClick={closeDialog}>
            {t("updates.hide")}
          </Button>
        </AlertDialog>
      );
    }
    case "ready":
      return (
        <AlertDialog
          title={t("updates.ready-title")}
          message={t("updates.ready-message", { version: phase.version })}
          onClose={closeDialog}
          data-testid="update-dialog"
        >
          <Button size="standard" data-autofocus data-testid="update-restart" onClick={() => void restart()}>
            {t("updates.restart-now")}
          </Button>
          <Button size="standard" emphasis="secondary" data-testid="update-cancel" onClick={closeDialog}>
            {t("ui.cancel")}
          </Button>
        </AlertDialog>
      );
    case "failed":
      // A failed check is told in About, where "Check now" is.
      if (phase.stage === "check" || phase.version === null) return null;
      return (
        <AlertDialog
          title={t("updates.error-title")}
          message={t(phase.stage === "install" ? "updates.install-failed" : "updates.download-failed")}
          onClose={closeDialog}
          data-testid="update-dialog"
        >
          <Button size="standard" data-autofocus data-testid="update-retry" onClick={() => void download()}>
            {t("ui.retry")}
          </Button>
          <Button size="standard" emphasis="secondary" data-testid="update-cancel" onClick={closeDialog}>
            {t("ui.cancel")}
          </Button>
        </AlertDialog>
      );
    default:
      // Nothing to agree to: a check, nothing newer, or no updater.
      return null;
  }
}
