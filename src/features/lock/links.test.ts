// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-android's core/ChatLinkTest.kt and whitenoise-ios/whitenoise-iosTests/
// DeepLinkTests.swift. The schemes are ours.
import { describe, expect, it } from "vitest";
import { npubOf } from "../conversation/messages/bech32";
import { profileLink } from "../profile/rules";
import { chatDestination, inviteOf, parseLink, scannedPerson, scannedProfile } from "./links";

// The test vectors of NIP-19.
const npub = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";
const hex = "7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e";
const nprofile =
  "nprofile1qqsrhuxx8l9ex335q7he0f09aej04zpazpl0ne2cgukyawd24mayt8gpp4mhxue69uhhytnc9e3k7mgpz4mhxue69uhkg6nzv9ejuumpv34kytnrdaksjlyr9p";
const ofNprofile = npubOf("3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d");
const group = "0123456789abcdef0123456789abcdef";

const profile = { kind: "profile", npub };
const chat = { kind: "chat", groupIdHex: group };

describe("links to people", () => {
  it.each([
    `https://on.peoples.chat/${npub}`,
    `https://on.peoples.chat/${npub}/`,
    `https://on.peoples.chat/${npub}?from=qr#top`,
    `HTTPS://ON.PEOPLES.CHAT/${npub}`,
    `peopleschat://profile/${npub}`,
    `peopleschat://${npub}`,
    `marmot://profile/${npub}`,
    `marmot://profile/${npub}?from=qr`,
    `marmot://profile/${hex}`,
    `MARMOT://PROFILE/${npub}`,
    `marmot:profile/${npub}`,
    `marmot://${npub}`,
    `nostr:${npub}`,
    `NOSTR:${npub.toUpperCase()}`,
    npub,
    npub.toUpperCase(),
    hex.toUpperCase(),
    `  ${npub} \n`,
  ])("%s", (link) => {
    expect(parseLink(link)).toEqual(profile);
    expect(scannedProfile(link)).toBe(npub);
  });

  it.each([
    nprofile,
    `nostr:${nprofile}`,
    `https://on.peoples.chat/${nprofile}`,
    `marmot://profile/${nprofile}`,
    `peopleschat://profile/${nprofile}`,
  ])("leave out the relays somebody put into %s", (link) => {
    expect(parseLink(link)).toEqual({ kind: "profile", npub: ofNprofile });
  });

  it("are read as this app writes them", () => {
    expect(parseLink(profileLink(npub))).toEqual(profile);
  });

  // docs/invite-protocol.md, section 2: the `#` part is a token only when it is exactly 22 characters of base64url.
  describe("with an invite's token", () => {
    const token = "Ab-_0123456789abcdefgh";

    it.each([
      `https://on.peoples.chat/${npub}#${token}`,
      `https://on.peoples.chat/${npub}/?from=qr#${token}`,
      ` https://on.peoples.chat/${npub}#${token}\n`,
    ])("carry it: %s", (link) => {
      expect(parseLink(link)).toEqual({ ...profile, token });
      expect(inviteOf(link)).toEqual({ npub, token });
      // A scanned code is the person, as it was.
      expect(scannedProfile(link)).toBe(npub);
    });

    it("carry it with an nprofile too", () => {
      expect(inviteOf(`https://on.peoples.chat/${nprofile}#${token}`)).toEqual({ npub: ofNprofile, token });
    });

    it.each([
      `https://on.peoples.chat/${npub}#${token}x`,
      `https://on.peoples.chat/${npub}#${token.slice(1)}`,
      `https://on.peoples.chat/${npub}#${token.slice(1)}=`,
      `https://on.peoples.chat/${npub}#${token.slice(1)}+`,
      `https://on.peoples.chat/${npub}##${token}`,
    ])("are profile links when the # part is no token: %s", (link) => {
      expect(parseLink(link)).toEqual(profile);
      expect(inviteOf(link)).toBeNull();
    });

    it.each([
      `peopleschat://profile/${npub}#${token}`,
      `marmot://${npub}#${token}`,
      `nostr:${npub}#${token}`,
      `https://example.com/${npub}#${token}`,
    ])("come only on the web link: %s", (link) => {
      expect(inviteOf(link)).toBeNull();
    });
  });

  // docs/invite-protocol.md, section 2: the `#` part is a token only when it is 22 characters of base64url.
  const webToken = "AbCdEfGhIjKlMnOpQrSt-_";
  it.each([`https://on.peoples.chat/${npub}#${webToken}`, `https://on.peoples.chat/${npub}?from=qr#${webToken}`])(
    "carry the invite of %s",
    (link) => {
      expect(parseLink(link)).toStrictEqual({ kind: "profile", npub, token: webToken });
      expect(scannedPerson(link)).toStrictEqual({ kind: "profile", npub, token: webToken });
      expect(scannedProfile(link)).toBe(npub);
    },
  );

  it.each([
    `https://on.peoples.chat/${npub}`,
    `https://on.peoples.chat/${npub}#`,
    `https://on.peoples.chat/${npub}#${webToken.slice(1)}`,
    `https://on.peoples.chat/${npub}#${webToken}A`,
    `https://on.peoples.chat/${npub}#${webToken.slice(1)}=`,
    `https://on.peoples.chat/${npub}#${webToken.slice(1)}+`,
    `https://on.peoples.chat/${npub}#${webToken}#${webToken}`,
    `peopleschat://profile/${npub}#${webToken}`,
    `marmot://profile/${npub}#${webToken}`,
  ])("carry no invite in %s, and open the profile", (link) => {
    expect(parseLink(link)).toStrictEqual(profile);
  });

  it.each([
    "",
    "not a link",
    `${npub.slice(0, -1)}q`,
    `marmot://profile/${npub.slice(0, -1)}`,
    "marmot://profile/",
    "marmot://",
    `marmot://profile/nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5`,
    "nostr:nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5",
    "nostr:note1fntxtkcy9pjwucqwa9mddn7v03wwwsu9j330jj350nvhpky2tuaspk6nqc",
    `marmot://user@profile/${npub}`,
    `marmot://profile:80/${npub}`,
    `marmot://${npub}/more`,
    `marmot://profile/${npub}/anything`,
    `marmot://profile/${npub}/${npub}`,
    `peopleschat://profile/${npub}/more?from=qr`,
    `marmot:profile/${npub}/more`,
    `darkmatter://profile/${npub}`,
    `javascript:${npub}`,
    `http://on.peoples.chat/${npub}`,
    `https://on.peoples.chat/${hex}`,
    `https://on.peoples.chat/profile/${npub}`,
    `https://on.peoples.chat/`,
    `https://peoples.chat/${npub}`,
    `https://on.peoples.chat.example.com/${npub}`,
    `https://example.com/on.peoples.chat/${npub}`,
    `https://on.peoples.chat@example.com/${npub}`,
    `https://example.com@on.peoples.chat/${npub}`,
    `https://on.peoples.chat:8443/${npub}`,
    `https://on.peoples.chat/chat/${group}`,
    ` ${" ".repeat(4096)}${npub}`,
  ])("are nothing else: %s", (link) => {
    expect(parseLink(link)).toBeNull();
    expect(scannedProfile(link)).toBeNull();
  });
});

describe("links to chats", () => {
  it.each([
    `marmot://chat/${group}`,
    `peopleschat://chat/${group}`,
    `MARMOT://CHAT/${group.toUpperCase()}`,
    `marmot:chat/${group}`,
    `marmot://chat/${group}?source=share`,
    `marmot://chat/${group}#top`,
    `marmot://chat/${group}/`,
    `  marmot://chat/${group} \n`,
    `marmot:chat/${group}?source=share`,
  ])("%s", (link) => {
    expect(parseLink(link)).toEqual(chat);
    // A code of a chat is nobody's profile.
    expect(scannedProfile(link)).toBeNull();
  });

  it("take the longest group id MDK has", () => {
    const longest = "ab".repeat(255);
    expect(parseLink(`marmot://chat/${longest}`)).toEqual({ kind: "chat", groupIdHex: longest });
  });

  it.each([
    "marmot://chat",
    "marmot://chat/",
    "marmot:chat",
    "marmot://chat/abc",
    `marmot://chat/zz${group}`,
    `marmot://chat/${"ab".repeat(256)}`,
    `marmot://chat/${group}/extra`,
    `marmot://chat/${group}/${group}`,
    `marmot://chat/0x${group}`,
    "marmot://chat/%30%31",
    `marmot://chat/${group} space`,
    `marmot://user@chat/${group}`,
    `marmot://chat:80/${group}`,
    "peopleschat:chat/not-hex",
  ])("never open another chat: %s", (link) => {
    expect(parseLink(link)).toEqual({ kind: "malformedChat" });
  });

  it.each([`marmot://chats/${group}`, `marmot://chatroom/${group}`, `https://chat/${group}`, `chat/${group}`])(
    "are nothing else: %s",
    (link) => {
      expect(parseLink(link)).toBeNull();
    },
  );
});

describe("the account a chat opens in", () => {
  it("is none when nobody has the chat", () => {
    expect(chatDestination([], "a")).toEqual({ kind: "notFound" });
    expect(chatDestination([], null)).toEqual({ kind: "notFound" });
  });

  it("is the active one when it has it, also among others", () => {
    expect(chatDestination(["a", "b", "c"], "b")).toEqual({ kind: "open", accountRef: "b" });
  });

  it("is the only other one", () => {
    expect(chatDestination(["a"], "b")).toEqual({ kind: "open", accountRef: "a" });
    expect(chatDestination(["a"], null)).toEqual({ kind: "open", accountRef: "a" });
  });

  it("is the user's choice of several others", () => {
    expect(chatDestination(["a", "c"], "b")).toEqual({ kind: "choose", accountRefs: ["a", "c"] });
  });
});
