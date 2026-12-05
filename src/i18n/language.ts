// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/AppLanguage.swift.
// The language in use: the user's choice, or the system's. It is a preference of this device.
import { useSyncExternalStore } from "react";
import { locales } from "./locales";
import { type Translate, type Translation, translator } from "./translate";

/** The languages, each by its own name. */
export const languageNames = {
  en: "English",
  da: "Dansk",
  de: "Deutsch",
  es: "Español",
  fi: "Suomi",
  fr: "Français",
  it: "Italiano",
  pt: "Português",
  ru: "Русский",
  tr: "Türkçe",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
} as const;

export type Language = keyof typeof languageNames;
export type LanguageChoice = Language | "system";
export type Translations = Partial<Record<Language, Translation>>;

/** The languages the app has text in. English is the text itself. */
export const translations: Translations = { en: {}, ...locales };

export const storageKey = "appearance.language";

/** A stored choice; anything unknown is the system's language. */
export function resolvedChoice(stored: string | null): LanguageChoice {
  return stored !== null && Object.hasOwn(languageNames, stored) ? (stored as Language) : "system";
}

/**
 * The first of `preferences` that is one of `available`, and the locale to write numbers in: the preference itself, which
 * also names a region. English when there is none.
 */
export function matchLanguage(
  preferences: readonly string[],
  available: readonly Language[],
): { language: Language; locale: string } {
  for (const preference of preferences) {
    const wanted = maximized(preference);
    const language = available.find((candidate) => {
      const offered = maximized(candidate);
      // The script tells the two kinds of Chinese apart: `zh-TW` is `zh-Hant-TW`.
      return wanted !== undefined && offered?.language === wanted.language && offered.script === wanted.script;
    });
    if (language) return { language, locale: preference };
  }
  return { language: "en", locale: "en" };
}

function maximized(tag: string): Intl.Locale | undefined {
  try {
    return new Intl.Locale(tag).maximize();
  } catch {
    return undefined;
  }
}

interface State {
  choice: LanguageChoice;
  language: Language;
  locale: string;
  t: Translate;
}

const listeners = new Set<() => void>();
let state = stateFor(readChoice());

function stateFor(choice: LanguageChoice): State {
  const available = Object.keys(translations) as Language[];
  const { language, locale } = matchLanguage(choice === "system" ? navigator.languages : [choice], available);
  document.documentElement.lang = language;
  return { choice, language, locale, t: translator(locale, translations[language]) };
}

function readChoice(): LanguageChoice {
  try {
    return resolvedChoice(localStorage.getItem(storageKey));
  } catch {
    // No storage: the choice lasts until the app closes.
    return "system";
  }
}

function update(choice: LanguageChoice) {
  state = stateFor(choice);
  for (const listener of [...listeners]) listener();
}

export function setLanguage(choice: LanguageChoice) {
  try {
    localStorage.setItem(storageKey, choice);
  } catch {
    // As in readChoice.
  }
  update(choice);
}

window.addEventListener("languagechange", () => {
  if (state.choice === "system") update("system");
});

/** What a language picker offers: the system's language, and the languages the app has text in. */
export function languageChoices(): LanguageChoice[] {
  return ["system", ...(Object.keys(languageNames) as Language[]).filter((language) => translations[language])];
}

export const currentLanguage = (): Readonly<State> => state;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The text for a key, in components: they show again when the language changes. */
export function useT(): Translate {
  return useSyncExternalStore(subscribe, () => state.t);
}

/** The language in use and the choice behind it. */
export function useLanguage(): Readonly<State> {
  return useSyncExternalStore(subscribe, currentLanguage);
}
