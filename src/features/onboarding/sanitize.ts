// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (displayName, multilineText, imageURL, isNonPublicHost)

export const maxNameLength = 80;
export const maxAboutLength = 1000;
export const maxImageUrlLength = 2048;
const scalarBudget = 8;

/** Controls but tab and line breaks, the bidirectional controls, zero-width space, BOM, line and paragraph separator. */
const unsafe = /(?![\t\n\r])\p{Cc}|[\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C\u200B\uFEFF\u2028\u2029]/gu;

/** The other characters nobody sees: format characters, and letters that are blank. */
const invisible = /\p{Cf}|[\u115F\u1160\u3164\uFFA0\u2800]/gu;

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function bounded(text: string, maxGraphemes: number): string {
  const kept = [...graphemes.segment(text)].slice(0, maxGraphemes).map(({ segment }) => segment);
  // A single grapheme can be made of any number of combining characters.
  return [...kept.join("")].slice(0, maxGraphemes * scalarBudget).join("");
}

/** A name as it is published and shown: one line of visible text. `null` when nothing is left. */
export function displayName(raw: string): string | null {
  const line = raw.replace(unsafe, "").split(/\s+/u).filter(Boolean).join(" ");
  return bounded(bounded(line, maxNameLength).replace(invisible, ""), maxNameLength) || null;
}

/** Text of several lines, with at most one blank line in a row. `null` when nothing is left. */
export function multilineText(raw: string, maxLength = maxAboutLength): string | null {
  const clean = raw
    .replace(unsafe, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return bounded(clean, maxLength) || null;
}

/** An address a picture may be shown from: HTTPS, on a public host, at the usual port. */
export function imageUrl(raw: string): string | null {
  const text = raw.trim();
  if (text === "" || new TextEncoder().encode(text).length > maxImageUrlLength) return null;
  const authority = /^https:\/\/([^/?#\\]*)/i.exec(text)?.[1];
  if (!authority || authority.includes("@") || !URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.port !== "" || isNonPublicHost(authority.replace(/:\d*$/, "")) || isNonPublicHost(url.hostname)) return null;
  return url.href;
}

export function isNonPublicHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, "");
  // White Noise accepts an IPv6 address of a public network. No media server of ours is named by one.
  if (name === "" || name === "localhost" || name.startsWith("[")) return true;
  const parts = name.split(".");
  const octets = parts.map((part) => (/^(0|[1-9]\d{0,2})$/.test(part) ? Number(part) : Number.NaN));
  if (octets.length === 4 && octets.every((octet) => octet <= 255)) return isNonPublicIPv4(octets);
  // The other spellings of an IPv4 address: 0x7f.1, 2130706433, 127.0.0.01.
  return parts.every((part) => /^(\d+|0x[0-9a-f]+)$/.test(part));
}

/** The same for a relay: one of the user's own may be named by an IPv6 address. `host` is an URL's `hostname`. */
export function isNonPublicRelayHost(host: string): boolean {
  const address = /^\[(.*)\]$/.exec(host)?.[1];
  if (address === undefined) return isNonPublicHost(host);
  const groups = ipv6Groups(address);
  return groups === null || isNonPublicIPv6(groups);
}

/** The eight groups of an address as an URL spells it, so without dots or a zone. */
function ipv6Groups(address: string): number[] | null {
  const [head = "", tail, ...more] = address.split("::");
  const groupsOf = (part: string) => (part === "" ? [] : part.split(":"));
  const before = groupsOf(head);
  const after = tail === undefined ? [] : groupsOf(tail);
  const zeros = 8 - before.length - after.length;
  if (more.length > 0 || (tail === undefined ? zeros !== 0 : zeros < 1)) return null;
  const groups = [...before, ...Array<string>(zeros).fill("0"), ...after];
  return groups.every((group) => /^[0-9a-f]{1,4}$/i.test(group)) ? groups.map((group) => Number.parseInt(group, 16)) : null;
}

type IPv6Range = [prefix: number[], length: number];

/** IANA's special-purpose ranges, and the site-local one. What embeds an IPv4 address is judged by that. */
const nonGlobalIPv6: IPv6Range[] = [
  [[0xfec0], 10],
  [[0x100, 0, 0, 0], 64],
  [[0x100, 0, 0, 1], 64],
  [[0x3fff, 0], 20],
  [[0x5f00], 16],
  [[0x64, 0xff9b, 1], 48],
  [[0x2001, 0xdb8], 32],
  [[0x2001, 0], 23],
  // Unique local, link-local, multicast.
  [[0xfc00], 7],
  [[0xfe80], 10],
  [[0xff00], 8],
];

const globalIPv6: IPv6Range[] = [
  // Teredo: judged by the addresses it embeds.
  [[0x2001, 0], 32],
  [[0x2001, 1, 0, 0, 0, 0, 0, 1], 128],
  [[0x2001, 1, 0, 0, 0, 0, 0, 2], 128],
  [[0x2001, 1, 0, 0, 0, 0, 0, 3], 128],
  [[0x2001, 3], 32],
  [[0x2001, 4, 0x112], 48],
  [[0x2001, 0x20], 28],
  [[0x2001, 0x30], 28],
];

/** ::a.b.c.d (with :: and ::1), then the mapped, the translatable and the NAT64 address. */
const embeddingIPv4: IPv6Range[] = [
  [[0, 0, 0, 0, 0, 0], 96],
  [[0, 0, 0, 0, 0, 0xffff], 96],
  [[0, 0, 0, 0, 0xffff, 0], 96],
  [[0x64, 0xff9b, 0, 0, 0, 0], 96],
];

const isIn = (groups: number[], ranges: IPv6Range[]) =>
  ranges.some(([prefix, length]) =>
    prefix.every((group, index) => {
      const unused = 16 - Math.min(16, length - index * 16);
      return (groups[index] ?? 0) >> unused === group >> unused;
    }),
  );

function isNonPublicIPv6(groups: number[]): boolean {
  if (isIn(groups, nonGlobalIPv6) && !isIn(groups, globalIPv6)) return true;
  const embedsNonPublic = (index: number, mask = 0) => {
    const high = (groups[index] ?? 0) ^ mask;
    const low = (groups[index + 1] ?? 0) ^ mask;
    return isNonPublicIPv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
  };
  if (isIn(groups, embeddingIPv4)) return embedsNonPublic(6);
  if (groups[0] === 0x2002) return embedsNonPublic(1);
  if (groups[0] === 0x2001 && groups[1] === 0) return embedsNonPublic(2) || embedsNonPublic(6, 0xffff);
  return false;
}

function isNonPublicIPv4([a = 0, b = 0, c = 0]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100) return b >= 64 && b <= 127;
  if (a === 169) return b === 254;
  if (a === 172) return b >= 16 && b <= 31;
  if (a === 192) return b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99);
  if (a === 198) return b === 18 || b === 19 || (b === 51 && c === 100);
  return a === 203 && b === 0 && c === 113;
}
