// SPDX-License-Identifier: AGPL-3.0-only
// Writes the languages' files, `untranslated.ts` and `shared.ts` from White Noise's catalogue:
//   node src/i18n/locales/run-import.ts <whitenoise-ios>/Shared/Localizable.xcstrings
// Texts the catalogue does not have stay as they are, so translations of our own strings survive. The files of our own
// languages (`ownLanguages`, which White Noise does not have) are neither written nor deleted.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { englishMessages, type Message } from "../translate";
import { missing, type Shared, sameAsEnglish, spelledAsEnglish } from "./check";
import { type Catalogue, convert } from "./convert";
import { locales, ownLanguages } from "./index";
import { shared as sharedNow } from "./shared";

type Texts = Record<string, Message>;

const header = "// SPDX-License-Identifier: AGPL-3.0-only\n";
const line = (key: string, value: unknown) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)},\n`;

const fromCatalogue = (catalogue: Catalogue, english: ReadonlyMap<string, Message>, languages: string[]) =>
  Object.fromEntries(languages.map((language) => [language, convert(catalogue, english, language)]));

/** The languages' texts after an import; those of `own` stay as they are. */
export function merge(
  catalogue: Catalogue,
  english: ReadonlyMap<string, Message>,
  existing: Readonly<Record<string, Texts>>,
  own: readonly string[] = [],
): Record<string, Texts> {
  const imported = fromCatalogue(
    catalogue,
    english,
    Object.keys(existing).filter((language) => !own.includes(language)),
  );
  return Object.fromEntries(
    Object.entries(existing).map(([language, texts]) => {
      if (own.includes(language)) return [language, texts];
      const all: Texts = { ...texts, ...imported[language] };
      const kept = [...english.keys()].filter((key) => Object.hasOwn(all, key));
      return [language, Object.fromEntries(kept.map((key) => [key, all[key] as Message]))];
    }),
  );
}

/**
 * The translations spelled as the English that may stay so: the catalogue's own, which White Noise's check passed
 * (its SHARED_NAMES and SHARED_WORDS), and those listed before by hand that still are.
 */
export function sharing(
  catalogue: Catalogue,
  english: ReadonlyMap<string, Message>,
  texts: Readonly<Record<string, Texts>>,
  previous: Shared,
): Shared {
  const fromWhiteNoise = spelledAsEnglish(english, fromCatalogue(catalogue, english, Object.keys(texts)));
  const result: Record<string, string[]> = {};
  for (const [key, source] of english) {
    const languages = Object.keys(texts).filter((language) => {
      const message = texts[language]?.[key];
      const listed = fromWhiteNoise[key]?.includes(language) || previous[key]?.includes(language);
      return listed === true && message !== undefined && sameAsEnglish(key, source, message);
    });
    if (languages.length > 0) result[key] = languages;
  }
  return result;
}

/** Each file's name and content. The lists count the languages of `own` too, but their files are not written. */
export function files(
  english: ReadonlyMap<string, Message>,
  texts: Readonly<Record<string, Texts>>,
  shared: Shared = {},
  own: readonly string[] = [],
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [language, messages] of Object.entries(texts)) {
    if (own.includes(language)) continue;
    const name = language.replace("-", "");
    result[`${language}.ts`] =
      `${header}// Translated from White Noise: whitenoise-ios/Shared/Localizable.xcstrings.\n` +
      "// Written by import.ts.\n" +
      'import type { Translation } from "../translate";\n\n' +
      `export const ${name}: Translation = {\n${Object.entries(messages).map(([key, message]) => line(key, message)).join("")}};\n`;
  }
  result["untranslated.ts"] =
    `${header}// The texts that are shown in English, and in which languages. Written by import.ts; a new key goes in by hand.\n` +
    'import type { Missing } from "./check";\n\n' +
    `export const untranslated: Missing = {\n${Object.entries(missing(english, texts)).map(([key, languages]) => line(key, languages)).join("")}};\n`;
  result["shared.ts"] =
    `${header}// The translations spelled as the English is, and in which languages: White Noise's own, which its\n` +
    "// check-localization-catalog.py allows (SHARED_NAMES, SHARED_WORDS). Written by import.ts; ours go in by hand.\n" +
    'import type { Shared } from "./check";\n\n' +
    `export const shared: Shared = {\n${Object.entries(shared).map(([key, languages]) => line(key, languages)).join("")}};\n`;
  return result;
}

/** Imports the catalogue at `path` into the files in `folder`; says how many texts some language lacks. */
export function run(path: string, folder: string): string {
  const catalogue = JSON.parse(readFileSync(path, "utf8")) as Catalogue;
  const texts = merge(catalogue, englishMessages, locales as Record<string, Texts>, ownLanguages);
  const shared = sharing(catalogue, englishMessages, texts, sharedNow);
  for (const [name, content] of Object.entries(files(englishMessages, texts, shared, ownLanguages))) {
    writeFileSync(join(folder, name), content);
  }
  return `${Object.keys(missing(englishMessages, texts)).length} of ${englishMessages.size} texts are not in every language`;
}
