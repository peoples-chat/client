// SPDX-License-Identifier: AGPL-3.0-only
// The settings speak in sentence case, as the design does (INVENTORY 5), and not in White Noise's Title Case (#930).
import { describe, expect, it } from "vitest";
import { accountSettings } from "../../i18n/en/accountSettings";
import { devices } from "../../i18n/en/devices";
import { groupLifecycle } from "../../i18n/en/groupLifecycle";
import { lock } from "../../i18n/en/lock";
import { systemSettings } from "../../i18n/en/systemSettings";

/** Names, which keep their capitals wherever they are. */
const names = new Set(["Android", "Face", "Touch", "Optic", "ID", "Wi-Fi", "GIFs", "QR", "WebSocket", "GitHub", "Nostr", "Marmot", "MLS"]);

type Texts = Record<string, string | Record<string, string>>;
const texts = (namespace: string, catalogue: Texts) =>
  Object.entries(catalogue).flatMap(([key, value]) =>
    (typeof value === "string" ? [value] : Object.values(value)).map((text) => [`${namespace}.${key}`, text] as const),
  );

/** A label is a text that is not a sentence: no full stop at the end or inside. */
const isLabel = (text: string) => !/[.!]$/.test(text) && !/[.!] /.test(text);

/** The words after the first that start with a capital and go on in small letters, and are not names. A quoted label
 * starts with its own capital. */
const titleCased = (text: string) =>
  text
    .split(/\s+/)
    .slice(1)
    .filter((word) => !word.startsWith("“"))
    .map((word) => word.replace(/[?…:,”]/g, ""))
    // A name with a hyphen ("Wi-Fi") is a name as a whole.
    .filter((word) => !names.has(word))
    .flatMap((word) => word.split("-"))
    .filter((word) => /^[A-Z][a-z’']/.test(word) && !names.has(word) && !names.has(word.replace(/s$/, "")));

describe("the settings' labels", () => {
  const quarantined = Object.fromEntries(
    Object.entries(groupLifecycle).filter(([key]) => /quarantined|recovery/.test(key)),
  ) as Texts;
  const all = [
    ...texts("accountSettings", accountSettings as Texts),
    ...texts("systemSettings", systemSettings as Texts),
    ...texts("devices", devices as Texts),
    ...texts("lock", lock as Texts),
    ...texts("groupLifecycle", quarantined),
  ];

  it("are in sentence case", () => {
    const found = all.filter(([, text]) => isLabel(text) && titleCased(text).length > 0);
    expect(found).toEqual([]);
  });

  it("have numbers before small letters", () => {
    expect(all.filter(([, text]) => /^\d+ [A-Z][a-z]/.test(text))).toEqual([]);
  });
});
