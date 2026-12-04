// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: Shared/L10n.swift and Shared/AppLanguage.swift.
import { act, cleanup, render, screen } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentLanguage, languageChoices, languageNames, setLanguage, t, useT } from ".";
import { matchLanguage, resolvedChoice, storageKey, translations } from "./language";
import { type Message, messageKeys, translator } from "./translate";

const german = { "chats.title": "Unterhaltungen", "settings.version": "Fassung {version}, MDK {mdkVersion}" };

const imported = translations.de;

function system(...languages: string[]) {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(languages);
  act(() => {
    window.dispatchEvent(new Event("languagechange"));
  });
}

beforeEach(() => {
  translations.de = german;
  system("en-US");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  act(() => setLanguage("system"));
  localStorage.clear();
  translations.de = imported;
});

/** A key with `message` as its German text. */
const inLanguage = (locale: string, message: Message) => translator(locale, { "chats.title": message });

describe("a text", () => {
  it("has its values filled in", () => {
    expect(t("settings.version", { version: "1", mdkVersion: "2" })).toBe("Version 1, MDK 2");
  });

  it("keeps a placeholder that has no value, whatever its name", () => {
    expect(t("settings.version", { version: "1" })).toBe("Version 1, MDK {mdkVersion}");
    expect(inLanguage("en", "{constructor}")("chats.title")).toBe("{constructor}");
  });

  it("does not fill in what a value says", () => {
    expect(t("settings.version", { version: "{mdkVersion}", mdkVersion: "$&" })).toBe("Version {mdkVersion}, MDK $&");
  });

  it("is English where the language has none", () => {
    const translate = translator("de", german);
    expect(translate("chats.title")).toBe("Unterhaltungen");
    expect(translate("calls.title")).toBe("Calls");
  });

  it("writes numbers as its language does, and leaves text alone", () => {
    expect(inLanguage("de", "{count} von {id}")("chats.title", { count: 1234567, id: "1234567" })).toBe(
      "1.234.567 von 1234567",
    );
  });
});

describe("a plural", () => {
  it("follows the language's categories", () => {
    const russian = inLanguage("ru", { one: "{count} чат", few: "{count} чата", many: "{count} чатов", other: "{count} чата" });
    expect([1, 2, 5, 11, 21].map((count) => russian("chats.title", { count }))).toEqual([
      "1 чат",
      "2 чата",
      "5 чатов",
      "11 чатов",
      "21 чат",
    ]);
  });

  it("falls back to the other form", () => {
    const translate = inLanguage("en", { other: "{count} chats" });
    expect(translate("chats.title", { count: 1 })).toBe("1 chats");
    expect(translate("chats.title")).toBe("{count} chats");
  });
});

describe("the English text", () => {
  it("has a file for each feature, named as its namespace", () => {
    const files = readdirSync("src/i18n/en").filter((file) => file !== "index.ts");
    const index = readFileSync("src/i18n/en/index.ts", "utf8");
    for (const file of files) {
      const name = file.replace(".ts", "");
      expect(readFileSync(`src/i18n/en/${file}`, "utf8")).toContain(`export const ${name} = {`);
      expect(index).toContain(`\n  ${name},`);
    }
  });

  it("has no empty text and no White Noise", () => {
    for (const key of messageKeys) {
      expect(t(key), key).not.toBe("");
      expect(t(key), key).not.toMatch(/white ?noise|this mac/i);
    }
    expect(new Set(messageKeys).size).toBe(messageKeys.length);
  });
});

describe("the language", () => {
  it.each([
    [["de-AT", "en"], "de", "de-AT"],
    [["nb", "de"], "de", "de"],
    [["da", "de"], "da", "da"],
    [["da-DK"], "da", "da-DK"],
    [["nb-NO"], "en", "en"],
    [["zh-TW"], "zh-Hant", "zh-TW"],
    [["zh-CN"], "zh-Hans", "zh-CN"],
    [["pt-BR"], "pt", "pt-BR"],
    [["not a language", "fi"], "fi", "fi"],
    [[], "en", "en"],
  ])("for %j is %s, with the numbers of %s", (preferences, language, locale) => {
    const all = Object.keys(languageNames) as (keyof typeof languageNames)[];
    expect(matchLanguage(preferences, all)).toEqual({ language, locale });
  });

  it("is English for a language the app has no text in", () => {
    expect(matchLanguage(["fi"], ["en", "de"])).toEqual({ language: "en", locale: "en" });
  });

  it.each([[null], [""], ["xx"], ["toString"], ["system"]])("stored as %j is the system's", (stored) => {
    expect(resolvedChoice(stored)).toBe("system");
  });

  it("can be chosen, and is remembered", () => {
    act(() => setLanguage("de"));
    expect(t("chats.title")).toBe("Unterhaltungen");
    expect(localStorage.getItem(storageKey)).toBe("de");
    expect(document.documentElement.lang).toBe("de");
    expect(currentLanguage()).toMatchObject({ choice: "de", language: "de" });
  });

  it("is the remembered one when the app starts", async () => {
    localStorage.setItem(storageKey, "de");
    vi.resetModules();
    expect((await import("./language")).currentLanguage().choice).toBe("de");
  });

  it("follows the system until one is chosen", () => {
    system("de-CH");
    expect(t("chats.title")).toBe("Unterhaltungen");
    expect(currentLanguage().locale).toBe("de-CH");
    act(() => setLanguage("en"));
    system("de-CH");
    expect(t("chats.title")).toBe("Chats");
  });

  it("is Danish, with Danish dates, when the system's is Danish", () => {
    system("da-DK", "en-US");
    expect(currentLanguage()).toMatchObject({ choice: "system", language: "da", locale: "da-DK" });
    expect(document.documentElement.lang).toBe("da");
    expect(t("settings.title")).toBe("Indstillinger");
    const date = new Intl.DateTimeFormat(currentLanguage().locale, { dateStyle: "long", timeZone: "UTC" });
    expect(date.format(Date.UTC(2026, 11, 4))).toBe("4. december 2026");
  });

  it("can be chosen as Danish", () => {
    act(() => setLanguage("da"));
    expect(t("settings.title")).toBe("Indstillinger");
    expect(localStorage.getItem(storageKey)).toBe("da");
    expect(currentLanguage()).toMatchObject({ choice: "da", language: "da", locale: "da" });
  });

  it("lasts until the app closes when nothing can be stored", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    act(() => setLanguage("de"));
    expect(t("chats.title")).toBe("Unterhaltungen");
  });

  it("is offered when the app has text in it, after the system's", () => {
    expect(languageChoices()).toEqual(["system", ...Object.keys(languageNames)]);
  });

  it("changes what is on the screen, and keeps the screen", () => {
    const Title = () => <h1>{useT()("chats.title")}</h1>;
    render(<Title />);
    const heading = screen.getByRole("heading");
    act(() => setLanguage("de"));
    expect(heading.isConnected).toBe(true);
    expect(heading.textContent).toBe("Unterhaltungen");
  });
});
