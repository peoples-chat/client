// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/L10n.swift.
// From a key to the text of one language. No state: `language.ts` has the language in use.
import { en } from "./en";

type Namespaces = typeof en;

/** `"chats.empty"`: the file in `en/`, a dot and the key in it. */
export type MessageKey = {
  [Name in keyof Namespaces & string]: `${Name}.${keyof Namespaces[Name] & string}`;
}[keyof Namespaces & string];

/** Text that depends on the value `count`, by the plural categories of the language. */
export type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Message = string | PluralMessage;

/** Another language's text. A key it lacks shows in English. */
export type Translation = Partial<Record<MessageKey, Message>>;

export type Values = Record<string, string | number>;
export type Translate = (key: MessageKey, values?: Values) => string;

const english = new Map<string, Message>(
  Object.entries(en).flatMap(([name, messages]) =>
    Object.entries(messages as Record<string, Message>).map(([key, message]) => [`${name}.${key}`, message] as const),
  ),
);

/** The English text by key, for checks of a language's file. */
export const englishMessages: ReadonlyMap<string, Message> = english;

/** Every key. */
export const messageKeys = [...english.keys()] as MessageKey[];

/** The texts of `translation`, with plurals and numbers as `locale` writes them. */
export function translator(locale: string, translation: Translation = {}): Translate {
  const number = new Intl.NumberFormat(locale);
  const plural = new Intl.PluralRules(locale);
  const englishPlural = new Intl.PluralRules("en");
  return (key, values = {}) => {
    const translated = translation[key];
    const message = translated ?? english.get(key) ?? key;
    const count = values.count;
    const rules = translated === undefined ? englishPlural : plural;
    const text =
      typeof message === "string"
        ? message
        : ((typeof count === "number" ? message[rules.select(count)] : undefined) ?? message.other);
    return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      const value = Object.hasOwn(values, name) ? values[name] : undefined;
      return typeof value === "number" ? number.format(value) : (value ?? placeholder);
    });
  };
}
