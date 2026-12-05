// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AppearanceSettingsView.swift. Layout: m-appearance
import { useState } from "react";
import { themeNames, themes, useTheme } from "../../../app/theme/theme";
import {
  type LanguageChoice,
  languageChoices,
  languageNames,
  setLanguage,
  useLanguage,
  useT,
} from "../../../i18n";
import { ListRow, RadioGroup, SectionHeading, Sheet } from "../../../ui";
import { densities, useDensity } from "./density";

export function AppearancePage() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const { density, setDensity } = useDensity();
  const { choice } = useLanguage();
  const [choosing, setChoosing] = useState(false);

  const languageName = (language: LanguageChoice) =>
    language === "system" ? t("accountSettings.language-system") : languageNames[language];

  return (
    <>
      <SectionHeading>{t("accountSettings.theme")}</SectionHeading>
      <RadioGroup
        label={t("accountSettings.theme")}
        value={theme}
        options={themes.map((value) => ({ value, label: t(themeNames[value]) }))}
        onChange={setTheme}
        data-testid="theme"
      />
      <p className="settings-hint">{t("accountSettings.theme-hint")}</p>

      <SectionHeading>{t("accountSettings.density")}</SectionHeading>
      <RadioGroup
        label={t("accountSettings.density")}
        value={density}
        options={densities.map((value) => ({ value, label: t(`accountSettings.${value}`) }))}
        onChange={setDensity}
        data-testid="density"
      />
      <p className="settings-hint">{t("accountSettings.density-hint")}</p>

      <SectionHeading>{t("accountSettings.language")}</SectionHeading>
      <ListRow
        icon="globe"
        label={t("accountSettings.app-language")}
        value={languageName(choice)}
        chevron
        data-testid="language"
        onClick={() => setChoosing(true)}
      />
      <p className="settings-hint">{t("accountSettings.language-hint")}</p>
      {choosing && (
        <Sheet title={t("accountSettings.app-language")} onClose={() => setChoosing(false)} data-testid="languages">
          <RadioGroup
            label={t("accountSettings.app-language")}
            value={choice}
            options={languageChoices().map((value) => ({ value, label: languageName(value) }))}
            onChange={setLanguage}
          />
        </Sheet>
      )}
    </>
  );
}
