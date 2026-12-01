// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/ContentSanitizer.swift (displayName, multilineText, imageURL)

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
export function multilineText(raw: string): string | null {
  const clean = raw
    .replace(unsafe, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return bounded(clean, maxAboutLength) || null;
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

function isNonPublicHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, "");
  // White Noise accepts an IPv6 address of a public network. No media server of ours is named by one.
  if (name === "" || name === "localhost" || name.startsWith("[")) return true;
  const parts = name.split(".");
  const octets = parts.map((part) => (/^(0|[1-9]\d{0,2})$/.test(part) ? Number(part) : Number.NaN));
  if (octets.length === 4 && octets.every((octet) => octet <= 255)) return isNonPublicIPv4(octets);
  // The other spellings of an IPv4 address: 0x7f.1, 2130706433, 127.0.0.01.
  return parts.every((part) => /^(\d+|0x[0-9a-f]+)$/.test(part));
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
