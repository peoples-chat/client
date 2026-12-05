// SPDX-License-Identifier: AGPL-3.0-only
// The translation layer. No text on a screen is a literal: components take `useT()`, other code `t`.
import { currentLanguage } from "./language";
import type { Translate } from "./translate";

export {
  currentLanguage,
  type Language,
  type LanguageChoice,
  languageChoices,
  languageNames,
  setLanguage,
  useLanguage,
  useT,
} from "./language";
export type { Message, MessageKey, Translate, Translation, Values } from "./translate";
export { presentError, type UserFacingError, userFacingError } from "./userFacingError";

/** The text for `key` in the language in use now, with each `{name}` replaced by that value. */
export const t: Translate = (key, values) => currentLanguage().t(key, values);
