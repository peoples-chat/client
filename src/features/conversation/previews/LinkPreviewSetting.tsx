// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-mac/whitenoise-mac/Views/Settings/PrivacySecuritySettingsView.swift
// (LinkPreviewSettingsSection: next to the other switches that fetch from servers somebody else picked, with a footer that
// says what it gives away)
// The "Show Link Previews" switch on the privacy page.
import { useBackend } from "../../../backend/context";
import { useT } from "../../../i18n";
import { SwitchRow } from "../../../ui";
import { setLinkPreviewsEnabled, useLinkPreviewSettings } from "./settings";

export function LinkPreviewSetting() {
  const t = useT();
  const { commands } = useBackend();
  const { enabled, saving, error } = useLinkPreviewSettings();
  return (
    <>
      <SwitchRow
        icon="link"
        label={t("linkPreviews.show")}
        subtitle={t("linkPreviews.explanation")}
        checked={enabled === true}
        disabled={enabled === null || saving}
        data-testid="link-previews"
        onChange={(on) => void setLinkPreviewsEnabled(commands, on)}
      />
      {error && (
        <p className="ui-field-error" role="alert" data-testid="link-previews-error">
          {t("linkPreviews.could-not-save")}
        </p>
      )}
    </>
  );
}
