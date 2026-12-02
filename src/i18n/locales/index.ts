// SPDX-License-Identifier: AGPL-3.0-only
// Every language but English.
import type { Language } from "../language";
import type { Translation } from "../translate";
import { de } from "./de";
import { es } from "./es";
import { fi } from "./fi";
import { fr } from "./fr";
import { it } from "./it";
import { pt } from "./pt";
import { ru } from "./ru";
import { tr } from "./tr";
import { zhHans } from "./zh-Hans";
import { zhHant } from "./zh-Hant";

export const locales: Record<Exclude<Language, "en">, Translation> = {
  de,
  es,
  fi,
  fr,
  it,
  pt,
  ru,
  tr,
  "zh-Hans": zhHans,
  "zh-Hant": zhHant,
};
