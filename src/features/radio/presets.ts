// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#476). White Noise has no radio.
// The starting list of radio settings by country (presets.json, docs/radio-presets.md): its shape, and the check of a
// preset against a country's legal limits. Nothing here reads or writes a radio.

/** Where a value comes from. `checked` is the day someone read the source, `null` when nobody did. */
export interface PresetSource {
  title: string;
  /** The link to the regulator's or community's page. */
  url: string | null;
  /** A file in this repository that states the value, when that is all there is. */
  repository?: string | null;
  /** The document's version, edition or date, as the document states it. */
  version?: string;
  /** `YYYY-MM-DD`. */
  checked: string | null;
}

/** One band a country allows for this kind of radio. Unknown values are `null`, never guessed. */
export interface LegalBand {
  band: string;
  fromKhz: number;
  toKhz: number;
  /** The most a radio may transmit with, in mW as the source states it. */
  maxPowerMw?: number | null;
  /** The same in dBm, rounded down to a hundredth so it never exceeds the limit, and whether it is ERP or EIRP. */
  maxPowerDbm: number | null;
  powerBasis: "erp" | "eirp" | null;
  /** The duty cycle limit; 100 where the source says there is no requirement. */
  dutyCyclePercent: number | null;
  /** `true` where the source allows listen-before-talk (with AFA) instead of the duty cycle. */
  listenBeforeTalk: boolean | null;
  /** The access rule in the source's words. */
  access?: string | null;
  source: PresetSource;
  /** The national regulation that adopts the band, where one was read. */
  adoption?: PresetSource | null;
  /** The national regulation's duty cycle where it differs from the source's: a conflict, flagged on the country. */
  nationalDutyCyclePercent?: number;
}

/**
 * The LoRa settings a community recommends. There is no transmit power here, and there must never be: power is always
 * the country's legal default, never a contact's or a community's figure (#476).
 */
export interface CommunityPreset {
  mesh: "meshcore" | "meshtastic";
  name: string;
  frequencyKhz: number;
  bandwidthHz: number;
  spreadingFactor: number;
  /** The coding rate's denominator: 5 to 8 for 4/5 to 4/8, as in a radio record (docs/radio-format-v0.md). */
  codingRate: number;
  /** Whether the preset falls outside the country's legal bands; `null` when the country has no legal entry. */
  outsideLegal: boolean | null;
  source: PresetSource;
}

/** Meshtastic is a separate network: its region code and preset are listed alongside, never mixed with MeshCore's. */
export interface MeshtasticPreset extends CommunityPreset {
  mesh: "meshtastic";
  regionCode: string;
}

/**
 * Meshtastic's region for a country: its code, band and default preset by name. A separate network, listed for the
 * record. It carries no transmit power, and its preset's settings and frequency are not in the sources.
 */
export interface MeshtasticRegion {
  regionCode: string;
  fromKhz: number;
  toKhz: number;
  dutyCyclePercent: number | null;
  defaultPreset: string;
  note: string;
  source: PresetSource;
}

export interface CountryPresets {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
  confidence: "high" | "medium" | "low" | "unverified";
  /** `YYYY-MM-DD`, the day the entry was last checked against its sources; `null` only with `unverified`. */
  checked: string | null;
  legal: LegalBand[];
  /** The MeshCore community's preset, or `null` where none could be found. */
  community: (CommunityPreset & { mesh: "meshcore" }) | null;
  meshtastic: MeshtasticPreset | null;
  /** Meshtastic's region for the country, or `null` where the sources name none. */
  meshtasticRegion?: MeshtasticRegion | null;
  /** Conflicts between sources and whatever else a reader must know before using the entry. */
  flags?: string[];
}

export interface PresetList {
  version: 1;
  /** `incomplete` until every entry is researched; the app must not suggest settings from an incomplete list. */
  status: "incomplete" | "researched";
  note: string;
  countries: CountryPresets[];
}

export type LegalVerdict =
  /** The whole channel lies inside one legal band. */
  | { verdict: "inside"; band: LegalBand }
  /** No single legal band holds the whole channel. */
  | { verdict: "outside"; lowKhz: number; highKhz: number }
  /** The country has no legal entry to check against. */
  | { verdict: "unknown" };

/**
 * Checks a preset against a country's legal bands. The channel is the centre frequency plus and minus half the
 * bandwidth, and all of it has to lie inside one band: a channel that straddles a band's edge is outside.
 */
export function checkPreset(
  legal: readonly LegalBand[],
  preset: Pick<CommunityPreset, "frequencyKhz" | "bandwidthHz">,
): LegalVerdict {
  if (legal.length === 0) return { verdict: "unknown" };
  const half = preset.bandwidthHz / 2000;
  const lowKhz = preset.frequencyKhz - half;
  const highKhz = preset.frequencyKhz + half;
  const band = legal.find((b) => lowKhz >= b.fromKhz && highKhz <= b.toKhz);
  return band ? { verdict: "inside", band } : { verdict: "outside", lowKhz, highKhz };
}
