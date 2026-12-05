// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Conversation/MessageBubble.swift (decodePunycodeLabel)

const maxOutput = 96;

function digitOf(code: number): number | null {
  if (code >= 48 && code <= 57) return code - 22;
  if (code >= 65 && code <= 90) return code - 65;
  return code >= 97 && code <= 122 ? code - 97 : null;
}

function adapted(delta: number, count: number, first: boolean): number {
  let rest = Math.floor(first ? delta / 700 : delta / 2);
  rest += Math.floor(rest / count);
  let k = 0;
  while (rest > 455) {
    rest = Math.floor(rest / 35);
    k += 36;
  }
  return k + Math.floor((36 * rest) / (rest + 38));
}

/** A label of a host without its `xn--` (RFC 3492). `null` when it is not valid, or longer than what is shown. */
export function decodePunycodeLabel(input: string): string | null {
  const delimiter = input.lastIndexOf("-");
  const output = delimiter < 0 ? [] : [...input.slice(0, delimiter)].map((letter) => letter.codePointAt(0) ?? 0);
  if (output.some((code) => code >= 0x80)) return null;
  let at = delimiter + 1;
  let n = 128;
  let i = 0;
  let bias = 72;
  while (at < input.length) {
    const before = i;
    let weight = 1;
    for (let k = 36; ; k += 36) {
      const digit = at < input.length ? digitOf(input.charCodeAt(at)) : null;
      if (digit === null) return null;
      at += 1;
      i += digit * weight;
      if (!Number.isSafeInteger(i)) return null;
      const threshold = k <= bias ? 1 : k >= bias + 26 ? 26 : k - bias;
      if (digit < threshold) break;
      weight *= 36 - threshold;
      if (!Number.isSafeInteger(weight)) return null;
    }
    const count = output.length + 1;
    if (count > maxOutput) return null;
    bias = adapted(i - before, count, before === 0);
    n += Math.floor(i / count);
    if (n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) return null;
    output.splice(i % count, 0, n);
    i = (i % count) + 1;
  }
  return String.fromCodePoint(...output);
}
