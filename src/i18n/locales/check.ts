// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-ios/scripts/check-localization-catalog.py.
// The missing-key check: every text is in every language or listed as not being there, and means what the English does.
import type { Message } from "../translate";
import { anyName, placeholders } from "./convert";

type Texts = Readonly<Record<string, Message>>;
/** For a key: the languages that have no text for it. */
export type Missing = Readonly<Record<string, "all" | readonly string[]>>;

/** Text that is the same in every language: names, and placeholders without words. */
const sameEverywhere = new Set(["app.name"]);

/** For a key: the languages whose translation is spelled as the English is (White Noise's SHARED_SPELLINGS). */
export type Shared = Readonly<Record<string, readonly string[]>>;

const russian = ["one", "few", "many", "other"];

const formsOf = (message: Message): [string, string][] =>
  typeof message === "string" ? [["", message]] : Object.entries(message);

const named = (text: string) => [...new Set(placeholders(text))].sort().join(" ");

export const needsTranslation = (key: string, message: Message): boolean =>
  !sameEverywhere.has(key) && formsOf(message).some(([, text]) => /\p{L}/u.test(text.replace(/\{\w+\}/g, "")));

/** The list for `untranslated.ts`. */
export function missing(english: ReadonlyMap<string, Message>, locales: Readonly<Record<string, Texts>>): Missing {
  const result: Record<string, "all" | string[]> = {};
  const languages = Object.keys(locales);
  for (const [key, message] of english) {
    if (!needsTranslation(key, message)) continue;
    const without = languages.filter((language) => !Object.hasOwn(locales[language] as Texts, key));
    if (without.length > 0) result[key] = without.length === languages.length ? "all" : without;
  }
  return result;
}

/** Whether a translation shows a text with words that the English shows too. */
export function sameAsEnglish(key: string, source: Message, message: Message): boolean {
  const englishTexts = new Set(formsOf(source).map(([, text]) => text));
  return needsTranslation(key, source) && formsOf(message).some(([, text]) => englishTexts.has(text));
}

/** The list for `shared.ts`: the translations among `texts` spelled as the English. */
export function spelledAsEnglish(english: ReadonlyMap<string, Message>, texts: Readonly<Record<string, Texts>>): Shared {
  const result: Record<string, string[]> = {};
  for (const [key, source] of english) {
    const languages = Object.keys(texts).filter((language) => {
      const message = (texts[language] as Texts)[key];
      return message !== undefined && sameAsEnglish(key, source, message);
    });
    if (languages.length > 0) result[key] = languages;
  }
  return result;
}

/** What is wrong, one sentence each. */
export function problems(
  english: ReadonlyMap<string, Message>,
  locales: Readonly<Record<string, Texts>>,
  listed: Missing,
  shared: Shared,
): string[] {
  const found: string[] = [];
  const absent = missing(english, locales);
  for (const [key, languages] of Object.entries(absent)) {
    if (String(listed[key]) !== String(languages)) {
      found.push(`${key}: no text in ${languages}; translate it or list it in src/i18n/locales/untranslated.ts`);
    }
  }
  for (const key of Object.keys(listed)) {
    if (!Object.hasOwn(absent, key)) found.push(`${key}: take it out of src/i18n/locales/untranslated.ts`);
  }
  for (const [language, texts] of Object.entries(locales)) {
    for (const [key, message] of Object.entries(texts)) {
      const where = `${language} ${key}`;
      const source = english.get(key);
      if (source === undefined) {
        found.push(`${where}: no such key`);
        continue;
      }
      if (typeof message !== typeof source) found.push(`${where}: a plural in one language only`);
      const forms = formsOf(message);
      if (typeof message !== "string") {
        for (const category of language === "ru" ? russian : ["other"]) {
          if (!Object.hasOwn(message, category)) found.push(`${where}: no plural form "${category}"`);
        }
      }
      const expected = named(typeof source === "string" ? source : source.other);
      for (const [, text] of forms) {
        if (!text.trim()) found.push(`${where}: empty`);
        if (named(text) !== expected) found.push(`${where}: placeholders "${named(text)}" instead of "${expected}"`);
        if (anyName.test(text)) found.push(`${where}: names White Noise`);
      }
      const same = sameAsEnglish(key, source, message);
      const allowed = shared[key]?.includes(language) ?? false;
      if (same && !allowed) found.push(`${where}: still the English text`);
      if (allowed && !same) found.push(`${where}: take it out of src/i18n/locales/shared.ts`);
    }
  }
  for (const [key, languages] of Object.entries(shared)) {
    for (const language of languages) {
      const known = english.has(key) && Object.hasOwn(locales, language);
      const there = known && Object.hasOwn(locales[language] as Texts, key);
      if (!there) found.push(`${language} ${key}: take it out of src/i18n/locales/shared.ts`);
    }
  }
  return found;
}
