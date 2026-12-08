// SPDX-License-Identifier: AGPL-3.0-only
// docs/invite-links.md (#1111) is a plan, not code: this checks that it names its sources, keeps Brian's decisions word for
// word, points at files of the app that exist, and covers what is open, where the page lives and what Brian provides.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fakePeople } from "./backend/fake/fixtures";
import { profileLink } from "./features/profile/rules";

const doc = readFileSync("docs/invite-links.md", "utf8");
const headings = doc.split("\n").filter((line) => line.startsWith("## "));
const section = (heading: string) => {
  const start = doc.indexOf(`\n${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const end = doc.indexOf("\n## ", start + 1);
  return doc.slice(start, end === -1 ? undefined : end);
};

describe("the invite-links plan", () => {
  it("has its parts in order", () => {
    expect(headings).toEqual([
      "## Sources",
      "## Brian's decisions",
      "## What the app does today",
      "## What is still open",
      "## Where the page's code should live",
      "## What Brian must provide",
    ]);
  });

  it("names its sources: both spikes by commit, the parent card, the website's commit", () => {
    const sources = section("## Sources");
    expect(sources).toContain("`docs/spikes/155-invite-links.md` at commit `8a3379f6`");
    expect(sources).toContain("`docs/spikes/177-bunny-page.md`");
    expect(sources).toContain("`c37572e0`");
    expect(sources).toContain("#162");
    expect(sources).toContain("8e1ea4c7f71dbb28bbca31ca5c6f78c1917492ec");
    expect(existsSync("docs/tasks/178.md")).toBe(true);
    expect(sources).toContain("`docs/tasks/178.md`");
  });

  it("keeps Brian's ten answers, with Brian's own wording and a link to each comment", () => {
    const decisions = section("## Brian's decisions");
    const rows = decisions.split("\n").filter((line) => /^\| \*\*\d+\. /.test(line));
    expect(rows.map((row) => /^\| \*\*(\d+)\./.exec(row)?.[1])).toEqual(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    for (const row of rows) expect(row).toMatch(/\*\*Brian:\*\*.*issues\/162#issuecomment-\d+/);
    for (const quote of [
      '"We should not rely on persistent servers beyond relays"',
      '"Short keys are probably a bad idea"',
      "`https://on.peoples.chat/npub1…`, and no second code for White Noise",
      "ideally Bunny scripting, in the website repository. Otherwise a repository of its own, TypeScript and React, on a Hetzner VPS",
      "a free-form short name of at least 4 characters",
    ]) {
      expect(decisions).toContain(quote);
    }
    expect(decisions).toContain("### The suggestions for the open points");
  });

  it("points at files of the app that exist, for links, sharing, scanning, invitations and contacts", () => {
    const today = section("## What the app does today");
    for (const part of ["### Links it reads: `src/features/lock/links.ts`", "### Sharing", "### Scanning", "### Invitations", "### Contacts without a chat"]) {
      expect(today).toContain(part);
    }
    const paths = [...doc.matchAll(/`((?:src|src-tauri|docs)\/[^`\s]+)`/g)]
      .map((match) => match[1] ?? "")
      .filter((path) => !path.startsWith("docs/spikes/"));
    expect(paths.length).toBeGreaterThan(15);
    for (const path of paths) expect(existsSync(path), path).toBe(true);
  });

  it("says what the app shares and reads today, as the code does", () => {
    const rules = readFileSync("src/features/profile/rules.ts", "utf8");
    expect(rules).toContain("`https://${webHost}/${encodeURIComponent(npub)}`");
    expect(doc).toContain("`profileLink` in `rules.ts` makes `https://on.peoples.chat/<npub>` (#1114)");
    expect(doc).not.toContain("still shares");
    const links = readFileSync("src/features/lock/links.ts", "utf8");
    expect(links).toContain('const webHost = "on.peoples.chat"');
  });

  it("shares a link that the system hands to the app on Android, and to the page elsewhere (#1114)", () => {
    const link = new URL(profileLink(fakePeople[0]?.npub ?? ""));
    const manifest = readFileSync("src-tauri/gen/android/app/src/main/AndroidManifest.xml", "utf8");
    const filter = /<intent-filter android:autoVerify="true">[\s\S]*?<\/intent-filter>/.exec(manifest)?.[0] ?? "";
    expect(filter).toContain(`android:scheme="${link.protocol.slice(0, -1)}"`);
    expect(filter).toContain(`android:host="${link.host}"`);
    expect(link.pathname.startsWith("/npub1")).toBe(true);
    expect(filter).toContain('android:pathPrefix="/npub1"');
    expect(link.search + link.hash).toBe("");
  });

  it("says what the phones' link entries are, as the manifest and the iOS files are", () => {
    const manifest = readFileSync("src-tauri/gen/android/app/src/main/AndroidManifest.xml", "utf8");
    const filter = /<intent-filter android:autoVerify="true">[\s\S]*?<\/intent-filter>/.exec(manifest)?.[0] ?? "";
    expect(filter).toContain('android:host="on.peoples.chat"');
    expect(filter).toContain('android:scheme="https"');
    expect(filter).toContain('android:pathPrefix="/npub1"');
    expect(filter).toContain('android:pathPrefix="/nprofile1"');
    const phones = section("## What the app does today");
    expect(phones).toContain("Android also has a verified `https` App Link filter for\n  `on.peoples.chat`");
    expect(phones).toContain("iOS still has no `applinks:` entitlement");
    const open = section("## What is still open");
    expect(open).toContain("Android: the `https` intent filter for `on.peoples.chat` with `autoVerify` exists");
    expect(open).not.toContain("Schemes only");
    expect(open).toContain("Android: only `assetlinks.json`");
    expect(section("## Where the page's code should live")).not.toContain("`https` link entries");
    for (const file of ["Info.plist", "peoples-chat_iOS.entitlements"]) {
      expect(readFileSync(`src-tauri/gen/apple/peoples-chat_iOS/${file}`, "utf8"), file).not.toContain("applinks:");
    }
  });

  it("lists what is still open", () => {
    const open = section("## What is still open");
    for (const part of ["**Hosting for `on.peoples.chat`**", "**The profile page**", "**The QR code and shared link with the web link**", "**App and universal links**", "**The privacy note**"]) {
      expect(open).toContain(part);
    }
  });

  it("says where the page's code lives and what Brian provides", () => {
    const where = section("## Where the page's code should live");
    expect(where).toContain("`peoples-chat-www`");
    expect(where).toContain("standalone Bunny edge script");
    expect(where).toContain("Hetzner");
    const brian = section("## What Brian must provide");
    expect(brian).toContain("**The Bunny account**");
    expect(brian).toContain("**DNS:**");
    expect(brian).toContain("`CNAME`");
  });
});
