// SPDX-License-Identifier: AGPL-3.0-only
// The words of the radio settings check, what is kept of it on this device, and the sheet's progress while the radio is
// being set (#487). New for peoples.chat: White Noise has no radio.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApplyOutcomeView, RadioSettingsCheckView, SuggestionView } from "../../backend/backend";
import { BackendProvider } from "../../backend/context";
import { createFakeBackend, ok } from "../../backend/fake";
import { setLanguage, t } from "../../i18n";
import { RadioSettingsSheet } from "./RadioSettingsCheck";
import {
  chooseCountry,
  contactsMoved,
  countryName,
  dbm,
  deviceRegion,
  legalText,
  listedCountries,
  markSeen,
  needsOffer,
  outcomeText,
  powerText,
  seenSuggestion,
  settingsRow,
  suggestionKey,
  whyText,
} from "./settingsCheck";

const narrow = { frequencyKhz: 869_618, bandwidthHz: 62_500, spreadingFactor: 8, codingRate: 8, txPowerDbm: 22 };
const far = { frequencyKhz: 869_525, bandwidthHz: 250_000, spreadingFactor: 11, codingRate: 5, txPowerDbm: 22 };

const fromContacts = (changes = true): SuggestionView => ({
  settings: narrow,
  presetName: "EU/UK (Narrow)",
  why: { kind: "contacts", using: 8, withRadio: 9 },
  power: { kind: "kept" },
  changes,
});

const check = (over: Partial<RadioSettingsCheckView> = {}): RadioSettingsCheckView => ({
  current: far,
  currentName: null,
  country: { code: "DK", name: "Denmark" },
  legal: { kind: "inside", band: "869.4–869.65 MHz", maxPowerDbm: 26.98 },
  suggestion: fromContacts(),
  ...over,
});

beforeEach(() => {
  setLanguage("en");
  localStorage.clear();
});
afterEach(cleanup);

describe("the words", () => {
  it("say why: the contacts' count, or the country's community and its site", () => {
    expect(whyText(fromContacts(), "Denmark", t)).toBe("8 of your 9 contacts with a radio use EU/UK (Narrow).");
    const community: SuggestionView = {
      ...fromContacts(),
      presetName: null,
      why: { kind: "community", country: "Denmark", sourceTitle: "meshguide.dk: …", sourceUrl: null, sourceSite: "meshguide.dk" },
    };
    expect(whyText(community, "Denmark", t)).toBe("It’s the preset of the community in Denmark (meshguide.dk).");
  });

  it("say what happens to the power, which is never a contact's", () => {
    expect(powerText(fromContacts(), t)).toBe("The transmit power stays as it is.");
    const lowered: SuggestionView = {
      ...fromContacts(),
      settings: { ...narrow, txPowerDbm: 10 },
      power: { kind: "belowLimit", maxPowerDbm: 13.97 },
    };
    expect(powerText(lowered, t)).toBe("The transmit power goes down to 10 dBm, below the 13.97 dBm allowed.");
    const defaulted: SuggestionView = { ...lowered, power: { kind: "default" } };
    expect(powerText(defaulted, t)).toBe("The transmit power goes down to 10 dBm, as the limit for this band isn’t known.");
    // Never shown above the limit.
    expect(dbm(13.979)).toBe("13.97");
    expect(dbm(22)).toBe("22");
  });

  it("put settings outside the law plainly, and say nothing inside it", () => {
    expect(legalText(check(), "Denmark", t)).toBeNull();
    const above = check({ legal: { kind: "abovePower", band: "869.7–870 MHz", maxPowerDbm: 13.97 } });
    expect(legalText(above, "Denmark", t)).toBe(
      "Not allowed in Denmark: 22 dBm is more than the 13.97 dBm allowed in 869.7–870 MHz.",
    );
    const outside = check({ current: { ...far, frequencyKhz: 915_000 }, legal: { kind: "outsideBands" } });
    expect(legalText(outside, "Denmark", t)).toBe(
      "Not allowed in Denmark: 915 MHz is outside the bands a radio like this may use there.",
    );
    expect(needsOffer(outside)).toBe(true);
  });

  it("give This radio's row for every case", () => {
    expect(settingsRow(check({ legal: { kind: "outsideBands" } }), "Denmark", t)).toEqual({
      state: "illegal",
      text: "Not allowed in Denmark",
    });
    expect(settingsRow(check(), "Denmark", t)).toEqual({ state: "differs", text: "Differs from most of your contacts" });
    const same = check({ current: narrow, currentName: "EU/UK (Narrow)", suggestion: fromContacts(false) });
    expect(settingsRow(same, "Denmark", t)).toEqual({ state: "fine", text: "EU/UK (Narrow), as most of your contacts" });
    expect(needsOffer(same)).toBe(false);
    const community = check({
      suggestion: { ...fromContacts(), why: { kind: "community", country: "Denmark", sourceTitle: "x", sourceUrl: null, sourceSite: null } },
    });
    expect(settingsRow(community, "Denmark", t).text).toBe("Differs from the community preset in Denmark");
    const unlisted = check({ country: null, legal: { kind: "unknown" }, suggestion: null });
    expect(settingsRow(unlisted, "Iceland", t).text).toBe(
      "869.525 MHz, 250 kHz, SF11, CR 4/5. The app has no settings list for Iceland, so nothing is checked.",
    );
    expect(settingsRow(unlisted, null, t).text).toBe("869.525 MHz, 250 kHz, SF11, CR 4/5. Nothing to compare it with.");
  });

  it("say what went wrong when applying, and that nothing changed", () => {
    const cases: [ApplyOutcomeView, string | null][] = [
      [{ kind: "applied", settings: narrow }, null],
      [{ kind: "failed", problem: "refused" }, "The radio refused the new settings. Nothing changed."],
      [{ kind: "failed", problem: "noAnswer" }, "The radio didn’t answer. Nothing changed."],
      [{ kind: "failed", problem: "linkLost" }, "The connection to the radio was lost. Nothing changed."],
      [{ kind: "notAllowed" }, "These settings aren’t allowed in Denmark. Nothing was sent to the radio."],
      [{ kind: "noRadio" }, "The radio isn’t connected. Nothing was sent to it."],
      [
        { kind: "notTaken", readBack: far },
        "The radio answered, but it still reports its own settings: 869.525 MHz, 250 kHz, SF11, CR 4/5. Nothing changed.",
      ],
    ];
    for (const [outcome, text] of cases) expect(outcomeText(outcome, "Denmark", t)).toBe(text);
  });
});

describe("the country", () => {
  it("comes from the device's region, never a location", () => {
    expect(deviceRegion(["da-DK", "en-US"])).toBe("DK");
    expect(deviceRegion(["en", "de-AT"])).toBe("AT");
    expect(deviceRegion(["da"])).toBe("DK");
    expect(deviceRegion([])).toBeNull();
    expect(countryName("DK", "en")).toBe("Denmark");
    expect(countryName("DK", "da")).toBe("Danmark");
    expect(listedCountries).toContain("DK");
  });
});

describe("a move of the contacts", () => {
  it("is told only after something was seen, and once", () => {
    const moved = check({ current: narrow, suggestion: { ...fromContacts(), settings: far } });
    expect(contactsMoved(moved, null)).toBe(false);
    const before = suggestionKey(fromContacts());
    expect(contactsMoved(moved, before)).toBe(true);
    markSeen("ab", moved.suggestion);
    expect(contactsMoved(moved, seenSuggestion("ab"))).toBe(false);
    // The community's preset is no move of the contacts.
    const community = check({
      suggestion: { ...fromContacts(), why: { kind: "community", country: "Denmark", sourceTitle: "x", sourceUrl: null, sourceSite: null } },
    });
    expect(contactsMoved(community, before)).toBe(false);
  });
});

describe("the sheet", () => {
  it("shows progress while the radio is set, and nothing can close it meanwhile", async () => {
    chooseCountry("DK");
    const backend = createFakeBackend();
    let answer: (outcome: ApplyOutcomeView) => void = () => {};
    backend.commands.applyRadioSettings = () =>
      new Promise((resolve) => {
        answer = (outcome) => resolve(ok(outcome));
      });
    render(
      <BackendProvider backend={backend}>
        <RadioSettingsSheet scopeId="1" radio={{ publicKey: "ab" }} check={check()} onClose={() => {}} />
      </BackendProvider>,
    );
    fireEvent.click(screen.getByTestId("radio-settings-use"));
    expect(await screen.findByTestId("radio-settings-applying")).toHaveProperty("textContent", "Setting the radio…");
    expect(screen.getByTestId("radio-settings-keep")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("sheet-close")).toHaveProperty("disabled", true);
    answer({ kind: "applied", settings: narrow });
    expect((await screen.findByTestId("radio-settings-read-back")).textContent).toContain("869.618 MHz, 62.5 kHz, SF8, CR 4/8");
    expect(screen.queryByTestId("radio-settings-applying")).toBeNull();
    chooseCountry(null);
  });
});
