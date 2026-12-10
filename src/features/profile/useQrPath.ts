// SPDX-License-Identifier: AGPL-3.0-only
// Translated from White Noise: whitenoise-ios/whitenoise-ios/Components/WNQRCodeCard.swift, which is handed an image
// its screen made once (Core/QRCode.swift), not one made on every redraw. Here the code of a text is made once and kept
// (#465): a screen draws it on every render, and some ask twice (whether there is a code, then the code).
import { useMemo } from "react";
import { qrPath } from "./qrCode";

type Code = ReturnType<typeof qrPath>;

/** The codes made last, newest last: a profile link, an invite, a link code; enough for every screen at once. */
const kept = new Map<string, Code>();
const keep = 8;

/** The code of `text`, made at most once while it is among the last few asked for. */
export function qrPathOf(text: string): Code {
  if (kept.has(text)) {
    const code = kept.get(text) ?? null;
    kept.delete(text);
    kept.set(text, code);
    return code;
  }
  const code = qrPath(text);
  kept.set(text, code);
  for (const oldest of kept.keys()) {
    if (kept.size <= keep) break;
    kept.delete(oldest);
  }
  return code;
}

/** The code of `text` for a component: made once per text, not on every render. */
export function useQrPath(text: string): Code {
  return useMemo(() => qrPathOf(text), [text]);
}
