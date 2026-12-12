// SPDX-License-Identifier: AGPL-3.0-only
// One vocabulary for every English text (UI spec U9 and its section 5.1, #411): profile, profile key, chat, request,
// linked devices, by radio; no protocol words outside Advanced and About; sentence case, as the design writes
// (INVENTORY 5), and not White Noise's Title Case (#930).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { englishMessages, type Message } from "./translate";

const root = join(import.meta.dirname, "../..");

/**
 * The pages under Advanced (More settings' Advanced rows, a linked device's and a group's Advanced section) and About.
 * Their texts may use the protocol's words. A file named here holds only those pages, or parts of them.
 */
const advancedOrAbout = [
  // About (Help → About & licenses).
  "src/features/settings/about/HelpPage.tsx",
  // Advanced (U13, #415; the home's last row since #530): its rows, Relays and servers, Profile key and ID, Chats that could not be opened,
  // Developer tools.
  "src/features/settings/account/advancedPages.ts",
  "src/features/settings/account/AdvancedPage.tsx",
  "src/features/settings/system/RelaysPage.tsx",
  "src/features/groups/lifecycle/QuarantinedGroupsPage.tsx",
  "src/features/settings/system/DeveloperPage.tsx",
  "src/features/settings/system/KeyPackages.tsx",
];

/** The Radio page and what it opens, where MeshCore and LoRa may be named. */
const radioPages = [
  "src/features/radio/RadioPage.tsx",
  "src/features/radio/PairRadioPage.tsx",
  "src/features/radio/RadioPrivacy.tsx",
  "src/features/radio/ThisRadio.tsx",
];

/** The words of section 5.1 that are not ours, and what is said instead. */
const replaced: [RegExp, string][] = [
  [/\baccounts?\b/i, "profile"],
  [/\bidentit(y|ies)\b/i, "profile"],
  [/\bnpub/i, "your code, invite link"],
  [/\bnsec/i, "profile key"],
  [/\b(private|secret) keys?\b/i, "profile key"],
  [/\bexport/i, "back up"],
  [/\binvitations?\b/i, "request"],
  [/\bconversations?\b/i, "chat"],
  [/\bdirect chats?\b/i, "chat"],
  [/\bsessions?\b/i, "linked devices"],
  [/\bkey ?packages?\b/i, "linked devices"],
  // Face ID, Touch ID and Optic ID are names.
  [/(?<!(Face|Touch|Optic) )\bID\b/, "your code"],
];

/** Words of the protocol, said only under Advanced and About. */
const protocol = /\b(nostr|marmot|mls|openmls|mdk|relays?|epochs?|quarantin\w*|bunker|kind \d+)\b/i;
/** Names of the radio, said only on the Radio page. */
const radioNames = /\b(lora|meshcore|meshtastic)\b/i;

/** Kept, by decision: docs/invite-links.md, decision 5. */
const kept = new Set(["Verified Nostr address"]);

/** Texts that are names as a whole: an app of the system, a licence, a radio preset. */
const namesWhole = new Set([
  "Open System Settings",
  "Saved to Photos",
  "Choose from Photos",
  "Choose from Files",
  "GNU Affero General Public License, version 3",
  "EU/UK (Narrow)",
]);

/** Names, which keep their capitals wherever they are. */
const names = new Set([
  "Android",
  "iOS",
  "Face",
  "Touch",
  "Optic",
  "ID",
  "Wi-Fi",
  "GIF",
  "GIFs",
  "GIPHY",
  "QR",
  "WebSocket",
  "GitHub",
  "Nostr",
  "Marmot",
  "MLS",
  "MeshCore",
  "Meshtastic",
  "Bluetooth",
  "USB",
  "LoRa",
  "APNS",
]);

const formsOf = (message: Message) => (typeof message === "string" ? [message] : Object.values(message));
const all = [...englishMessages].flatMap(([key, message]) => formsOf(message).map((text) => [key, text] as const));

/** Each source file that is not a test or a text, and its contents. */
function sources(dir: string): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    const name = relative(root, path);
    if (entry.isDirectory()) return name === "src/i18n/en" || name === "src/i18n/locales" ? [] : sources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) return [];
    return [[name, readFileSync(path, "utf8")] as [string, string]];
  });
}

const code = sources(join(root, "src"));

/** For each quoted key, the files that name it. */
const literals = new Map<string, Set<string>>();
/** The starts of keys built from a template ("chats.mute-${duration}"), and their files. */
const templates: [string, string][] = [];
for (const [name, text] of code) {
  for (const [, key] of text.matchAll(/["'`]([a-zA-Z]+\.[\w-]+)["'`]/g)) {
    literals.set(key as string, (literals.get(key as string) ?? new Set()).add(name));
  }
  for (const [, start] of text.matchAll(/`([a-zA-Z]+\.[\w-]*)\$\{/g)) templates.push([start as string, name]);
  // A section's title, by the section's name: `${section}.title`.
  for (const [, end] of text.matchAll(/`\$\{\w+\}(\.[\w-]+)`/g)) templates.push([`*${end}`, name]);
}

/** The files that name `key`: whole, or else as the start of a key built from a template. */
const filesNaming = (key: string): string[] => {
  const named = literals.get(key);
  if (named) return [...named];
  const fits = (template: string) => (template.startsWith("*") ? key.endsWith(template.slice(1)) : key.startsWith(template));
  return [...new Set(templates.filter(([template]) => fits(template)).map(([, name]) => name))];
};

/**
 * Texts a shared file names for one of those pages only: the rows under More settings' "Advanced" heading (`advanced`
 * in `settings/account/pages.ts`), the reasons of a quarantined group (`quarantineReason`, for
 * QuarantinedGroupsPage), and why a relay address was refused (`rejectionText`, for RelaysPage).
 */
const advancedTexts = [
  "systemSettings.relays-and-servers",
  "systemSettings.relays-hint",
  "groupLifecycle.quarantined",
  "systemSettings.developer",
  // A group's Advanced section (GroupDetails.tsx, under `advanced`).
  "groupDetails.group-id",
  /^groupLifecycle\.reason-/,
  /^systemSettings\.relay-(retired|unsafe|invalid|incomplete)$/,
];

/** The same for the Radio page: the pairing list's lines (`nearbySubtitle`, `contactsUse`) and the pairing's error. */
const radioTexts = [/^radio\.(nearby-|meshcore$|meshtastic$|contacts-use)/, "errors.radio-no-answer"];

const listed = (key: string, texts: (string | RegExp)[]) =>
  texts.some((text) => (typeof text === "string" ? text === key : text.test(key)));

/** Whether every screen that shows `key` is one of `pages`. */
const onlyOn = (key: string, pages: string[]) => {
  if (pages.includes(advancedOrAbout[0] as string) && listed(key, advancedTexts)) return true;
  if (pages.includes(radioPages[0] as string) && listed(key, radioTexts)) return true;
  const files = filesNaming(key);
  return files.length > 0 && files.every((file) => pages.includes(file));
};

/** The words a text shows: a link or address as it is typed ("bunker://…", "wss://relay.example.com") and a
 * placeholder ("{relay}") are not words in it. */
const words = (text: string) => text.replace(/\S*:\/\/\S*/g, "").replace(/\{\w+\}/g, "");

/** A label is a text that is not a sentence: no full stop at the end or inside. */
const isLabel = (text: string) => !/[.!]$/.test(text) && !/[.!] /.test(text);

/** The words after the first that start with a capital and go on in small letters, and are not names. A quoted label
 * starts with its own capital, as does a place in the app after an arrow, and a phrase after a middle dot. */
const titleCased = (text: string) =>
  text
    .replace(/“[^”]*”/g, "")
    .replace(/\S+(?=\s*→)/g, "")
    .replace(/(→\s*)\S+/g, "$1")
    .replace(/(·\s*)\S+/g, "$1")
    .split(/\s+/)
    .slice(1)
    .map((word) => word.replace(/[()?…:,”]/g, ""))
    // A name with a hyphen ("Wi-Fi") is a name as a whole.
    .filter((word) => !names.has(word))
    .flatMap((word) => word.split("-"))
    .filter((word) => /^[A-Z][a-z’']/.test(word) && !names.has(word) && !names.has(word.replace(/s$/, "")));

describe("the English texts", () => {
  it("are in sentence case", () => {
    const found = all.filter(([, text]) => isLabel(text) && !namesWhole.has(text) && titleCased(text).length > 0);
    expect(found.map(([key, text]) => `${key}: ${text}`)).toEqual([]);
  });

  it("have numbers before small letters", () => {
    expect(all.filter(([, text]) => /^\d+ [A-Z][a-z]/.test(text)).map(([key, text]) => `${key}: ${text}`)).toEqual([]);
  });

  it("say profile, profile key, chat and request, not the words they replace", () => {
    const found = all.flatMap(([key, text]) =>
      replaced
        .filter(([word]) => word.test(text) && !onlyOn(key, advancedOrAbout))
        .map(([word, instead]) => `${key}: “${text.match(word)?.[0]}”, say “${instead}”`),
    );
    expect(found).toEqual([]);
  });

  it("name the protocol only under Advanced and About", () => {
    const found = all.filter(
      ([key, text]) => protocol.test(words(text)) && !kept.has(text) && !onlyOn(key, advancedOrAbout),
    );
    expect(found.map(([key, text]) => `${key}: ${text}`)).toEqual([]);
  });

  it("name the radio's make only on the Radio page", () => {
    const found = all.filter(([key, text]) => radioNames.test(text) && !onlyOn(key, [...radioPages, ...advancedOrAbout]));
    expect(found.map(([key, text]) => `${key}: ${text}`)).toEqual([]);
  });

  it("are each shown somewhere", () => {
    expect([...englishMessages.keys()].filter((key) => filesNaming(key).length === 0)).toEqual([]);
  });
});

describe("the wording checks", () => {
  it("find a protocol word on an ordinary screen, and allow it under Advanced", () => {
    expect(protocol.test("Couldn’t reach your relays.")).toBe(true);
    expect(protocol.test(words("{relay} isn’t a valid server address, like wss://relay.example.com."))).toBe(false);
    expect(onlyOn("errors.publish", advancedOrAbout)).toBe(false);
    expect(onlyOn("systemSettings.relays-intro", advancedOrAbout)).toBe(true);
    expect(onlyOn("systemSettings.relays-and-servers", advancedOrAbout)).toBe(true);
    expect(onlyOn("help.mdk", advancedOrAbout)).toBe(true);
  });

  it("find Title Case, but not names, quotes or places in the app", () => {
    expect(titleCased("Use Default Relays")).toEqual(["Default", "Relays"]);
    expect(titleCased("Ask for Face ID or passcode")).toEqual([]);
    expect(titleCased("Tap “Add profile” to start")).toEqual([]);
    expect(titleCased("Open Settings → Linked devices")).toEqual([]);
    expect(titleCased("Poll · Select one")).toEqual([]);
  });

  it("find the old words, and the radio's make", () => {
    const found = (text: string) => replaced.filter(([word]) => word.test(text)).map(([, instead]) => instead);
    expect(found("Copy private key")).toEqual(["profile key"]);
    expect(found("No active account")).toEqual(["profile"]);
    expect(found("Decline invitation")).toEqual(["request"]);
    expect(found("Paste an npub")).toEqual(["your code, invite link"]);
    expect(found("Invite people by link")).toEqual([]);
    expect(found("Copy ID")).toEqual(["your code"]);
    expect(found("Ask for Face ID or passcode to open")).toEqual([]);
    expect(radioNames.test("MeshCore, heard 5 minutes ago")).toBe(true);
  });
});
