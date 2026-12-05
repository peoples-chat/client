// SPDX-License-Identifier: AGPL-3.0-only
// The order of "Contacts" in m-new-chat: those followed, then the others of the chats.
import { describe, expect, it } from "vitest";
import type { CachedIdentity, KnownPerson } from "../../backend/backend";
import { npubOf } from "../conversation/messages/bech32";
import { contactsFirst, identityPage, identityPages } from "./contacts";

const id = (digit: string) => digit.repeat(64);
const known = (digit: string, displayName: string): KnownPerson => ({
  accountIdHex: id(digit),
  npub: npubOf(id(digit)),
  lastActivityAt: 0,
  directChatGroupIdHex: null,
  sharedChatCount: 1,
  displayName,
  profile: null,
  pictureUrl: null,
});
const identity = (digit: string, resolvedName: string | null): [string, CachedIdentity] => [
  id(digit),
  { requestedId: id(digit), accountIdHex: id(digit), profile: null, localLabel: null, resolvedName, pictureUrl: "pic" },
];
const ids = (people: KnownPerson[]) => people.map(({ accountIdHex }) => accountIdHex[0]);

describe("contacts", () => {
  // The chats' list is by latest activity: a, b, c.
  const chats = [known("a", "Astrid"), known("b", "Bo"), known("c", "Cleo")];

  it("are the chats' people as they are, when nobody is followed", () => {
    expect(ids(contactsFirst(chats, [], new Map()))).toEqual(["a", "b", "c"]);
  });

  it("put those followed first: of the chats in their order, then the others by name, the nameless last", () => {
    const follows = [id("c"), id("e"), id("d"), id("f"), id("a").toUpperCase()];
    const names = new Map([identity("d", "Dani"), identity("e", "Bea"), identity("f", null)]);
    const people = contactsFirst(chats, follows, names);
    expect(ids(people)).toEqual(["a", "c", "e", "d", "f", "b"]);
    const bea = people[2];
    expect([bea?.displayName, bea?.npub, bea?.pictureUrl, bea?.sharedChatCount]).toEqual([
      "Bea",
      npubOf(id("e")),
      "pic",
      0,
    ]);
  });

  it("leave out a followed id that is not a key", () => {
    expect(ids(contactsFirst([], ["not a key"], new Map()))).toEqual([]);
  });

  it("ask for the names of the followed without a chat only, a page at a time", () => {
    expect(identityPages(chats, [id("a"), id("d")])).toEqual([[id("d")]]);
    const many = Array.from({ length: identityPage + 1 }, (_, index) => index.toString(16).padStart(64, "0"));
    expect(identityPages([], many).map((page) => page.length)).toEqual([identityPage, 1]);
    expect(identityPages(chats, [])).toEqual([]);
  });
});
