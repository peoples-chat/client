// SPDX-License-Identifier: AGPL-3.0-only
// New for peoples.chat (#476). White Noise has no radio.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkPreset, type CommunityPreset, type LegalBand, type PresetList, type PresetSource } from "./presets";

const list = JSON.parse(readFileSync("src/features/radio/presets.json", "utf8")) as PresetList;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const band = (fromKhz: number, toKhz: number): LegalBand => ({
  band: `${fromKhz}–${toKhz} kHz`,
  fromKhz,
  toKhz,
  maxPowerDbm: null,
  powerBasis: null,
  dutyCyclePercent: null,
  listenBeforeTalk: null,
  source: { title: "test", url: null, checked: null },
});

describe("checkPreset", () => {
  const legal = [band(868_000, 868_600), band(869_400, 869_650)];

  it("accepts a channel that lies wholly inside one band", () => {
    expect(checkPreset(legal, { frequencyKhz: 869_618, bandwidthHz: 62_500 })).toEqual({
      verdict: "inside",
      band: legal[1],
    });
  });

  it("accepts a channel that touches the band's edges exactly", () => {
    expect(checkPreset(legal, { frequencyKhz: 869_525, bandwidthHz: 250_000 }).verdict).toBe("inside");
  });

  it("rejects a channel whose upper half crosses the band's edge", () => {
    expect(checkPreset(legal, { frequencyKhz: 869_618, bandwidthHz: 125_000 })).toEqual({
      verdict: "outside",
      lowKhz: 869_555.5,
      highKhz: 869_680.5,
    });
  });

  it("rejects a channel whose lower half crosses the band's edge", () => {
    expect(checkPreset(legal, { frequencyKhz: 869_420, bandwidthHz: 62_500 }).verdict).toBe("outside");
  });

  it("rejects a channel between two bands, and one wider than any band", () => {
    expect(checkPreset(legal, { frequencyKhz: 869_000, bandwidthHz: 62_500 }).verdict).toBe("outside");
    expect(checkPreset(legal, { frequencyKhz: 869_525, bandwidthHz: 500_000 }).verdict).toBe("outside");
  });

  it("does not judge a country without a legal entry", () => {
    expect(checkPreset([], { frequencyKhz: 869_618, bandwidthHz: 62_500 })).toEqual({ verdict: "unknown" });
  });
});

describe("presets.json", () => {
  const presets = list.countries.flatMap((country) =>
    [country.community, country.meshtastic]
      .filter((preset): preset is NonNullable<typeof preset> => preset !== null)
      .map((preset): [string, CommunityPreset, LegalBand[]] => [
        `${country.code} ${preset.mesh} ${preset.name}`,
        preset,
        country.legal,
      ]),
  );

  it("has presets to check", () => {
    expect(list.version).toBe(1);
    expect(presets.length).toBeGreaterThan(0);
  });

  // The acceptance criterion: every community preset is checked against its country's legal limits, and the file's
  // own flag says what the check finds.
  it.each(presets)("%s: outsideLegal says what the check against the legal bands finds", (_, preset, legal) => {
    const { verdict } = checkPreset(legal, preset);
    expect(preset.outsideLegal).toBe(verdict === "unknown" ? null : verdict === "outside");
  });

  it.each(presets)("%s: has LoRa settings a radio can take, and no transmit power", (_, preset) => {
    expect(preset.bandwidthHz).toBeGreaterThan(0);
    expect(preset.spreadingFactor).toBeGreaterThanOrEqual(5);
    expect(preset.spreadingFactor).toBeLessThanOrEqual(12);
    expect(preset.codingRate).toBeGreaterThanOrEqual(5);
    expect(preset.codingRate).toBeLessThanOrEqual(8);
    // Power is always the legal default, never a community's figure.
    expect(Object.keys(preset).filter((key) => /power|dbm/i.test(key))).toEqual([]);
  });

  it("keeps the networks apart: MeshCore under community, Meshtastic under meshtastic", () => {
    for (const country of list.countries) {
      if (country.community) expect(country.community.mesh).toBe("meshcore");
      if (country.meshtastic) expect(country.meshtastic.mesh).toBe("meshtastic");
    }
  });

  it("has one entry per country, with sane legal bands", () => {
    const codes = list.countries.map((country) => country.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const country of list.countries) {
      expect(country.code).toMatch(/^[A-Z]{2}$/);
      for (const legal of country.legal) {
        expect(legal.fromKhz).toBeLessThan(legal.toKhz);
        expect(legal.maxPowerDbm === null).toBe(legal.powerBasis === null);
      }
    }
  });

  it("names a source for every value, and a date for everything that was checked", () => {
    const sourced = (source: PresetSource) => {
      expect(source.title).not.toBe("");
      expect(source.url ?? source.repository ?? null).not.toBeNull();
      if (source.url !== null) expect(source.url).toMatch(/^https:\/\//);
      if (source.checked !== null) expect(source.checked).toMatch(DAY);
    };
    for (const country of list.countries) {
      const sources = [
        ...country.legal.map((legal) => legal.source),
        ...(country.community ? [country.community.source] : []),
        ...(country.meshtastic ? [country.meshtastic.source] : []),
      ];
      sources.forEach(sourced);
      if (country.checked === null) expect(country.confidence).toBe("unverified");
      else expect(country.checked).toMatch(DAY);
      // An entry is only as checked as its sources: any confidence above "unverified" needs every source dated.
      if (country.confidence !== "unverified") {
        expect(sources.every((source) => source.url !== null && source.checked !== null)).toBe(true);
      }
    }
  });

  it("links, versions and dates every legal source, national adoption and Meshtastic region", () => {
    for (const country of list.countries) {
      const sources = [
        ...country.legal.flatMap((legal) => [legal.source, ...(legal.adoption ? [legal.adoption] : [])]),
        ...(country.meshtasticRegion ? [country.meshtasticRegion.source] : []),
      ];
      for (const source of sources) {
        expect(source.url).toMatch(/^https:\/\//);
        expect(source.version ?? "").not.toBe("");
        expect(source.checked).toMatch(DAY);
      }
    }
  });

  it("states a power in mW and dBm that agree, and never rounds the dBm above the limit", () => {
    for (const legal of list.countries.flatMap((country) => country.legal)) {
      if (legal.maxPowerMw == null) continue;
      const exact = 10 * Math.log10(legal.maxPowerMw);
      expect(legal.maxPowerDbm).toBeLessThanOrEqual(exact);
      expect(legal.maxPowerDbm).toBeCloseTo(exact, 1);
    }
  });

  it("says so in a flag where a country has no MeshCore community preset", () => {
    const without = list.countries.filter((country) => country.community === null);
    expect(without.map((country) => country.code)).toEqual(expect.arrayContaining(["SE", "NO", "FI"]));
    for (const country of without) {
      expect(country.flags?.some((flag) => flag.startsWith("No community preset for MeshCore could be found"))).toBe(
        true,
      );
    }
  });

  it("keeps the conflicts between sources as flags", () => {
    const flags = (code: string) => list.countries.find((country) => country.code === code)?.flags?.join("\n") ?? "";
    expect(flags("DK")).toMatch(/BEK 501\/2026.*10 %.*h1\.9 says 1 %/);
    expect(flags("DK")).toMatch(/27 dBm EIRP/);
    expect(flags("DK")).toMatch(/firmware default/);
    expect(flags("DK")).toMatch(/upper edge/);
    expect(flags("DK")).toMatch(/Edition of October 2026.*Edition of October 2025/);
    expect(flags("NL")).toMatch(/Two settings are in use/);
    const dk = list.countries.find((country) => country.code === "DK");
    const band = dk?.legal.find((legal) => legal.nationalDutyCyclePercent !== undefined);
    expect([band?.dutyCyclePercent, band?.nationalDutyCyclePercent]).toEqual([1, 10]);
  });

  it("lists Meshtastic's regions apart, inside no preset, and with no transmit power", () => {
    for (const country of list.countries) {
      const region = country.meshtasticRegion;
      if (!region) continue;
      expect(region.regionCode).toMatch(/^[A-Z0-9_]+$/);
      expect(region.fromKhz).toBeLessThan(region.toKhz);
      expect(region.note).toMatch(/separate network/);
      expect(Object.keys(region).filter((key) => /power|dbm/i.test(key))).toEqual([]);
    }
  });

  it("starts with Europe: Denmark, the Nordics, Germany, the Netherlands, the United Kingdom", () => {
    expect(list.countries.slice(0, 7).map((country) => country.code)).toEqual(["DK", "SE", "NO", "FI", "DE", "NL", "GB"]);
  });

  it("is researched only when no entry is unverified", () => {
    const unverified = list.countries.some((country) => country.confidence === "unverified");
    expect(list.status).toBe(unverified ? "incomplete" : "researched");
  });
});
