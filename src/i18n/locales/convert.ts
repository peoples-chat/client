// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-ios/Shared/Localizable.xcstrings (the format) and
// whitenoise-ios/scripts/check-localization-catalog.py (format specifiers and substitutions).
// From a string catalogue to our messages. A catalogue's key is its English text; ours match when the text is the same,
// whatever the placeholders are called, the apostrophes look like, or the app's name is.
import type { Message, PluralMessage } from "../translate";

interface Unit {
  state?: string;
  value?: string;
}
type Plural = Record<string, { stringUnit?: Unit }>;
interface Localization {
  stringUnit?: Unit;
  variations?: { plural?: Plural };
  substitutions?: Record<string, { argNum?: number; variations?: { plural?: Plural } }>;
}
export interface Catalogue {
  strings: Record<string, { localizations?: Record<string, Localization> }>;
}

const specifier =
  /%(?:(\d+)\$)?(?:(arg)|#@(\w+)@|[-+#0]*\d*(?:\.\d+)?(?:hh|h|ll|l|q|z|t|j|L)?[@dDiuUxXoOfFeEgGcCsSpaA]|(%))/g;
const placeholder = /\{(\w+)\}/g;
const categories = ["zero", "one", "two", "few", "many", "other"] as const;

export const placeholders = (text: string): string[] => [...text.matchAll(placeholder)].map((match) => match[1] as string);

const other = (message: Message) => (typeof message === "string" ? message : message.other);
/** White Noise's name as a text writes it: "White Noise", or "White-Noise" in a compound ("White-Noise-Team"). */
const theirName = /White[ -]Noise/g;
/** Any spelling of White Noise's name, also as one word; none may stay in a text. */
export const anyName = /white[\s-]?noise/i;
const ourName = (text: string) => text.replaceAll(theirName, "peoples.chat");

/** What two texts that mean the same have in common. */
const outline = (text: string) => ourName(text).replaceAll("’", "'").replaceAll(placeholder, "\0");
const keyOutline = (key: string) => outline(key.replaceAll(specifier, (all) => (all === "%%" ? "%" : "\0")));

/** The positions of a text's arguments, in the order they stand. */
function positions(text: string): number[] {
  let implicit = 0;
  return [...text.matchAll(specifier)]
    .filter(([, , , token, literal]) => token === undefined && literal === undefined)
    .map(([, position]) => (position === undefined ? ++implicit : Number(position)));
}

/** `value` with our placeholders, or nothing when it has an argument ours does not. */
function fill(value: string, names: Map<number, string>, argument?: number): string | undefined {
  let implicit = 0;
  let complete = true;
  const text = value.replaceAll(specifier, (_all, position?: string, _arg?: string, _token?: string, literal?: string) => {
    if (literal !== undefined) return "%";
    const name = names.get(position === undefined ? (argument ?? ++implicit) : Number(position));
    if (name === undefined) complete = false;
    return `{${name}}`;
  });
  return complete ? text : undefined;
}

/**
 * In our name. A compound ("White-Noise-Team") takes ours as it is ("peoples.chat-Team"); a name with an ending on it
 * ("White Noisen", "White Noise’un") is another word in ours: no text.
 */
function renamed(text: string): string | undefined {
  if (/White[ -]Noise['’]?\p{L}/u.test(text)) return undefined;
  const result = ourName(text);
  return anyName.test(result) ? undefined : result;
}

function translated(unit: Unit | undefined): string | undefined {
  return unit?.state === "translated" && unit.value?.trim() ? unit.value : undefined;
}

function forms(plural: Plural, text: (value: string) => string | undefined): PluralMessage | undefined {
  const result: Partial<Record<(typeof categories)[number], string>> = {};
  for (const category of categories) {
    const form = plural[category];
    if (!form) continue;
    const value = translated(form.stringUnit);
    const filled = value === undefined ? undefined : text(value);
    const own = filled === undefined ? undefined : renamed(filled);
    if (own === undefined) return undefined;
    result[category] = own;
  }
  return result.other === undefined ? undefined : { ...result, other: result.other };
}

function message(localization: Localization, names: Map<number, string>): Message | undefined {
  const direct = localization.variations?.plural;
  if (direct) return forms(direct, (value) => fill(value, names));
  const shell = translated(localization.stringUnit);
  if (shell === undefined) return undefined;
  const substitutions = Object.entries(localization.substitutions ?? {});
  if (substitutions.length === 0) {
    const text = fill(shell, names);
    return text === undefined ? undefined : renamed(text);
  }
  // One message has one plural here: two counted nouns in one sentence need two messages.
  const [name, substitution] = substitutions[0] as (typeof substitutions)[number];
  const plural = substitution.variations?.plural;
  const argument = substitution.argNum;
  if (substitutions.length > 1 || !plural || argument === undefined) return undefined;
  const token = new RegExp(`%(?:\\d+\\$)?#@${name}@`);
  const [before, after, ...more] = shell.split(token);
  if (before === undefined || after === undefined || more.length > 0) return undefined;
  // The rest of the sentence is filled in as one text, so that its arguments are counted across the plural.
  const rest = fill(`${before}\0${after}`, names);
  return rest === undefined
    ? undefined
    : forms(plural, (value) => {
        const form = fill(value, names, argument);
        return form === undefined ? undefined : rest.replace("\0", () => form);
      });
}

/** The messages of `english` in `language`, where the catalogue has them with the same placeholders and plurals. */
export function convert(
  catalogue: Catalogue,
  english: ReadonlyMap<string, Message>,
  language: string,
): Record<string, Message> {
  const keys = new Map<string, string>();
  for (const [key, entry] of Object.entries(catalogue.strings)) {
    // Newer English wording stands under "en"; the key is the older one.
    const en = entry.localizations?.en;
    const shown = en?.substitutions || en?.variations ? undefined : translated(en?.stringUnit);
    if (shown !== undefined && !keys.has(keyOutline(shown))) keys.set(keyOutline(shown), key);
  }
  for (const key of Object.keys(catalogue.strings)) keys.set(keyOutline(key), key);

  const result: Record<string, Message> = {};
  for (const [ours, text] of english) {
    const key = keys.get(outline(other(text)));
    const localization = key === undefined ? undefined : catalogue.strings[key]?.localizations?.[language];
    if (key === undefined || !localization) continue;
    const names = placeholders(other(text));
    const named = new Map(positions(key).map((position, index) => [position, names[index] as string]));
    const found = message(localization, named);
    if (found !== undefined && typeof found === typeof text) result[ours] = found;
  }
  return result;
}
