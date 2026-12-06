// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Settings/AppearanceSettingsView.swift, with the chat colour
// and the text size of whitenoise-android/app/src/main/java/dev/ipf/whitenoise/android/ui/settings/AppearanceScreen.kt.
// Layout: m-appearance.
import { useState } from "react";
import { chatColours, textSizes, useChatColour, useTextSize } from "../../../app/theme/appearance";
import { type Theme, themeNames, themes, useTheme } from "../../../app/theme/theme";
import {
  type LanguageChoice,
  languageChoices,
  languageNames,
  setLanguage,
  useLanguage,
  useT,
} from "../../../i18n";
import { ListRow, RadioGroup, SectionHeading, Sheet } from "../../../ui";
import { usePhoneSystem } from "../../lock/phoneSystem";

export function AppearancePage() {
  const t = useT();
  const { theme, setTheme } = useTheme();
  const { chatColour, setChatColour } = useChatColour();
  const { textSize, setTextSize } = useTextSize();
  const { choice } = useLanguage();
  const phone = usePhoneSystem() !== null;
  const [choosing, setChoosing] = useState(false);

  const themeName = (value: Theme) =>
    value === "system" ? t(phone ? "theme.same-as-phone" : "theme.same-as-computer") : t(themeNames[value]);
  const languageName = (language: LanguageChoice) =>
    language === "system" ? t("accountSettings.language-system") : languageNames[language];

  return (
    <>
      <SectionHeading>{t("accountSettings.theme")}</SectionHeading>
      <RadioGroup
        label={t("accountSettings.theme")}
        value={theme}
        options={themes.map((value) => ({ value, label: themeName(value) }))}
        onChange={setTheme}
        data-testid="theme"
      />
      <p className="settings-hint">{t("accountSettings.theme-hint")}</p>

      <SectionHeading>{t("accountSettings.chat-colour")}</SectionHeading>
      <div className="appearance-swatches" role="group" aria-label={t("accountSettings.chat-colour")} data-testid="chat-colour">
        {chatColours.map((colour) => (
          <button
            key={colour}
            type="button"
            className="appearance-swatch"
            aria-label={t(`accountSettings.chat-colour-${colour}`)}
            aria-pressed={colour === chatColour}
            data-testid={`chat-colour-${colour}`}
            onClick={() => setChatColour(colour)}
          >
            <span className={`appearance-swatch-dot appearance-swatch-${colour}`} />
          </button>
        ))}
      </div>

      <SectionHeading>{t("accountSettings.text-size")}</SectionHeading>
      <label className="appearance-text-size">
        <span className="ui-visually-hidden">{t("accountSettings.text-size")}</span>
        <span aria-hidden="true" className="appearance-text-size-small">
          A
        </span>
        <input
          type="range"
          min={textSizes[0]}
          max={textSizes[textSizes.length - 1]}
          step={1}
          value={textSize}
          aria-valuetext={t(`accountSettings.text-size-${textSize}`)}
          data-testid="text-size"
          onChange={(event) => {
            const next = textSizes.find((size) => size === event.target.valueAsNumber);
            if (next) setTextSize(next);
          }}
        />
        <span aria-hidden="true" className="appearance-text-size-large">
          A
        </span>
      </label>
      <p className="settings-hint">{t("accountSettings.text-size-hint")}</p>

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
