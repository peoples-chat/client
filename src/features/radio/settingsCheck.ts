// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#487). White Noise has no radio. The words for the check of the paired radio's settings that
// core/crates/meshcore/src/settings.rs makes (#486, docs/radio.md, "Checking the radio's settings"), and what the screens
// keep of it on this device: the country chosen in place of the device's region, and the suggestion last seen per
// radio, so that a change of the contacts' consensus is told once, quietly, on This radio.
import { useSyncExternalStore } from "react";
import type {
  ApplyOutcomeView,
  LegalView,
  RadioSettingsCheckView,
  RadioSettingsView,
  SuggestionView,
} from "../../backend/backend";
import type { Translate } from "../../i18n";
import presets from "./presets.json";

type Preset = Pick<RadioSettingsView, "frequencyKhz" | "bandwidthHz" | "spreadingFactor" | "codingRate">;

/** "869.618 MHz, 62.5 kHz, SF8, CR 4/8", as the Radio settings write a preset that has no name. */
export const presetValues = (preset: Preset, t: Translate): string =>
  t("radio.preset-other", {
    frequency: String(preset.frequencyKhz / 1000),
    bandwidth: String(preset.bandwidthHz / 1000),
    spreadingFactor: String(preset.spreadingFactor),
    codingRate: String(preset.codingRate),
  });

/** A preset by the community's name where it has one ("EU/UK (Narrow)"), else by its values. */
export const presetLabel = (name: string | null | undefined, preset: Preset, t: Translate): string =>
  name ?? presetValues(preset, t);

/**
 * Power in dBm with at most two decimals, rounded down so that a limit is never shown above itself ("13.97", "22"). With a
 * point, as the frequencies and the bands' names are written beside it.
 */
export const dbm = (value: number): string => String(Math.floor(value * 100 + 1e-9) / 100);

/** The settings are outside the country's legal limits: always shown, and first. */
export const isIllegal = (legal: LegalView): boolean => legal.kind === "outsideBands" || legal.kind === "abovePower";

/** Whether the check has anything to offer: a suggestion that differs from the radio, or settings outside the law. */
export const needsOffer = (check: RadioSettingsCheckView): boolean =>
  isIllegal(check.legal) || check.suggestion?.changes === true;

/** The country's name in the app's language, from its ISO 3166-1 code; the code where the system has no name. */
export function countryName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/**
 * The device's region from its language settings ("da-DK", "en-DK"): the first that names one, else the region the
 * first language is most likely spoken in. Never a location.
 */
export function deviceRegion(languages: readonly string[]): string | null {
  for (const tag of languages) {
    try {
      const region = new Intl.Locale(tag).region;
      if (region && /^[A-Z]{2}$/.test(region)) return region;
    } catch {
      // Not a language tag: the next one.
    }
  }
  const [first] = languages;
  if (!first) return null;
  try {
    const region = new Intl.Locale(first).maximize().region;
    return region && /^[A-Z]{2}$/.test(region) ? region : null;
  } catch {
    return null;
  }
}

/** The countries the app's list of radio settings has, by their codes (presets.json). */
export const listedCountries: readonly string[] = presets.countries.map(({ code }) => code);

/** Why the suggestion: "8 of your 9 contacts with a radio use EU/UK (Narrow).", or the country's community. */
export function whyText(suggestion: SuggestionView, country: string, t: Translate): string {
  const { why } = suggestion;
  if (why.kind === "contacts") {
    return t("radio.settings-why-contacts", {
      using: String(why.using),
      withRadio: String(why.withRadio),
      preset: presetLabel(suggestion.presetName, suggestion.settings, t),
    });
  }
  return t("radio.settings-why-community", { country, site: why.sourceSite ?? why.sourceTitle });
}

/** What the suggestion does with the transmit power, which is never a contact's or a community's. */
export function powerText(suggestion: SuggestionView, t: Translate): string {
  const power = dbm(suggestion.settings.txPowerDbm);
  switch (suggestion.power.kind) {
    case "kept":
      return t("radio.settings-power-kept");
    case "belowLimit":
      return t("radio.settings-power-below", { power, max: dbm(suggestion.power.maxPowerDbm ?? 0) });
    case "default":
      return t("radio.settings-power-default", { power });
  }
}

/** The plain line for settings outside the country's limits; null inside them, or where they aren't known. */
export function legalText(check: RadioSettingsCheckView, country: string, t: Translate): string | null {
  const { legal, current } = check;
  if (legal.kind === "outsideBands") {
    return t("radio.settings-outside-bands", { country, frequency: String(current.frequencyKhz / 1000) });
  }
  if (legal.kind === "abovePower") {
    return t("radio.settings-above-power", {
      country,
      power: dbm(current.txPowerDbm),
      max: dbm(legal.maxPowerDbm ?? 0),
      band: legal.band,
    });
  }
  return null;
}

export interface SettingsRow {
  text: string;
  /** `illegal`: outside the law; `differs`: a suggestion differs; `fine`: nothing to do. */
  state: "illegal" | "differs" | "fine";
}

/** The Settings row on This radio: "EU/UK (Narrow), as most of your contacts", "Differs from most of your contacts". */
export function settingsRow(check: RadioSettingsCheckView, country: string | null, t: Translate): SettingsRow {
  const current = presetLabel(check.currentName, check.current, t);
  if (isIllegal(check.legal)) {
    return { state: "illegal", text: t("radio.settings-not-allowed-short", { country: country ?? "" }) };
  }
  const { suggestion } = check;
  if (!check.country || !suggestion) {
    if (!check.country && country) return { state: "fine", text: t("radio.settings-no-list", { preset: current, country }) };
    return { state: "fine", text: t("radio.settings-nothing-to-compare", { preset: current }) };
  }
  const contacts = suggestion.why.kind === "contacts";
  if (suggestion.changes) {
    return {
      state: "differs",
      text: contacts
        ? t("radio.settings-differs-contacts")
        : t("radio.settings-differs-community", { country: country ?? "" }),
    };
  }
  return {
    state: "fine",
    text: contacts
      ? t("radio.settings-as-contacts", { preset: current })
      : t("radio.settings-as-community", { preset: current, country: country ?? "" }),
  };
}

/** What a failed apply says: what happened, and that nothing changed. Null when it was applied. */
export function outcomeText(outcome: ApplyOutcomeView, country: string, t: Translate): string | null {
  switch (outcome.kind) {
    case "applied":
      return null;
    case "notAllowed":
      return t("radio.settings-not-allowed", { country });
    case "noRadio":
      return t("radio.settings-no-radio");
    case "notTaken":
      return t("radio.settings-not-taken", { values: presetValues(outcome.readBack, t) });
    case "failed":
      switch (outcome.problem) {
        case "refused":
          return t("radio.settings-failed-refused");
        case "noAnswer":
          return t("radio.settings-failed-no-answer");
        case "linkLost":
          return t("radio.settings-failed-link-lost");
      }
  }
}

/** A suggestion's preset, to tell whether the contacts moved since it was seen. Power is the radio's, so it is left out. */
export const suggestionKey = (suggestion: SuggestionView): string => {
  const { frequencyKhz, bandwidthHz, spreadingFactor, codingRate } = suggestion.settings;
  return `${suggestion.why.kind}:${frequencyKhz}/${bandwidthHz}/${spreadingFactor}/${codingRate}`;
};

/**
 * Whether This radio tells, once and quietly, that the contacts moved: the contacts' consensus now differs from the radio,
 * and from what was seen of it last (`seen`). Never before anything was seen: a radio paired before this check came.
 */
export function contactsMoved(check: RadioSettingsCheckView, seen: string | null): boolean {
  const { suggestion } = check;
  if (!suggestion || suggestion.why.kind !== "contacts" || !suggestion.changes) return false;
  return seen !== null && seen !== suggestionKey(suggestion);
}

// What is kept on this device.

function storage(): Storage | undefined {
  try {
    return localStorage;
  } catch {
    return undefined;
  }
}

const countryKey = "peoples.radio.country";
const seenKey = "peoples.radio.settings-seen";
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The country the person chose in place of the device's region, or null to follow the region. */
export const chosenCountry = (): string | null => storage()?.getItem(countryKey) ?? null;

export function chooseCountry(code: string | null): void {
  if (code === null) storage()?.removeItem(countryKey);
  else storage()?.setItem(countryKey, code.toUpperCase());
  notify();
}

function seenAll(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(storage()?.getItem(seenKey) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** The suggestion last seen for the radio with this public key. */
export const seenSuggestion = (publicKey: string): string | null => seenAll()[publicKey] ?? null;

export function markSeen(publicKey: string, suggestion: SuggestionView | null | undefined): void {
  if (!suggestion) return;
  const key = suggestionKey(suggestion);
  const all = seenAll();
  if (all[publicKey] === key) return;
  storage()?.setItem(seenKey, JSON.stringify({ ...all, [publicKey]: key }));
  notify();
}

export interface RadioCountry {
  /** The country checked against: the chosen one, else the device's region. */
  code: string | null;
  /** The person chose it. */
  chosen: boolean;
  /** The device's region. */
  device: string | null;
}

const languages = (): readonly string[] =>
  typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];

let last: RadioCountry | null = null;
function snapshot(): RadioCountry {
  const chosen = chosenCountry();
  const device = deviceRegion(languages());
  const next = { code: chosen ?? device, chosen: chosen !== null, device };
  if (last && last.code === next.code && last.chosen === next.chosen && last.device === next.device) return last;
  last = next;
  return next;
}

/** The country the radio's settings are checked for, kept up to date. */
export const useRadioCountry = (): RadioCountry => useSyncExternalStore(subscribe, snapshot);

/** The suggestion last seen for this radio, kept up to date. */
export const useSeenSuggestion = (publicKey: string): string | null =>
  useSyncExternalStore(subscribe, () => seenSuggestion(publicKey));

// The check found after pairing, for the Radio page to offer once pairing took the person back there.

let offer: { scopeId: string; check: RadioSettingsCheckView } | null = null;

export function offerAfterPairing(next: { scopeId: string; check: RadioSettingsCheckView } | null): void {
  offer = next;
  notify();
}

export const usePairingOffer = () => useSyncExternalStore(subscribe, () => offer);
