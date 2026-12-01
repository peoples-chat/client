// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNProfilePrivacyNote.swift
import { useState } from "react";
import { useT } from "../../i18n";
import { Icon, InfoCard, Sheet } from "../../ui";

/** That a profile is public, with more about it on request. */
export function PrivacyNote() {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <InfoCard icon="eye">
        <p>{t("onboarding.privacy-public")}</p>
        <p>{t("onboarding.privacy-share")}</p>
        <button type="button" className="link-button" data-testid="learn-more" onClick={() => setOpen(true)}>
          {t("onboarding.learn-more")}
        </button>
      </InfoCard>
      {open && (
        <Sheet title={t("onboarding.privacy-title")} onClose={() => setOpen(false)} data-testid="privacy">
          <div className="privacy-details">
            <Icon name="eye" size={48} />
            <p>{t("onboarding.privacy-anyone")}</p>
            <p className="muted">{t("onboarding.privacy-stays")}</p>
          </div>
        </Sheet>
      )}
    </>
  );
}
