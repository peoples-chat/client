// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source: White Noise has no invite links. docs/invite-protocol.md (#390) is a protocol note, not code: this
// checks that it settles the two links, the token, its message and acceptance, cites MDK for both confirmations with the
// test that proves them, and answers each limit or asks Brian.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fakePeople } from "./backend/fake/fixtures";
import { profileLink } from "./features/profile/rules";

const doc = readFileSync("docs/invite-protocol.md", "utf8");
const headings = doc.split("\n").filter((line) => line.startsWith("## "));
const section = (prefix: string) => {
  const start = doc.indexOf(`\n## ${prefix}`);
  expect(start, prefix).toBeGreaterThan(-1);
  const end = doc.indexOf("\n## ", start + 1);
  return doc.slice(start, end === -1 ? undefined : end);
};
const npub = fakePeople[0]?.npub ?? "";

describe("the invite protocol note", () => {
  it("has its parts in order", () => {
    expect(headings).toEqual([
      "## 1. Summary",
      "## 2. The two links",
      "## 3. Confirmed in MDK",
      "## 4. The token",
      "## 5. How it travels",
      "## 6. Acceptance",
      "## 7. The token message never shows",
      "## 8. Limits and questions for Brian",
      "## 9. What the next cards need",
      "## 10. Sources",
      "## 11. Group links (#418)",
    ]);
    for (const [, anchor] of doc.matchAll(/\]\(#([^)]+)\)/g)) {
      const slug = (heading: string) => heading.slice(3).toLowerCase().replace(/[^a-z0-9 -]/g, "").replace(/ /g, "-");
      expect(headings.map(slug), anchor).toContain(anchor);
    }
  });

  it("settles the two links: the profile link leads to a request, the invite link is one person, once, 7 days, and can be turned off", () => {
    const links = section("2. The two links");
    expect(links).toContain("| Form | `https://on.peoples.chat/<npub>` | `https://on.peoples.chat/<npub>#<token>` |");
    expect(links).toContain("| Lasts | For ever | 7 days from when it was made |");
    expect(links).toContain("| Who can use it | Anyone, any number of times | One person, once |");
    expect(links).toContain("| Turned off | Cannot be | Can be, by the inviter, at any time |");
    expect(links).toContain("| What the inviter sees | A request | The chat, accepted by the inviter's app |");
    // The profile link is what the app shares today.
    expect(profileLink(npub)).toBe(`https://on.peoples.chat/${npub}`);
  });

  it("makes a token of 16 random bytes that is 22 characters of base64url, which the link's rule reads", () => {
    const token = section("4. The token");
    expect(token).toContain("16 bytes");
    expect(token).toContain("22 characters");
    expect(token).toContain("base64url");
    expect(section("2. The two links")).toContain("exactly 22 characters of `A`–`Z`, `a`–`z`, `0`–`9`, `-`\n  and `_`");
    for (let attempt = 0; attempt < 64; attempt += 1) {
      expect(randomBytes(16).toString("base64url")).toMatch(/^[A-Za-z0-9_-]{22}$/);
    }
    // The link's rule reads the token that was made (#392); anything else after the `#` leaves the profile link.
    const rules = readFileSync("core/crates/rules/src/links_tests.rs", "utf8");
    expect(rules).toContain("fn a_web_link_carries_an_invite_s_token()");
    expect(rules).toContain("fn a_link_is_the_profile_s_when_its_hash_part_is_no_token()");
    expect(readFileSync("core/crates/domain/src/session/links.rs", "utf8")).toContain(
      "fn the_link_of_an_invite_the_core_makes_is_read_as_that_invite()",
    );
  });

  it("says where the inviter's app keeps the token, and that the # part never reaches a server", () => {
    const token = section("4. The token");
    expect(token).toContain("**Kept** only on the inviter's device that made it");
    expect(token).toContain("`invites.json`");
    expect(token).toContain("RFC 3986");
    expect(token).toContain("must not read `location.hash`");
    expect(existsSync("core/crates/domain/src/notify/preferences.rs")).toBe(true);
  });

  it("sends the token as a message of kind 9910, which nothing in Marmot or MDK claims", () => {
    const travels = section("5. How it travels");
    expect(travels).toContain("inner event, kind 9910, tags []");
    expect(travels).toContain('content: {"v":1,"token":"<22 characters>"}');
    const free = section("3. Confirmed in MDK");
    expect(free).toContain("**Kind 9910 is free.**");
    expect(free).toContain("`marmot/foundation/registries.md:109-144` at `03f0cff2`");
    expect(free).toContain("#349 registers it with Marmot");
    // The app's own kinds today: call signals are 10.
    expect(readFileSync("core/crates/calls/src/signal.rs", "utf8")).toMatch(/pub const KIND: u16 = 10;/);
  });

  it("confirms both MDK facts with file and line, and names the test that proves them, which exists", () => {
    const mdk = section("3. Confirmed in MDK");
    expect(mdk).toContain("**A device reads the messages of a chat whose invitation it has not accepted.**");
    expect(mdk).toContain("`marmot-app/README.md:480-482`");
    expect(mdk).toContain("`marmot-app/src/runtime/mod.rs:3463-3471`");
    expect(mdk).toContain("**A message of a custom kind is sent and received in such a chat.**");
    expect(mdk).toContain("`marmot-app/src/runtime/mod.rs:3699-3719`");
    expect(mdk).toContain("`marmot-app/src/messages/intents.rs:729-758`");
    expect(mdk).toContain("`storage-sqlite/src/app/chat_list.rs:1308-1331`");
    const test = "a_message_of_the_apps_own_kind_is_read_before_the_chat_is_accepted";
    expect(mdk).toContain(`\`${test}\` in \`core/crates/domain/tests/two_clients.rs\``);
    expect(readFileSync("core/crates/domain/tests/two_clients.rs", "utf8")).toContain(`async fn ${test}()`);
    // The pinned MDK is the one cited.
    expect(readFileSync("src-tauri/Cargo.lock", "utf8")).toContain("mdk?tag=v0.24.0#17ed8861");
  });

  it("accepts by itself only for an own, unused, not turned off token under 7 days old, from the other person of a request of two", () => {
    const acceptance = section("6. Acceptance");
    const rules = acceptance.split("\n").filter((line) => /^\d\. /.test(line));
    expect(rules).toHaveLength(5);
    expect(rules[0]).toContain("`pending_confirmation`");
    expect(rules[1]).toContain("a chat of two");
    expect(rules[2]).toContain("sender is that other account");
    expect(acceptance).toContain("(`welcomer_account_id_hex`)");
    expect(acceptance).toContain("it is `open`: not used and\n   not turned off");
    expect(acceptance).toContain("604 800 seconds");
    expect(acceptance).toContain("**Everything else stays an ordinary request,**");
  });

  it("keeps the token message out of the conversation, the preview, the unread count and notifications, as call signals", () => {
    const hidden = section("7. The token message never shows");
    for (const row of ["| Conversation |", "| Chat list preview |", "| Unread count |", "| Search |", "| Notification and push |"]) {
      expect(hidden).toContain(row);
    }
    expect(hidden).toContain("`calls::is_call_signal`");
    expect(readFileSync("core/crates/domain/src/conversation/window.rs", "utf8")).toContain("crate::calls::is_call_signal(");
    expect(readFileSync("core/crates/domain/src/conversation/search/mod.rs", "utf8")).toContain("record.kind == CHAT_MESSAGE_KIND");
  });

  it("answers each of the four limits, or asks Brian", () => {
    const limits = section("8. Limits and questions for Brian");
    const items = limits.split(/\n(?=\d\. \*\*)/).slice(1);
    expect(items.map((item) => /^\d\. \*\*([^*]+)\*\*/.exec(item)?.[1])).toEqual([
      "The inviter's app has to run to accept.",
      "Only the device that made the link knows the token.",
      "The joiner cannot tell a good token from a used one.",
      "A White Noise device of the same profile shows the token message as an \"Unsupported\" card.",
    ]);
    for (const item of items) {
      expect(item).toMatch(/\*\*(Answered|Recommendation)/);
      expect(item).toContain("**Question for Brian:**");
    }
    expect(items[0]).toContain("**Answered: only the app, when it runs or opens.**");
    expect(items[2]).toContain('"Emil invited you. Say hello."');
  });

  it("points at files that exist, and at the plan for the page", () => {
    expect(doc).toContain("[invite-links.md](invite-links.md)");
    // MDK's own docs folder is cited as "in MDK"; every other path is this repository's.
    const paths = [...doc.matchAll(/`((?:src|src-tauri|docs)\/[^`\s]+)`/g)]
      .map((match) => match[1] ?? "")
      .filter((path) => !path.startsWith("docs/integration/"));
    expect(paths.length).toBeGreaterThan(8);
    for (const path of paths) expect(existsSync(path), path).toBe(true);
  });
});
