// SPDX-License-Identifier: AGPL-3.0-only
// The print a person or a group has while they have no picture: a pattern and an ink, always the same for a key.

/** src/styles/print.css has a mask for each (design/print/edges.ts draws them). */
export const patterns = ["moons", "seeds", "burst", "weave", "gems", "ripple", "dots", "comb"] as const;
/** Never yellow, nor black on yellow: they mean radio (UI spec U15). */
export const inks = ["plum", "hello", "leaf", "ember", "coal"] as const;
/** What a person can choose from. Yellow is there too: it is their own choice then, and the app never says radio with a stamp. */
export const pickableInks = ["leaf", "hello", "plum", "sun", "coal", "ember"] as const;
export type Ink = (typeof pickableInks)[number];

export interface Stamp {
  pattern: (typeof patterns)[number];
  ink: Ink;
}

/** Which of `count` a public key has: FNV-1a over its UTF-8 bytes, the same on every device. */
export function paletteIndex(publicKey: string, count: number): number {
  let hash = 14_695_981_039_346_656_037n;
  for (const byte of new TextEncoder().encode(publicKey)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1_099_511_628_211n);
  }
  return Number(hash % BigInt(count));
}

export function stampOf(key: string): Stamp {
  // By way of a prime: the hash's lowest bits alone are the same for keys that repeat a character.
  const index = paletteIndex(key, 7919) % (patterns.length * inks.length);
  return {
    pattern: patterns[index % patterns.length] ?? "burst",
    ink: inks[Math.floor(index / patterns.length)] ?? "plum",
  };
}
