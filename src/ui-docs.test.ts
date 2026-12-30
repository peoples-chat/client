// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: checks #437. The documents the UI review was built on (docs/ui-decisions.md, docs/key-export.md,
// docs/new-chat.md) say what the build does: each fact below is read from the code or the English catalogue, so that a
// later change to either shows up here instead of leaving the documents behind again.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pageParents } from "./features/settings/account/pageIds";
import { settingsPages } from "./features/settings/account/pages";
import { fakeLimits } from "./backend/fake/areas/app";
import { en } from "./i18n/en";

const read = (path: string) => readFileSync(path, "utf8");

/** The English text of a key such as "people.new-group". */
function english(key: string): string {
  const [feature, name] = [key.slice(0, key.indexOf(".")), key.slice(key.indexOf(".") + 1)];
  const text = (en as unknown as Record<string, Record<string, string>>)[feature]?.[name];
  if (text === undefined) throw new Error(`no English text for ${key}`);
  return text;
}

/** The item of docs/ui-decisions.md numbered `number`, from its heading to the next. */
function decision(doc: string, number: number): string {
  const start = doc.indexOf(`\n### ${number}. `);
  expect(start, `item ${number}`).toBeGreaterThan(0);
  const end = doc.indexOf("\n### ", start + 1);
  return doc.slice(start, end === -1 ? undefined : end);
}

/** The update at the top of an item: #437's, or one that replaced it since (#415 for 26, 33 and 97). */
function update(doc: string, number: number): string {
  const first = decision(doc, number).split("\n")[2] ?? "";
  expect(first, `item ${number}`).toMatch(/^- \*\*Update (2026-12-09 \(#437\)|2026-12-11 \(#415\)):\*\* /);
  return first;
}

describe("docs/ui-decisions.md (#437)", () => {
  const doc = read("docs/ui-decisions.md");
  const corrected = [12, 13, 15, 17, 26, 27, 29, 30, 31, 33, 97];

  it("starts each corrected item with what is built and since which task, and says which were corrected", () => {
    for (const number of corrected) expect(update(doc, number)).toMatch(/#\d{3,4}/);
    expect(doc).toContain(`items ${corrected.slice(0, -1).join(", ")} and 97 had changed`);
  });

  it("changes no decision: every item keeps its question or what was decided", () => {
    for (const number of corrected) {
      const item = decision(doc, number);
      expect(item.includes("**Question for Brian:**") || item.includes("**Still open:**"), `item ${number}`).toBe(true);
    }
  });

  it("says Create profile asks for no About and shows the key card, not the note (12, 13, since #975)", () => {
    expect(update(doc, 12)).toContain("#975");
    expect(update(doc, 12)).toContain("no About field");
    expect(update(doc, 13)).toContain(english("onboarding.key-on-device"));
    expect(update(doc, 15)).toContain("starts empty");
  });

  it("names the ways in that Welcome back offers (17, since #1019)", () => {
    const text = update(doc, 17);
    expect(text).toContain(english("onboarding.welcome-back"));
    expect(text).toContain(english("onboarding.have-profile"));
    for (const key of ["onboarding.way-link", "onboarding.way-link-text", "onboarding.way-key", "onboarding.way-key-text"]) {
      expect(text).toContain(english(key));
    }
    expect(text).toContain(`"${english("onboarding.way-guardians")}" is built but not offered`);
  });

  it("puts the account page's rows where they are now (26, 33, since #415)", () => {
    for (const key of [
      "accountSettings.profile-key-and-id",
      "accountSettings.signer-app",
      "accountSettings.other-profiles",
      "accountSettings.sign-out",
      "accountSettings.delete-my-profile",
      "accountSettings.erase-everything",
    ]) {
      expect(update(doc, 26)).toContain(english(key));
    }
    expect(update(doc, 33)).toContain(english("accountSettings.erase-hint"));
    expect(update(doc, 33)).toContain(`"${english("accountSettings.erase-everything")}", the last row of Advanced`);
  });

  it("puts Advanced on the home, last, in Brian's words (26, 32, 33, 97, since #530)", () => {
    const brian = '"It makes no sense to have advanced under privacy."';
    for (const number of [26, 32, 33, 97]) {
      const item = decision(doc, number);
      expect(item, `item ${number}`).toContain("#530");
      expect(item, `item ${number}`).toContain(brian);
      expect(item, `item ${number}`).not.toContain("Privacy → Advanced");
    }
    const row97 = doc.split("\n").find((line) => line.startsWith("| 97 |")) ?? "";
    expect(row97).toContain("Advanced the last row, after Help");
    for (const path of ["docs/ui-decisions.md", "docs/account-settings.md", "docs/key-export.md"]) {
      expect(read(path), path).not.toContain("Privacy → Advanced");
    }
    expect(read("docs/account-settings.md").replace(/\s+/g, " ")).toContain(brian);
  });

  it("names every row of the settings home, of Privacy and of Advanced (97, since #415)", () => {
    const text = update(doc, 97);
    const rows = settingsPages.filter(
      ({ id }) =>
        id !== "profile" && (pageParents[id] === undefined || ["advanced", "privacy"].includes(pageParents[id] ?? "")),
    );
    expect(rows.length).toBeGreaterThan(10);
    for (const { label } of rows) expect(text).toContain(english(label));
    for (const key of [
      "people.invite-people",
      "accountSettings.advanced-hint",
      "accountSettings.other-profiles",
      "accountSettings.delete-my-profile",
      "accountSettings.erase-everything",
    ]) {
      expect(text).toContain(english(key));
    }
    expect(text).toContain('"More settings" is gone');
  });

  it("says what the key export is now (29 to 31, since #976 and #1052)", () => {
    expect(update(doc, 29)).toContain(`at least ${fakeLimits.keyPasswordMinimum} characters, typed once`);
    expect(update(doc, 29)).toContain(english("accountSettings.password-helper"));
    expect(update(doc, 30)).toContain(`${english("accountSettings.key-file-name")}.txt`);
    expect(update(doc, 31)).toContain(english("accountSettings.copied-for-a-while"));
  });
});

describe("docs/key-export.md (#437)", () => {
  const doc = read("docs/key-export.md");

  it("is reached through Back up your profile and Profile key and ID, and no longer speaks of the account key's export", () => {
    expect(doc).toContain(`**${english("accountSettings.export-account-key")}**`);
    expect(doc).toContain(`Settings → Advanced → **${english("accountSettings.profile-key-and-id")}**`);
    expect(doc).not.toContain("Export account key");
    expect(doc).not.toContain("account key.txt");
    expect(doc).not.toMatch(/^- Two kinds of copy/m);
  });

  it("names the file, the password rule and the two buttons as the build has them", () => {
    expect(doc).toContain(`\`${english("accountSettings.key-file-name")}.txt\``);
    expect(doc).toContain(`at least ${fakeLimits.keyPasswordMinimum} characters`);
    for (const key of [
      "accountSettings.save-as-file",
      "accountSettings.show-as-qr",
      "accountSettings.backup-why",
      "accountSettings.backup-why-text",
      "accountSettings.password",
      "accountSettings.protected-copy",
      "accountSettings.more-options",
      "accountSettings.more-options-hint",
    ]) {
      expect(doc).toContain(english(key));
    }
  });

  it("says what the device remembers of a backup and when the chat list offers it (#410)", () => {
    expect(doc).toContain("profile.backup");
    for (const key of [
      "accountSettings.backup-none",
      "accountSettings.backup-file",
      "accountSettings.backup-code",
      "accountSettings.backup-card-text",
      "accountSettings.backup-card-action",
      "accountSettings.backup-card-dismiss",
    ]) {
      expect(doc).toContain(english(key));
    }
  });
});

describe("docs/new-chat.md (#437)", () => {
  const doc = read("docs/new-chat.md");
  const source = read("src/features/people/NewChat.tsx");

  it("lists the actions NewChatButton takes, and no other", () => {
    const body = /export interface NewChatActions \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    const actions = [...body.matchAll(/^ {2}(\w+)\?:/gm)].map(([, name]) => name);
    expect(actions).toEqual(["newGroup", "addHere", "scan", "shareLink", "copyLink"]);
    expect(doc).toContain(`<NewChatButton actions={{ ${actions.join(", ")} }} />`);
    expect(doc).not.toContain("showCode");
  });

  it("names the rows above the people and the dead ends as the English catalogue has them", () => {
    for (const key of [
      "people.new-group",
      "profile.add-here",
      "people.share-link",
      "people.copy-link",
      "people.search-prompt",
      "people.find-people",
      "people.empty-hint-paste",
      "people.not-here-yet",
      "people.not-here-yet-hint",
      "people.scan-their-code",
      "people.invite",
      "people.cant-get-messages",
      "people.start-failed",
    ]) {
      expect(doc).toContain(english(key));
    }
  });
});
