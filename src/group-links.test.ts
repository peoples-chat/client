// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no group links. Spike #418 is a note, not code: docs/spikes/418-group-links.md
// and section 11 of docs/invite-protocol.md. This checks that they answer each point of the card, propose cards with
// sizes, ask Brian what is his to decide, and cite files that exist; and that an app of today reads a group link as a
// profile link, as section 11.1 says.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fakePeople } from "./backend/fake/fixtures";
import { parseLink } from "./features/lock/links";
import { profileLink } from "./features/profile/rules";

const spike = readFileSync("docs/spikes/418-group-links.md", "utf8");
const protocol = readFileSync("docs/invite-protocol.md", "utf8");
const part = (doc: string, heading: string) => {
  const start = doc.indexOf(`\n${heading}`);
  expect(start, heading).toBeGreaterThan(-1);
  const level = heading.split(" ")[0] ?? "##";
  const next = [...doc.slice(start + 1).matchAll(/\n(#+) /g)].find((match) => (match[1] ?? "").length <= level.length);
  return next?.index === undefined ? doc.slice(start) : doc.slice(start, start + 1 + next.index);
};
const npub = fakePeople[0]?.npub ?? "";

describe("spike #418: group links under the one-time rule", () => {
  it("has its parts in order", () => {
    expect(spike.split("\n").filter((line) => line.startsWith("## "))).toEqual([
      "## Sources",
      "## 1. What the protocol and MDK allow",
      "## 2. The reading for Brian",
      "## 3. What the invited person sees",
      "## 4. Answers to the card's points",
      "## 5. Questions for Brian",
      "## 6. Proposed build cards",
      "## 7. Not done here",
    ]);
    const groupLinks = part(protocol, "## 11. Group links (#418)");
    expect(groupLinks.split("\n").filter((line) => line.startsWith("### "))).toEqual([
      "### 11.1 How a token names a group",
      "### 11.2 The joiner's side",
      "### 11.3 The admin's device checks",
      "### 11.4 What the admin's device then does",
      "### 11.5 Turning a link off, and when it dies",
      "### 11.6 Other devices and other admins",
    ]);
    expect(groupLinks).toContain("[spikes/418-group-links.md](spikes/418-group-links.md)");
    expect(readFileSync("docs/invite-links.md", "utf8")).toContain("[spikes/418-group-links.md](spikes/418-group-links.md)");
  });

  it("rests on the spec and MDK: only an admin adds, no external join, nothing shared among admins only", () => {
    const allow = part(spike, "## 1. What the protocol and MDK allow");
    expect(allow).toContain("`group-messaging.md:47-58`");
    expect(allow).toContain("`admin-policy-v1.md:100-102`");
    expect(allow).toContain("`joining.md:101-105`");
    expect(allow).toContain("no non-admin `new_member_commit` External Commit path");
    expect(allow).toContain("an application payload or feature-owned request flow");
    expect(allow).toContain("(`README.md:700-724`)");
    expect(allow).toContain("(`README.md:580-584`)");
    expect(part(spike, "## Sources")).toContain("`marmot-protocol/marmot` at `487afcd1`");
    expect(readFileSync("src-tauri/Cargo.lock", "utf8")).toContain("mdk?tag=v0.24.0#17ed8861");
    // The app refuses a non-admin's Add before MDK does.
    expect(readFileSync("core/crates/domain/src/api/groups.rs", "utf8")).toContain("asked.check(&group_id, rules::ensure_group_admin)");
  });

  it("puts the card's reading to Brian: a one-time group invite adds, a group link leads to a request, no approval switch", () => {
    const reading = part(spike, "## 2. The reading for Brian");
    expect(reading).toContain("| What the admin's device does | Adds the person, without asking | Shows \"Mor asks to join Familien\" with Approve and Decline; Approve adds |");
    expect(reading).toContain("| Lasts | 7 days from when it was made | Until turned off |");
    expect(reading).toContain("has no \"Approve each\nperson first\" switch");
  });

  it("answers each point the card asks to deliver", () => {
    const answers = part(spike, "## 4. Answers to the card's points");
    const rows = answers.split("\n").filter((line) => line.startsWith("| ") && !line.startsWith("| The card asks") && !line.startsWith("| ---"));
    expect(rows.map((row) => row.split(" | ")[0]?.slice(2))).toEqual([
      "How a token names a group on the admin's device",
      "What a second admin's device does",
      "What happens while no admin is online",
      "How a link is turned off",
      "What the invited person sees",
      "The build cards",
    ]);
    const groupLinks = part(protocol, "## 11. Group links (#418)");
    expect(part(groupLinks, "### 11.1 How a token names a group")).toContain("`groupIdHex`");
    expect(part(groupLinks, "### 11.6 Other devices and other admins")).toContain("**Another admin** of the group is not reached");
    expect(part(groupLinks, "### 11.6 Other devices and other admins")).toContain("**While no admin's app runs,**");
    expect(part(groupLinks, "### 11.5 Turning a link off, and when it dies")).toContain("stops being an active admin");
  });

  it("shows the invited person only the admin's profile before being added, and today's invitation after", () => {
    const sees = part(spike, "## 3. What the invited person sees");
    expect(sees).toContain("**Before being added**");
    expect(sees).toContain("No group name, picture, member faces or member count");
    expect(sees).toContain("**After being added**");
    expect(sees).toContain("\"Emil invited you to Familien · 4 members\"");
    // Today's invitation, which the note says is board 7.2.5 at the right moment.
    const newGroup = readFileSync("src/i18n/en/newGroup.ts", "utf8");
    expect(newGroup).toContain('"request-group": "{name} invited you to {group} · {members}"');
    expect(existsSync("src/features/groups/requests/Invitation.tsx")).toBe(true);
    expect(readFileSync("src/i18n/en/chats.ts", "utf8")).toContain('"system-added-by": "{actor} added {subject}"');
  });

  it("reads a group link as a profile link in the app of today, so it leads to an ordinary request", () => {
    expect(part(protocol, "### 11.1 How a token names a group")).toContain("`https://on.peoples.chat/<admin's npub>#g.<token>`");
    const token = randomBytes(16).toString("base64url");
    expect(parseLink(`${profileLink(npub)}#g.${token}`)).toStrictEqual(parseLink(profileLink(npub)));
    expect(parseLink(`${profileLink(npub)}#${token}`)).toStrictEqual({ kind: "profile", npub, token });
  });

  it("asks Brian what is his to decide, each with a recommendation where there is one", () => {
    const questions = part(spike, "## 5. Questions for Brian");
    const items = questions.split(/\n(?=\d\. \*\*)/).slice(1);
    expect(items.map((item) => /^\d\. \*\*([^*]+)\*\*/.exec(item)?.[1])).toEqual([
      "The reading",
      "The direct chat with the admin.",
      "Joining once added.",
      "\"a group\" in the link.",
      "One device per link",
      "Scope.",
    ]);
    for (const index of [1, 2, 3]) expect(items[index]).toContain("**Recommendation:**");
  });

  it("proposes build cards, each with a size and what it depends on", () => {
    const cards = part(spike, "## 6. Proposed build cards");
    const rows = cards.split("\n").filter((line) => /^\| \d+ \| /.test(line));
    expect(rows).toHaveLength(6);
    for (const row of rows) {
      const cells = row.split(" | ");
      expect(cells[2], row).toMatch(/^(S|M|L)$/);
      expect(cells[3]?.replace(/ \|$/, ""), row).not.toBe("");
    }
  });

  it("points at files of this repository that exist", () => {
    const paths = [...`${spike}\n${part(protocol, "## 11. Group links (#418)")}`.matchAll(/`((?:src|src-tauri|docs)\/[^`\s]+)`/g)]
      .map((match) => match[1] ?? "")
      // The card names the UI spec, which is not in this repository; the note says so.
      .filter((path) => path !== "docs/ui-review/peoples-chat-ui-spec.md");
    expect(paths.length).toBeGreaterThan(6);
    for (const path of paths) expect(existsSync(path), path).toBe(true);
    expect(part(spike, "## Sources")).toContain("are not in this repository");
  });
});
