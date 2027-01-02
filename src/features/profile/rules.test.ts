// SPDX-License-Identifier: AGPL-3.0-only
// After whitenoise-ios: ContactNicknameTests, ProfileEditMetadataDraftTests, ProfileEditSaveTests, ProfileFollowTests,
// QRCodeTests and ContentSanitizer's profileAddress.
import jsQR from "jsqr";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserProfile } from "../../backend/backend";
import { createFakeBackend } from "../../backend/fake";
import { t } from "../../i18n";
import { fakeChat } from "../chats/fixtures";
import { presented } from "../../backend/fake/chats";
import { previewOf, titleOf } from "../chats/preview";
import { mentionNames, nameOf } from "../conversation/messages/rules";
import { npubOf } from "../conversation/messages/bech32";
import {
  followNicknames,
  nicknameOf,
  nicknameOwner,
  setNickname,
  setNicknameAccounts,
  storedNickname,
  shownName,
  useNicknames,
} from "./nicknames";
import { formatBits, qrModules, quietZone, versionBits } from "./qrCode";
import { qrArt } from "./qrArt";
import {
  canFollow,
  draftOf,
  emptyDraft,
  invalidField,
  profileAddress,
  profileLink,
  publishedProfile,
  saveFailure,
  shortAddress,
} from "./rules";

const id = (digit: string) => digit.repeat(64);

beforeEach(() => {
  localStorage.clear();
  setNicknameAccounts(null, []);
});
afterEach(() => setNicknameAccounts(null, []));

// The names are the core's: that one is made safe, belongs to one account and one person, is removed by an empty one
// and goes with its account is proved there (core/crates/domain/src/chats/people/nicknames.rs,
// identity/accounts/tests.rs). Here: the page's copy of them.
describe("a nickname", () => {
  it("is read from the core, for every account of this device", async () => {
    const { commands } = createFakeBackend();
    await commands.setNickname("OWNER-1", " Contact-A ", "Bestie");
    expect(storedNickname("owner-1", "contact-a")).toBeNull();
    await followNicknames(commands);
    expect(storedNickname("OWNER-1", "CONTACT-A ")).toBe("Bestie");
    expect(storedNickname("owner-2", "contact-a")).toBeNull();
    expect(storedNickname("owner-1", "contact-b")).toBeNull();
    // Another back end has other names.
    await followNicknames(createFakeBackend().commands);
    expect(storedNickname("owner-1", "contact-a")).toBeNull();
  });

  it("is the core's from the first start after 0.1.16, which kept it in the web view", async () => {
    const key = "contacts.nicknamesByContactKey";
    localStorage.setItem(key, JSON.stringify({ "owner-1:contact-a": "Bestie", "owner-1:contact-b": 7, broken: "x" }));
    const { commands } = createFakeBackend();
    await followNicknames(commands);
    expect(storedNickname("owner-1", "contact-a")).toBe("Bestie");
    expect(storedNickname("owner-1", "contact-b")).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    expect(await commands.nicknames()).toEqual({ "owner-1": { "contact-a": "Bestie" } });
  });

  it("is the active account's, and none of this device's own accounts has one", async () => {
    expect(nicknameOwner(null, ["aa"], "cc")).toBeNull();
    expect(nicknameOwner("aa", ["aa"], "  ")).toBeNull();
    expect(nicknameOwner("aa", ["aa", "bb"], "BB")).toBeNull();
    expect(nicknameOwner("aa", ["aa", "bb"], "cc")).toBe("aa");
    const backend = createFakeBackend();
    await followNicknames(backend.commands);
    setNicknameAccounts("aa", ["aa", "bb"]);
    expect(await setNickname("Myself", "bb")).toBe(false);
    expect(backend.calls("setNickname")).toEqual([]);
    expect(await setNickname("Bestie", "cc")).toBe(true);
    expect(backend.calls("setNickname")).toEqual([["aa", "cc", "Bestie"]]);
    expect(nicknameOf("CC")).toBe("Bestie");
    expect(nicknameOf(null)).toBeNull();
    setNicknameAccounts("bb", ["aa", "bb"]);
    expect(nicknameOf("cc")).toBeNull();
  });

  it("goes before the name the core chose, which goes before a short key", async () => {
    const backend = createFakeBackend();
    await backend.commands.setNickname("aa", "cc", "Bestie");
    await followNicknames(backend.commands);
    setNicknameAccounts("aa", ["aa"]);
    expect(shownName("CC", "Cleo")).toBe("Bestie");
    expect(shownName("dd", "Dani")).toBe("Dani");
    expect(shownName("dd", null)).toBeNull();
    expect(shownName(null, "Dani")).toBe("Dani");
  });

  it("is shown when the core has it, and not when the core could not keep it", async () => {
    const backend = createFakeBackend();
    await followNicknames(backend.commands);
    setNicknameAccounts("aa", ["aa"]);
    const drawn = vi.fn();
    const { unmount } = renderHook(() => drawn(useNicknames()));
    const kept = backend.commands.setNickname;
    backend.commands.setNickname = async () => ({ status: "error", error: { code: "notSaved" } });
    await act(async () => expect(await setNickname("Bestie", "cc")).toBe(false));
    expect(nicknameOf("cc")).toBeNull();
    backend.commands.setNickname = kept;
    backend.refuse("setNickname");
    await act(async () => expect(await setNickname("Bestie", "cc")).toBe(false));
    expect(nicknameOf("cc")).toBeNull();
    const before = drawn.mock.calls.length;
    // What is left of a name is the core's to say.
    await act(async () => expect(await setNickname("  Best \n friend ", "cc")).toBe(true));
    expect(nicknameOf("cc")).toBe("Best friend");
    expect(drawn.mock.calls.length).toBeGreaterThan(before);
    await act(async () => expect(await setNickname("   ", "cc")).toBe(true));
    expect(nicknameOf("cc")).toBeNull();
    unmount();
  });

  it("goes before the published name in chats, messages and mentions", async () => {
    const peer = id("c");
    // A window's people come named by the core, what the account calls them first (conversation/window.rs).
    const identities = () => {
      const nickname = nicknameOf(peer);
      return new Map([[peer, { accountIdHex: peer, displayName: nickname ?? "Real Name", nickname, hasCachedProfile: true }]]) as never;
    };
    // So do a window's rows (chats/list/saying.rs).
    const names = () => {
      const nickname = nicknameOf(peer);
      return { own: id("a"), nicknames: nickname ? { [peer]: nickname } : {} };
    };
    const row = (seed: Parameters<typeof fakeChat>[0]) => presented(fakeChat(seed, 1), undefined, false, names());
    const direct = () => row({ title: "Real Name", direct: true, presentation: { peerId: peer } });
    const named = () => row({ title: "Boat", direct: true, presentation: { peerId: peer, titleSource: "group" } });
    const group = () => row({ title: "Family", message: { plaintext: "Hi", sender: peer, senderDisplayName: "Real Name" } });
    const context = { ownAccountIdHex: id("a"), now: new Date(), locale: "en", t, blockedAccountIds: new Set<string>() };
    const mention = { hrp: "npub", bech32: npubOf(peer) } as const;
    const all = () => [
      titleOf(direct(), t),
      titleOf(named(), t),
      previewOf(group(), context).prefix,
      nameOf(peer, identities(), t),
      mentionNames(identities())(mention),
    ];
    expect(all()).toEqual(["Real Name", "Boat", "Real Name", "Real Name", "Real Name"]);
    await followNicknames(createFakeBackend().commands);
    setNicknameAccounts(id("a"), [id("a")]);
    await setNickname("Bestie", peer);
    // A chat that has a name of its own keeps it.
    expect(all()).toEqual(["Bestie", "Boat", "Bestie", "Bestie", "Bestie"]);
    await setNickname("", peer);
    expect(all()).toEqual(["Real Name", "Boat", "Real Name", "Real Name", "Real Name"]);
  });
});

describe("a Nostr address", () => {
  it("is a name at a public host", () => {
    expect(profileAddress(" Emil@Example.COM ")).toBe("emil@example.com");
    expect(profileAddress("_@example.com")).toBe("_@example.com");
    for (const raw of [
      null, "", "emil", "emil@", "@example.com", "a@b@example.com", "emil@localhost", "emil@127.0.0.1", "emil@10.1.1.1",
      "emil@example.1", "emil@-a.com", "emil@a..com", "em il@example.com", `${"a".repeat(65)}@example.com`,
      `emil@${"a".repeat(64)}.com`, `emil@${"a.".repeat(130)}com`,
    ]) {
      expect([raw, profileAddress(raw)]).toEqual([raw, null]);
    }
  });

  it("is shortened in the middle when it is long", () => {
    expect(shortAddress("emil@example.com")).toBe("emil@example.com");
    expect(shortAddress(`${"a".repeat(20)}@${"b".repeat(20)}.com`)).toBe(`${"a".repeat(18)}…${"b".repeat(15)}.com`);
  });
});

describe("the edited profile", () => {
  const profile: UserProfile = {
    name: "old", displayName: "Emil", about: "Hi", picture: "https://a.example/p.jpg", banner: "http://not/kept/safe",
    nip05: "emil@example.com", lud16: "emil@pay.example",
  };

  it("starts as what is published, the display name before the other", () => {
    expect(draftOf(profile)).toMatchObject({ displayName: "Emil", about: "Hi", nip05: "emil@example.com" });
    expect(draftOf({ ...profile, displayName: " " }).displayName).toBe("old");
    expect(draftOf({ ...profile, displayName: null, name: null }).displayName).toBe("");
    expect(draftOf({ ...profile, banner: "", lud16: null })).toMatchObject({ banner: null, lud16: null });
  });

  it("is published with one name, and with what the form does not show", () => {
    expect(publishedProfile({ ...draftOf(profile), displayName: "  Emil ‮ Dahl ", about: "a\n\n\n\nb ", nip05: "EMIL@example.com" })).toEqual({
      name: "Emil Dahl", displayName: "Emil Dahl", about: "a\n\nb", picture: "https://a.example/p.jpg",
      banner: "http://not/kept/safe", nip05: "emil@example.com", lud16: "emil@pay.example",
    });
    expect(publishedProfile(emptyDraft)).toEqual({
      name: null, displayName: null, about: null, picture: null, banner: null, nip05: null, lud16: null,
    });
  });

  it("is not published with a picture or an address that cannot be used, the picture first", () => {
    expect(invalidField({ ...emptyDraft, picture: "http://a.example/p.jpg", nip05: "x" })).toBe("picture");
    expect(invalidField({ ...emptyDraft, nip05: "x" })).toBe("nip05");
    expect(publishedProfile({ ...emptyDraft, nip05: "x" })).toBeNull();
    expect(invalidField({ ...emptyDraft, picture: "  ", nip05: "  " })).toBeNull();
  });

  it("says when trying again is of no use", () => {
    expect(saveFailure({ code: "EventTooLarge", artifact: "other", sizeClass: "over4Mib" })).toBe("tooLarge");
    expect(saveFailure(new Error("offline"))).toBe("publish");
  });
});

it("nobody on this device is followed", () => {
  expect(canFollow(id("a"), [id("b")])).toBe(true);
  expect(canFollow(id("a").toUpperCase(), [id("a")])).toBe(false);
  expect(canFollow("abc", [])).toBe(false);
});

describe("the code", () => {
  const link = profileLink(npubOf(id("1")));

  /** Reads a symbol back: the mask, the words in their order, and the text in them. Error correction is left out. */
  function readBack(grid: boolean[][]): string {
    const size = grid.length;
    const version = (size - 17) / 4;
    const at = (x: number, y: number) => grid[y]?.[x] === true;
    const inFunction = (x: number, y: number) =>
      (x < 9 && (y < 9 || y >= size - 8)) || (x >= size - 8 && y < 9) || x === 6 || y === 6 ||
      (version > 1 && Math.abs(x - size + 7) <= 2 && Math.abs(y - size + 7) <= 2);
    let format = 0;
    for (let bit = 0; bit < 8; bit++) if (at(size - 1 - bit, 8)) format |= 1 << bit;
    for (let bit = 8; bit < 15; bit++) if (at(8, size - 15 + bit)) format |= 1 << bit;
    const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((candidate) => formatBits(candidate) === format);
    const flips = [
      (i: number, j: number) => (i + j) % 2, (i: number) => i % 2, (_: number, j: number) => j % 3,
      (i: number, j: number) => (i + j) % 3, (i: number, j: number) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2,
      (i: number, j: number) => ((i * j) % 2) + ((i * j) % 3), (i: number, j: number) => (((i * j) % 2) + ((i * j) % 3)) % 2,
      (i: number, j: number) => (((i + j) % 2) + ((i * j) % 3)) % 2,
    ][mask ?? -1];
    if (!flips) throw new Error("no mask");
    const bits: boolean[] = [];
    const pairs = Array.from({ length: (size - 1) / 2 }, (_, pair) => size - 1 - 2 * pair).map((x) => (x <= 6 ? x - 1 : x));
    pairs.forEach((right, turn) => {
      for (let step = 0; step < size; step++) {
        const y = turn % 2 === 0 ? size - 1 - step : step;
        for (const x of [right, right - 1]) if (!inFunction(x, y)) bits.push(at(x, y) !== (flips(y, x) === 0));
      }
    });
    const words = Array.from({ length: Math.floor(bits.length / 8) }, (_, word) =>
      bits.slice(word * 8, word * 8 + 8).reduce((value, bit) => value * 2 + Number(bit), 0),
    );
    const [blocks, length] = ([[1, 16], [1, 28], [1, 44], [2, 32], [2, 43], [4, 27]] as const)[version - 1] ?? [0, 0];
    const data = Array.from({ length: blocks }, (_, block) =>
      Array.from({ length }, (_, word) => words[word * blocks + block] ?? 0),
    ).flat();
    const text = data.flatMap((word) => [word >> 4, word & 15]);
    const count = ((text[1] ?? 0) << 4) | (text[2] ?? 0);
    const bytes = Array.from({ length: count }, (_, byte) => ((text[3 + byte * 2] ?? 0) << 4) | (text[4 + byte * 2] ?? 0));
    expect(text[0]).toBe(0b0100);
    return new TextDecoder().decode(new Uint8Array(bytes));
  }

  it("has the standard's format information for level M", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((mask) => formatBits(mask).toString(2))).toEqual([
      "101010000010010", "101000100100101", "101111001111100", "101101101001011",
      "100010111111001", "100000011001110", "100111110010111", "100101010100000",
    ]);
  });

  it("says the link, and any other text it has room for", () => {
    expect(link).toBe(`https://on.peoples.chat/${npubOf(id("1"))}`);
    expect(link).toMatch(/^https:\/\/on\.peoples\.chat\/npub1[a-z0-9]{58}$/);
    expect(qrModules(link)).toHaveLength(41);
    for (const text of ["a", "Ærø", "x".repeat(14), "x".repeat(15), "x".repeat(42), "x".repeat(62), link, "x".repeat(106)]) {
      const grid = qrModules(text);
      expect(grid && readBack(grid)).toBe(text);
    }
  });

  /** Reads a symbol as a camera would: jsQR, with error correction, from a picture of it. */
  function scanned(grid: boolean[][]): string | null {
    const scale = 4;
    const size = (grid.length + 2 * quietZone) * scale;
    const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
    grid.forEach((row, y) =>
      row.forEach((on, x) => {
        if (!on) return;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const at = (((y + quietZone) * scale + dy) * size + (x + quietZone) * scale + dx) * 4;
            pixels.fill(0, at, at + 3);
          }
        }
      }),
    );
    return jsQR(pixels, size, size)?.data ?? null;
  }

  /** Reads the drawing of a code as a camera would: its outlines filled dark, `scale` pixels to a module. */
  function scannedArt(text: string, scale: number): string | null {
    const code = qrArt(text);
    if (!code) return null;
    const size = code.size * scale;
    const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
    for (const [path, evenOdd] of [[code.marks, false], [code.rings, true]] as const) {
      const crossings: (readonly [number, number])[][] = Array.from({ length: size }, () => []);
      for (const part of path.split("Z").filter(Boolean)) {
        const numbers = (part.match(/-?[\d.]+/g) ?? []).map((n) => Number(n) * scale);
        const outline = Array.from({ length: numbers.length / 2 }, (_, i) => [numbers[i * 2] ?? 0, numbers[i * 2 + 1] ?? 0] as const);
        outline.forEach(([x1, y1], i) => {
          const [x2, y2] = outline[(i + 1) % outline.length] ?? [x1, y1];
          for (let y = Math.floor(Math.min(y1, y2)); y <= Math.max(y1, y2); y++) {
            const row = y + 0.5;
            if (y1 <= row !== y2 <= row) crossings[y]?.push([x1 + ((row - y1) / (y2 - y1)) * (x2 - x1), y2 > y1 ? 1 : -1]);
          }
        });
      }
      crossings.forEach((row, y) => {
        row.sort(([a], [b]) => a - b);
        let winding = 0;
        row.forEach(([from, way], i) => {
          winding += evenOdd ? 1 : way;
          if (evenOdd ? winding % 2 === 0 : winding === 0) return;
          for (let x = Math.round(from); x < Math.round(row[i + 1]?.[0] ?? from); x++) pixels.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3);
        });
      });
    }
    // A camera is never sharp to the pixel: each is the middle of the 25 around it.
    const seen = pixels.map((value, at) => {
      if (at % 4 === 3) return value;
      let sum = 0;
      for (const dy of [-2, -1, 0, 1, 2]) for (const dx of [-2, -1, 0, 1, 2]) sum += pixels[at + (dy * size + dx) * 4] ?? 255;
      return sum / 25;
    });
    return jsQR(seen, size, size)?.data ?? null;
  }

  it("is still read by a camera, cut in lino", () => {
    for (const text of [link, profileLink(npubOf(id("2"))), profileLink(npubOf(id("3"))), "https://on.peoples.chat/i/abc", "x".repeat(62), "x".repeat(106)]) {
      // As large as it is in a frame of our scanner (frames.ts).
      expect(scannedArt(text, 8), `${text.length} letters`).toBe(text);
    }
  });

  it("has the standard's version information from version 7", () => {
    expect(versionBits(7).toString(16)).toBe("7c94");
    expect(versionBits(8).toString(16)).toBe("85bc");
    expect(versionBits(9).toString(16)).toBe("9a99");
  });

  it("is read by a scanner in every size, up to a password-protected key", () => {
    const key = `ncryptsec1${"qpzry9x8gf2tvdw0s3jn54khce6mua7l".repeat(6)}`.slice(0, 162);
    // The largest text of each version from 1 to 9, and a key of NIP-49's length.
    for (const length of [14, 26, 42, 62, 84, 106, 122, 152, 180]) {
      const text = "k".repeat(length);
      const grid = qrModules(text);
      expect(grid).toHaveLength(17 + 4 * ([14, 26, 42, 62, 84, 106, 122, 152, 180].indexOf(length) + 1));
      expect(grid && scanned(grid)).toBe(text);
    }
    const grid = qrModules(key);
    expect(grid).toHaveLength(53);
    expect(grid && scanned(grid)).toBe(key);
    expect(scanned(qrModules(link) ?? [])).toBe(link);
  });

  // The core reads it as the profile again (core/crates/rules/src/links_tests.rs).
  it("is the web link, as written and as scanned (#1114)", () => {
    expect(link).toBe(`https://on.peoples.chat/${npubOf(id("1"))}`);
    expect(scanned(qrModules(link) ?? [])).toBe(link);
    for (const digit of "0123456789abcdef") {
      const other = npubOf(id(digit));
      expect(profileLink(other), other).toBe(`https://on.peoples.chat/${other}`);
    }
  });

  it("is none for text that is too long", () => {
    expect(qrModules("x".repeat(181))).toBeNull();
    expect(qrArt("x".repeat(181))).toBeNull();
  });

  it("has white around it", () => {
    const code = qrArt(link);
    expect(code?.size).toBe(41 + 2 * quietZone);
    // An edge cut by hand wavers, by less than half a module.
    for (const path of [code?.marks, code?.rings]) {
      const numbers = (path?.match(/-?[\d.]+/g) ?? []).map(Number);
      expect(Math.min(...numbers)).toBeGreaterThan(quietZone - 0.4);
      expect(Math.max(...numbers)).toBeLessThan(41 + quietZone + 0.4);
    }
  });
});
