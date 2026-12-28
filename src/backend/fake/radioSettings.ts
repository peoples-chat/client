// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#486). The rules are those of core/crates/meshcore/src/settings.rs (docs/radio.md, "Checking the
// radio's settings"). White Noise has no radio.
// The fake's check of the paired radio's settings. It knows one country, Denmark, with the figures of
// src/features/radio/presets.json; every other country is one the list doesn't have, as Iceland is for the app.
import type { LegalView, RadioSettingsCheckView, RadioSettingsView, SuggestionView } from "../backend";

interface Band {
  band: string;
  fromKhz: number;
  toKhz: number;
  maxPowerDbm: number | null;
}

/** Denmark's legal bands and community preset, from presets.json. */
const denmark = {
  code: "DK",
  name: "Denmark",
  legal: [
    { band: "868.0–868.6 MHz", fromKhz: 868_000, toKhz: 868_600, maxPowerDbm: 13.97 },
    { band: "868.7–869.2 MHz", fromKhz: 868_700, toKhz: 869_200, maxPowerDbm: 13.97 },
    { band: "869.4–869.65 MHz", fromKhz: 869_400, toKhz: 869_650, maxPowerDbm: 26.98 },
    { band: "869.7–870 MHz", fromKhz: 869_700, toKhz: 870_000, maxPowerDbm: 6.98 },
    { band: "869.7–870 MHz", fromKhz: 869_700, toKhz: 870_000, maxPowerDbm: 13.97 },
  ] satisfies Band[],
  community: {
    name: "EU/UK (Narrow)",
    preset: { frequencyKhz: 869_618, bandwidthHz: 62_500, spreadingFactor: 8, codingRate: 8 },
    sourceTitle: "meshguide.dk: EU/UK Narrow, set radio 869.618,62.5,8,8",
    sourceUrl: "https://meshguide.dk",
  },
};

/** As `POWER_MARGIN_DB` and `DEFAULT_POWER_DBM` in settings.rs. */
const POWER_MARGIN_DB = 3;
const DEFAULT_POWER_DBM = 10;

type Preset = Omit<RadioSettingsView, "txPowerDbm">;

const same = (a: Preset, b: Preset) =>
  a.frequencyKhz === b.frequencyKhz && a.bandwidthHz === b.bandwidthHz && a.spreadingFactor === b.spreadingFactor && a.codingRate === b.codingRate;

/** The bands that hold the whole channel, the highest known maximum first. */
const holding = (preset: Preset) =>
  denmark.legal
    .filter((band) => band.fromKhz * 1000 <= preset.frequencyKhz * 1000 - preset.bandwidthHz / 2)
    .filter((band) => preset.frequencyKhz * 1000 + preset.bandwidthHz / 2 <= band.toKhz * 1000)
    .sort((a, b) => (b.maxPowerDbm ?? -Infinity) - (a.maxPowerDbm ?? -Infinity));

/** As `check_legal`. */
function legal(settings: RadioSettingsView): LegalView {
  const bands = holding(settings);
  const [highest] = bands;
  if (!highest) return { kind: "outsideBands" };
  const allows = bands.find((band) => band.maxPowerDbm !== null && settings.txPowerDbm <= band.maxPowerDbm);
  if (allows) return { kind: "inside", band: allows.band, maxPowerDbm: allows.maxPowerDbm };
  return { kind: "abovePower", band: highest.band, maxPowerDbm: highest.maxPowerDbm ?? 0 };
}

/** As `may_apply`: only Denmark's limits are known to the fake. */
export function mayApply(country: string | null, settings: RadioSettingsView): boolean {
  return country?.trim().toUpperCase() === denmark.code && legal(settings).kind === "inside";
}

/** As `check_settings`, for the radio's `current` settings and the presets of the contacts' radios. */
export function checkSettings(current: RadioSettingsView, country: string | null, contacts: Preset[]): RadioSettingsCheckView {
  const named = (preset: Preset) => (same(preset, denmark.community.preset) ? denmark.community.name : null);
  if (country?.trim().toUpperCase() !== denmark.code)
    return { current, currentName: named(current), country: null, legal: { kind: "unknown" }, suggestion: null };
  // As `consensus`: contacts on a preset outside every band are left out; at least half of two or more.
  const legalContacts = contacts.filter((preset) => holding(preset).length > 0);
  const counts = new Map<string, { preset: Preset; using: number }>();
  for (const preset of legalContacts) {
    const key = JSON.stringify(preset);
    counts.set(key, { preset, using: (counts.get(key)?.using ?? 0) + 1 });
  }
  const halves = legalContacts.length >= 2 ? [...counts.values()].filter(({ using }) => using * 2 >= legalContacts.length) : [];
  const preferred = [current, denmark.community.preset];
  const chosen =
    halves.length === 1 ? halves[0] : preferred.map((one) => halves.find(({ preset }) => same(preset, one))).find((one) => one);
  const preset: Preset = chosen?.preset ?? denmark.community.preset;
  const why: SuggestionView["why"] = chosen
    ? { kind: "contacts", using: chosen.using, withRadio: legalContacts.length }
    : {
        kind: "community",
        country: denmark.name,
        sourceTitle: denmark.community.sourceTitle,
        sourceUrl: denmark.community.sourceUrl,
        sourceSite: "meshguide.dk",
      };
  // As `suggested_power`: the radio's own, unless above the band's maximum.
  const max = holding(preset)[0]?.maxPowerDbm ?? null;
  let txPowerDbm = current.txPowerDbm;
  let power: SuggestionView["power"] = { kind: "kept" };
  if (max === null && txPowerDbm > DEFAULT_POWER_DBM) {
    txPowerDbm = DEFAULT_POWER_DBM;
    power = { kind: "default" };
  } else if (max !== null && txPowerDbm > max) {
    txPowerDbm = Math.min(txPowerDbm, Math.max(0, Math.floor(max - POWER_MARGIN_DB)));
    power = { kind: "belowLimit", maxPowerDbm: max };
  }
  return {
    current,
    currentName: named(current),
    country: { code: denmark.code, name: denmark.name },
    legal: legal(current),
    suggestion: {
      settings: { ...preset, txPowerDbm },
      presetName: named(preset),
      why,
      power,
      changes: !same(preset, current) || txPowerDbm !== current.txPowerDbm,
    },
  };
}
