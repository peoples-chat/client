// Issue #172: Pair a radio and Settings → Radio say that the app leaves the radio's settings alone,
// but adds the contacts' radios to its contact list.
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { RadioStatus } from "../core/types";
import { PairRadio } from "./PairRadio";
import { RadioSettings } from "./RadioSettings";

const state = vi.hoisted(() => ({ radio: {} as RadioStatus }));

vi.mock("../core", () => ({ core: {}, CoreError: class extends Error {} }));
vi.mock("../navigation/Navigator", () => ({ useNavigation: () => ({ back() {}, push() {} }) }));
vi.mock("../state", () => ({ useAppState: () => ({ radio: state.radio, chats: [] }) }));

const NO_RADIO: RadioStatus = { paired: null, canPair: true, forced: false };
const OTHER_PRESET: RadioStatus = {
  ...NO_RADIO,
  paired: {
    name: "Test radio",
    publicKey: "00".repeat(32),
    connection: "connected",
    port: "/dev/cu.usbmodem1101",
    preset: { frequencyKhz: 915_000, bandwidthHz: 250_000, spreadingFactor: 10, codingRate: 5, expected: false },
  },
};

/** The screen's text with `radio` as the core's radio status. */
function text(screen: ComponentType, radio: RadioStatus): string {
  state.radio = radio;
  return renderToStaticMarkup(createElement(screen))
    .replace(/<[^>]*>/g, " ")
    .replaceAll("&#x27;", "'")
    .replace(/\s+/g, " ");
}

const SENTENCE =
  "The app never changes your radio's settings (frequency, preset, power or firmware). " +
  "It does add your contacts' radios to the radio's contact list.";

describe("issue #172: what the app changes on a radio", () => {
  it("is said on Pair a radio", () => {
    const screen = text(PairRadio, NO_RADIO);
    expect(screen).toContain(SENTENCE);
    expect(screen).not.toContain("only reads");
  });

  it("is said on Settings → Radio, with and without a paired radio", () => {
    expect(text(RadioSettings, NO_RADIO)).toContain(SENTENCE);
    expect(text(RadioSettings, OTHER_PRESET)).toContain(SENTENCE);
  });
});
