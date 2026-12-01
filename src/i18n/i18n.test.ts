// SPDX-License-Identifier: AGPL-3.0-only
import { expect, it } from "vitest";
import { t } from ".";

it("fills in the values of a message", () => {
  expect(t("settings.version", { version: "1", mdkVersion: "2" })).toBe("Version 1, MDK 2");
});

it("keeps a placeholder that has no value", () => {
  expect(t("settings.version", { version: "1" })).toBe("Version 1, MDK {mdkVersion}");
});
