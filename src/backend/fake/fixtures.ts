// SPDX-License-Identifier: AGPL-3.0-only
// What the fake knows. The people's keys are the first multiples of the curve's generator: valid, and nobody's.
import type { LinkTarget, MemberRef } from "../backend";

export const fakePeople: MemberRef[] = [
  "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5",
  "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9",
  "e493dbf1c10d80f3581e4904930b1404cc6c13900ee0758474fa94abe8c4cd13",
  "2f8bde4d1a07209355b4a7250a5c5128e88b84bddc619ab7cba8d569b240efe4",
].map((accountIdHex) => ({ memberRef: accountIdHex, accountIdHex, npub: npub(accountIdHex) }));

/** The keys of accounts made in the fake: the next multiples. */
export const newKeys = [
  "fff97bd5755eeea420453a14355235d382f6472f8568a18b2f057a1460297556",
  "5cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc",
  "2f01e5e15cca351daff3843fb70f3c2f0a1bdd05e5af888a67784ef3e10a2a01",
];

/** A public key as NIP-19 writes it (bech32, BIP-173). */
export function npub(hex: string): string {
  const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
  const bits = [...hex].map((digit) => Number.parseInt(digit, 16).toString(2).padStart(4, "0")).join("");
  const data = (bits.match(/.{1,5}/g) ?? []).map((group) => Number.parseInt(group.padEnd(5, "0"), 2));
  const prefix = [..."npub"].map((letter) => letter.charCodeAt(0));
  const head = [...prefix.map((code) => code >> 5), 0, ...prefix.map((code) => code & 31)];
  const sum = checksum([...head, ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const tail = [25, 20, 15, 10, 5, 0].map((shift) => (sum >> shift) & 31);
  return `npub1${[...data, ...tail].map((value) => alphabet[value]).join("")}`;
}

function checksum(values: number[]): number {
  const generator = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  return values.reduce((sum, value) => {
    const top = sum >> 25;
    return generator.reduce((next, part, bit) => ((top >> bit) & 1 ? next ^ part : next), ((sum & 0x1ffffff) << 5) ^ value);
  }, 1);
}

/** A link to a page, as the core says it. The fake does not read addresses: only short ones with a plain host. */
export function webLink(url: string): LinkTarget {
  const { href, host, pathname, search } = new URL(url);
  const display = host + (pathname === "/" ? "" : pathname) + search;
  return { url: href, action: { type: "confirmExternal", host: { type: "plain", host }, shownUrl: href }, display };
}
