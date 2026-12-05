// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/Shared/NostrProfileReference.swift
// The public key an `npub`, an `nprofile` or hex names. A wrong checksum names nobody.

const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const maxReferenceLength = 4096;

function checksum(values: number[]): number {
  const generator = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  return values.reduce((sum, value) => {
    const top = sum >> 25;
    return generator.reduce((next, part, bit) => ((top >> bit) & 1 ? next ^ part : next), ((sum & 0x1ffffff) << 5) ^ value);
  }, 1);
}

function expanded(prefix: string): number[] {
  const codes = [...prefix].map((letter) => letter.charCodeAt(0));
  return [...codes.map((code) => code >> 5), 0, ...codes.map((code) => code & 31)];
}

function decode(raw: string): { prefix: string; data: number[] } | null {
  const lower = raw.toLowerCase();
  if (raw.length > maxReferenceLength || (raw !== lower && raw !== raw.toUpperCase())) return null;
  const separator = lower.lastIndexOf("1");
  const prefix = lower.slice(0, separator);
  const values = [...lower.slice(separator + 1)].map((letter) => alphabet.indexOf(letter));
  if (separator < 1 || values.length < 6 || values.includes(-1) || !/^[\x21-\x7e]+$/.test(prefix)) return null;
  return checksum([...expanded(prefix), ...values]) === 1 ? { prefix, data: values.slice(0, -6) } : null;
}

/** Regroups 5-bit values into bytes. What is left over has to be nothing. */
function bytesOf(values: number[]): number[] | null {
  const bytes: number[] = [];
  let pending = 0;
  let bits = 0;
  for (const value of values) {
    pending = ((pending << 5) | value) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((pending >> bits) & 0xff);
    }
  }
  return bits < 5 && (pending & ((1 << bits) - 1)) === 0 ? bytes : null;
}

const hexOf = (bytes: number[]) => bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");

function profileKey(bytes: number[]): number[] | null {
  let key: number[] | null = null;
  let at = 0;
  while (at + 2 <= bytes.length) {
    const [type = 0, length = 0] = bytes.slice(at, at + 2);
    const value = bytes.slice(at + 2, at + 2 + length);
    if (value.length < length) return null;
    if (type === 0) {
      if (length !== 32 || key) return null;
      key = value;
    }
    at += 2 + length;
  }
  return at === bytes.length ? key : null;
}

/** The account id of an `npub` or `nprofile`. */
export function publicKeyOf(reference: string): string | null {
  const decoded = decode(reference.trim());
  const bytes = decoded && bytesOf(decoded.data);
  if (!decoded || !bytes) return null;
  if (decoded.prefix === "npub") return bytes.length === 32 ? hexOf(bytes) : null;
  const key = decoded.prefix === "nprofile" ? profileKey(bytes) : null;
  return key && hexOf(key);
}

export function npubOf(accountIdHex: string): string {
  const bits = [...accountIdHex].map((digit) => Number.parseInt(digit, 16).toString(2).padStart(4, "0")).join("");
  const data = (bits.match(/.{1,5}/g) ?? []).map((group) => Number.parseInt(group.padEnd(5, "0"), 2));
  const sum = checksum([...expanded("npub"), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const tail = [25, 20, 15, 10, 5, 0].map((shift) => (sum >> shift) & 31);
  return `npub1${[...data, ...tail].map((value) => alphabet[value]).join("")}`;
}

/** The `npub` of whom a reference names, in any of the three forms. Relays it names are left out: nobody chose them. */
export function profileNpub(reference: string): string | null {
  const text = reference.trim();
  if (/^[0-9a-f]{64}$/i.test(text)) return npubOf(text.toLowerCase());
  const key = publicKeyOf(text);
  return key && npubOf(key);
}
