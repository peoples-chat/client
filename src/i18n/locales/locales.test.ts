// SPDX-License-Identifier: AGPL-3.0-only
// After White Noise: whitenoise-ios/scripts/check-localization-catalog.py and
// whitenoise-ios/whitenoise-iosTests/LocalizationCatalogTests.swift. The catalogue entries are Localizable.xcstrings'.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { languageNames } from "../language";
import { englishMessages, type Message, messageKeys, translator } from "../translate";
import { missing, problems } from "./check";
import { type Catalogue, convert } from "./convert";
import { files, merge, run, sharing } from "./import";
import { locales, ownLanguages } from "./index";
import { shared } from "./shared";
import { untranslated } from "./untranslated";

const unit = (value: string, state = "translated") => ({ stringUnit: { state, value } });
const plural = (forms: Record<string, string>) =>
  Object.fromEntries(Object.entries(forms).map(([category, value]) => [category, unit(value)]));
const counted = (shell: string, argNum: number, forms: Record<string, string>) => ({
  ...unit(shell),
  substitutions: { count: { argNum, variations: { plural: plural(forms) } } },
});
const english = (texts: Record<string, Message>) => new Map(Object.entries(texts));
const catalogue = (key: string, localizations: object) => ({ strings: { [key]: { localizations } } }) as Catalogue;

/** What `ours` becomes in `language`, when the catalogue has `key`. */
const one = (ours: Message, key: string, language: string, localization: object) =>
  convert(catalogue(key, { [language]: localization }), english({ it: ours }), language).it;

describe("the languages", () => {
  it("have every text, or it is listed, and mean what the English does", () => {
    expect(problems(englishMessages, locales, untranslated, shared)).toEqual([]);
  });

  it("are Danish, ours, then White Noise's, in its order", () => {
    expect(["en", ...Object.keys(locales)]).toEqual(Object.keys(languageNames));
    expect(ownLanguages).toEqual(["da"]);
    expect(languageNames.da).toBe("Dansk");
  });

  it("have Danish for every text: no text is listed as English in Danish", () => {
    const listed = Object.entries(untranslated).filter(([, languages]) => languages === "all" || languages.includes("da"));
    expect(listed).toEqual([]);
    expect(messageKeys.filter((key) => !Object.hasOwn(locales.da, key))).toEqual([]);
  });

  it("are checked in Danish too: a Danish text that is missing fails the check", () => {
    const lacking = (key: string) => ({
      ...locales,
      da: Object.fromEntries(Object.entries(locales.da).filter(([other]) => other !== key)),
    });
    // A text every other language has, and one that only Danish has.
    expect(problems(englishMessages, lacking("settings.title"), untranslated, shared)).toContain(
      "settings.title: no text in da; translate it or list it in src/i18n/locales/untranslated.ts",
    );
    expect(untranslated["accountSettings.account"]).not.toBe("all");
    expect(problems(englishMessages, lacking("accountSettings.account"), untranslated, shared)).toContain(
      "accountSettings.account: no text in all; translate it or list it in src/i18n/locales/untranslated.ts",
    );
  });

  it("are the languages iOS and macOS offer the app in, so the web view reports a Danish system as Danish", () => {
    const tauri = join(import.meta.dirname, "../../../src-tauri");
    const plistLanguages = (file: string) => {
      const list = /<key>CFBundleLocalizations<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(readFileSync(file, "utf8"));
      return [...(list?.[1] ?? "").matchAll(/<string>([^<]+)<\/string>/g)].map((match) => match[1]);
    };
    const all = Object.keys(languageNames);
    expect(plistLanguages(join(tauri, "gen/apple/peoples-chat_iOS/Info.plist"))).toEqual(all);
    expect(plistLanguages(join(tauri, "Info.macos.plist"))).toEqual(all);
    const yml = readFileSync(join(tauri, "gen/apple/project.yml"), "utf8");
    expect(yml).toContain(`CFBundleLocalizations: [${all.join(", ")}]`);
  });

  it("count as Danish does, and write Danish numbers", () => {
    const t = translator("da", locales.da);
    expect(t("ui.unread-messages", { count: 1, shown: "1" })).toBe("1 ulæst besked");
    expect(t("ui.unread-messages", { count: 1234, shown: "1.234" })).toBe("1.234 ulæste beskeder");
    expect(t("radio.mesh-count", { count: 1234, total: 5678 })).toContain("1.234");
  });

  it.each([
    ["da", "Indstillinger", "3 ulæste beskeder"],
    ["de", "Einstellungen", "3 ungelesene Nachrichten"],
    ["es", "Configuración", "3 mensajes sin leer"],
    ["fi", "Asetukset", "3 lukematonta viestiä"],
    ["fr", "Paramètres", "3 messages non lus"],
    ["it", "Impostazioni", "3 messaggi non letti"],
    ["pt", "Configurações", "3 mensagens não lidas"],
    ["ru", "Настройки", "3 непрочитанных сообщения"],
    ["tr", "Ayarlar", "3 okunmamış mesaj"],
    ["zh-Hans", "设置", "3 条未读消息"],
    ["zh-Hant", "設定", "3 則未讀訊息"],
  ] as const)("%s", (language, settings, unread) => {
    const t = translator(language, locales[language]);
    expect(t("settings.title")).toBe(settings);
    expect(t("ui.unread-messages", { count: 3, shown: "3" })).toBe(unread);
  });

  // check-localization-catalog.py's PINNED_VALUES, where our English is White Noise's.
  it.each([
    ["chats.load-failed", { de: "Chats konnten nicht geladen werden", fr: "Impossible de charger les discussions", "zh-Hant": "無法載入聊天記錄" }],
    ["onboarding.sign-in", { de: "Anmelden", pt: "Entrar", tr: "Oturum Aç", "zh-Hans": "登录" }],
    ["groupDetails.timer", { es: "Mensajes temporales", it: "Messaggi effimeri", ru: "Исчезающие сообщения", "zh-Hans": "阅后即焚消息" }],
    ["groupDetails.timer-off", { de: "Aus", fr: "Désactivé", ru: "Выкл.", "zh-Hant": "關閉" }],
    ["groupDetails.timer-off-hint", { pt: "As mensagens são mantidas até você apagá-las.", tr: "Mesajlar siz silene kadar saklanır." }],
  ] as const)("have White Noise's pinned text for %s", (key, pinned) => {
    for (const [language, text] of Object.entries(pinned)) {
      expect([language, locales[language as keyof typeof locales][key]]).toEqual([language, text]);
    }
  });

  it("count as Russian does", () => {
    const t = translator("ru", locales.ru);
    expect([1, 2, 5, 11, 21].map((count) => t("ui.unread-messages", { count, shown: String(count) }))).toEqual([
      "1 непрочитанное сообщение",
      "2 непрочитанных сообщения",
      "5 непрочитанных сообщений",
      "11 непрочитанных сообщений",
      "21 непрочитанное сообщение",
    ]);
  });
});

describe("a catalogue's text", () => {
  it("has our placeholder", () => {
    expect(one("Copy {name}", "Copy %@", "tr", unit("%@ kopyala"))).toBe("{name} kopyala");
  });

  it("keeps the arguments apart when their order changes", () => {
    const key = "%@ invited %@";
    expect(one("{who} invited {whom}", key, "de", unit("%2$@ wurde von %1$@ eingeladen"))).toBe(
      "{whom} wurde von {who} eingeladen",
    );
    expect(one("{n}% of {all}", "%lld%% of %lld", "de", unit("%lld %% von %lld"))).toBe("{n} % von {all}");
  });

  it("is a plural from a substitution, also inside a sentence", () => {
    const forms = { one: "{shown} unread message", other: "{shown} unread messages" };
    expect(
      one(forms, "%llu unread messages", "de", counted("%#@count@", 1, { one: "%llu ungelesene Nachricht", other: "%arg ungelesene Nachrichten" })),
    ).toEqual({ one: "{shown} ungelesene Nachricht", other: "{shown} ungelesene Nachrichten" });
    expect(
      one({ one: "{name}: {count} file", other: "{name}: {count} files" }, "%@: %lld files", "fr", counted("%1$@ : %#@count@", 2, { one: "%lld fichier", other: "%lld fichiers" })),
    ).toEqual({ one: "{name} : {count} fichier", other: "{name} : {count} fichiers" });
  });

  it("is a plural from direct variations", () => {
    const localization = { variations: { plural: plural({ other: "%lld oy" }) } };
    expect(one({ one: "{count} vote", other: "{count} votes" }, "%lld votes", "tr", localization)).toEqual({ other: "{count} oy" });
  });

  it("matches whatever the apostrophe, and when the English was reworded", () => {
    expect(one("Can't read it", "Can’t read it", "de", unit("Nicht lesbar"))).toBe("Nicht lesbar");
    const reworded = catalogue("Old words", { en: unit("New words"), de: unit("Neue Wörter") });
    expect(convert(reworded, english({ it: "New words" }), "de")).toEqual({ it: "Neue Wörter" });
  });

  it("has our name, unless the name has an ending", () => {
    const convertName = (language: string, text: string) =>
      one("peoples.chat is locked.", "White Noise is locked.", language, unit(text));
    expect(convertName("de", "White Noise ist gesperrt.")).toBe("peoples.chat ist gesperrt.");
    expect(convertName("fi", "White Noisen lukitus")).toBeUndefined();
    expect(convertName("tr", "White Noise’un kilidi")).toBeUndefined();
  });

  it("has our name in a compound", () => {
    const team = (text: string) => one("Sent to the peoples.chat team.", "Sent to the White Noise team.", "de", unit(text));
    expect(team("An das White-Noise-Team gesendet.")).toBe("An das peoples.chat-Team gesendet.");
    expect(team("An das White-Noisen-Team gesendet.")).toBeUndefined();
    expect(team("An das WhiteNoise-Team gesendet.")).toBeUndefined();
  });

  it.each([
    ["not translated", "Copy", "Copy", unit("Kopieren", "new")],
    ["empty", "Copy", "Copy", unit(" ")],
    ["of another text", "Copy", "Copied", unit("Kopiert")],
    ["with an argument too many", "Copy {name}", "Copy %@", unit("%@ und %@ kopieren")],
    ["without our plural", { one: "{count} vote", other: "{count} votes" }, "%lld votes", unit("%lld Stimmen")],
    ["with a half plural", { one: "{count} vote", other: "{count} votes" }, "%lld votes", counted("%#@count@", 1, { one: "%lld Stimme" })],
    ["with two plurals", { one: "{a} of {b}", other: "{a} of {b}" }, "%lld of %lld", {
      ...unit("%#@a@ %#@b@"),
      substitutions: { a: { argNum: 1, variations: { plural: plural({ other: "%lld" }) } }, b: { argNum: 2 } },
    }],
  ] as [string, Message, string, object][])("is left out: %s", (_, ours, key, localization) => {
    expect(one(ours, key, "de", localization)).toBeUndefined();
  });
});

describe("the import", () => {
  const texts = english({ a: "Copy", b: "Ours", c: "Close" });
  const from = catalogue("Copy", { de: unit("Kopieren") });

  it("takes what the catalogue has, keeps our own, and drops what is gone", () => {
    expect(merge(from, texts, { de: { gone: "Weg", b: "Unser", a: "Alt" }, fr: {} })).toEqual({
      de: { a: "Kopieren", b: "Unser" },
      fr: {},
    });
  });

  it("lets White Noise's own English spellings stay, and ours only when listed", () => {
    const words = english({ a: "OK", b: "Video", c: "Status", d: "Copy" });
    const whiteNoise = {
      strings: { OK: { localizations: { de: unit("OK"), fr: unit("D’accord") } }, Video: { localizations: { de: unit("Video") } } },
    } as Catalogue;
    const merged = { de: { a: "OK", b: "Video", c: "Status", d: "Copy" }, fr: { a: "D’accord" } };
    expect(sharing(whiteNoise, words, merged, { c: ["de", "fr"], d: [] })).toEqual({ a: ["de"], b: ["de"], c: ["de"] });
  });

  it("leaves our own languages as they are, also when the catalogue has them", () => {
    const withDanish = catalogue("Copy", { da: unit("Fra kataloget"), de: unit("Kopieren") });
    expect(merge(withDanish, texts, { da: { a: "Kopiér", gone: "Væk" }, de: {} }, ["da"])).toEqual({
      da: { a: "Kopiér", gone: "Væk" },
      de: { a: "Kopieren" },
    });
    const written = files(texts, { da: { a: "Kopiér", b: "Vores" }, de: { a: "Kopieren" } }, {}, ["da"]);
    expect(Object.keys(written)).toEqual(["de.ts", "untranslated.ts", "shared.ts"]);
    expect(written["untranslated.ts"]).toContain('  "b": ["de"],\n  "c": "all",\n');
  });

  it("wrote the files as they are: importing again changes nothing", () => {
    const folder = mkdtempSync(join(tmpdir(), "languages-"));
    try {
      writeFileSync(join(folder, "empty.xcstrings"), JSON.stringify({ strings: {} }));
      expect(run(join(folder, "empty.xcstrings"), folder)).toMatch(/^\d+ of \d+ texts are not in every language$/);
      const imported = Object.keys(locales).filter((language) => !ownLanguages.includes(language));
      for (const name of [...imported.map((language) => `${language}.ts`), "untranslated.ts", "shared.ts"]) {
        expect([name, readFileSync(join(folder, name), "utf8")]).toEqual([name, readFileSync(join(import.meta.dirname, name), "utf8")]);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("keeps da.ts: an import neither overwrites nor deletes it", () => {
    const folder = mkdtempSync(join(tmpdir(), "languages-"));
    try {
      const danish = readFileSync(join(import.meta.dirname, "da.ts"), "utf8");
      writeFileSync(join(folder, "da.ts"), danish);
      const withDanish = { strings: { Settings: { localizations: { da: unit("Fra kataloget") } } } };
      writeFileSync(join(folder, "da.xcstrings"), JSON.stringify(withDanish));
      run(join(folder, "da.xcstrings"), folder);
      expect(readFileSync(join(folder, "da.ts"), "utf8")).toBe(danish);
      expect(danish).not.toContain("Written by import.ts");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it("runs in node, and says how", () => {
    const { status, stderr } = spawnSync(process.execPath, [join(import.meta.dirname, "run-import.ts")], { encoding: "utf8" });
    expect([status, stderr]).toEqual([2, "usage: node src/i18n/locales/run-import.ts <Localizable.xcstrings>\n"]);
  });

  it("writes a file for each language and the lists", () => {
    const written = files(texts, { de: { a: "Kopieren" }, "zh-Hant": { a: "複製", b: "x" } }, { b: ["zh-Hant"] });
    expect(Object.keys(written)).toEqual(["de.ts", "zh-Hant.ts", "untranslated.ts", "shared.ts"]);
    expect(written["zh-Hant.ts"]).toContain('export const zhHant: Translation = {\n  "a": "複製",\n  "b": "x",\n};');
    expect(written["untranslated.ts"]).toContain('  "b": ["de"],\n  "c": "all",\n');
    expect(written["shared.ts"]).toContain('export const shared: Shared = {\n  "b": ["zh-Hant"],\n};');
    for (const content of Object.values(written)) expect(content).toMatch(/^\/\/ SPDX-License-Identifier: AGPL-3.0-only\n/);
  });
});

describe("the check", () => {
  const votes = { one: "{count} vote", other: "{count} votes" };
  const check = (texts: Record<string, Message>, language: string, translation: Record<string, Message>, listed = {}) =>
    problems(english(texts), { [language]: translation }, listed, {});

  it("passes what is translated or listed", () => {
    expect(check({ a: "Copy", b: "Close" }, "de", { a: "Kopieren" }, { b: "all" })).toEqual([]);
  });

  it("does not ask for what has no words", () => {
    expect(check({ a: "{count}+", "app.name": "peoples.chat" }, "de", {})).toEqual([]);
  });

  it("knows which languages lack a text", () => {
    expect(missing(english({ a: "Copy" }), { de: { a: "Kopieren" }, fr: {} })).toEqual({ a: ["fr"] });
  });

  it.each<[string, Record<string, Message>, string, Record<string, Message>, object, string]>([
    ["a missing key", { a: "Copy" }, "de", {}, {}, "no text in all"],
    ["a listed key that is translated", { a: "Copy" }, "de", { a: "Kopieren" }, { a: "all" }, "take it out of src"],
    ["a listed key that is gone", {}, "de", {}, { a: "all" }, "take it out of src"],
    ["a key that is gone", {}, "de", { a: "Kopieren" }, {}, "no such key"],
    ["a lost placeholder", { a: "Copy {name}" }, "de", { a: "Kopieren" }, {}, "placeholders"],
    ["an English text", { a: "Copy" }, "de", { a: "Copy" }, {}, "still the English text"],
    ["a half-English plural", { a: votes }, "de", { a: { one: "{count} vote", other: "{count} Stimmen" } }, {}, "still the English text"],
    ["an empty text", { a: "Copy" }, "de", { a: " " }, {}, "empty"],
    ["a text for a plural", { a: votes }, "de", { a: "{count} Stimmen" }, {}, "plural in one language only"],
    ["a Russian plural without its forms", { a: votes }, "ru", { a: { other: "{count} голоса" } }, {}, 'no plural form "few"'],
    ["another app's name", { a: "Copy" }, "de", { a: "White Noise" }, {}, "names White Noise"],
    ["another app's name in a compound", { a: "Copy" }, "de", { a: "das White-Noise-Team" }, {}, "names White Noise"],
    ["another app's name as one word", { a: "Copy" }, "de", { a: "Whitenoise kopieren" }, {}, "names White Noise"],
    ["another app's name in small letters", { a: "Copy" }, "de", { a: "whitenoise.chat" }, {}, "names White Noise"],
  ])("finds %s", (_, texts, language, translation, listed, expected) => {
    expect(check(texts, language, translation, listed).join("\n")).toContain(expected);
  });

  it("finds a shared spelling that is no longer shared", () => {
    expect(problems(english({ a: "Copy" }), { de: { a: "Kopieren" } }, {}, { a: ["de"] })).toEqual([
      "de a: take it out of src/i18n/locales/shared.ts",
    ]);
  });

  it("passes a listed shared spelling, and finds one for a text that is not there", () => {
    expect(problems(english({ a: "OK" }), { de: { a: "OK" } }, {}, { a: ["de"] })).toEqual([]);
    expect(problems(english({ a: "OK" }), { de: { a: "OK" }, fr: {} }, { a: ["fr"] }, { a: ["de", "fr"] })).toEqual([
      "fr a: take it out of src/i18n/locales/shared.ts",
    ]);
  });
});
