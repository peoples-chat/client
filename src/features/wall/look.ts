// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. From what a link says about itself to a piece.
import type { WallBackend, WallKind, WallPiece } from "../../backend/wall";
import { loadCover, aspectOf, smallCover } from "./covers";
import { linkIn, siteOf } from "./links";
import { bytesOf } from "./bytes";

export const longest = { title: 60, by: 60, why: 110 } as const;

export type Found = Pick<WallPiece, "title" | "by" | "cover" | "size"> & { kind: WallKind | null };

/** Null: the link could not be read. */
export async function look(wall: WallBackend, url: URL): Promise<Found | null> {
  const found = await wall.lookUpLink(url.href).catch(() => null);
  if (!found) return null;
  const kind = siteOf(url)?.kind ?? found.kind;
  let { cover } = found;
  if (cover?.startsWith("data:")) {
    const type = /^data:([^;,]+)/.exec(cover)?.[1] ?? "";
    // A shop puts white around a box, which is not part of the box.
    cover = await smallCover(new Blob([bytesOf(cover)], { type }), kind === "board").catch(() => null);
  }
  let size: WallPiece["size"] = null;
  if (found.sides) {
    const [long, short, deep] = found.sides;
    await loadCover(cover);
    size = (aspectOf({ cover }) ?? 1) > 1.04 ? [long, short, deep] : [short, long, deep];
  }
  return { kind, title: found.title.slice(0, longest.title), by: found.by.slice(0, longest.by), cover, size };
}

const known = new WeakMap<WallBackend, Map<string, Promise<WallPiece | null>>>();
const mostKnown = 100;

/**
 * The thing a link in a message goes to; null when it goes to something else. Only links to a site in `links.ts` are looked up,
 * and each once.
 */
export function pieceOf(wall: WallBackend, address: string): Promise<WallPiece | null> {
  const url = linkIn(address);
  const site = siteOf(url);
  if (!url || !site || url.pathname.length < 2) return Promise.resolve(null);
  const cache = known.get(wall) ?? new Map<string, Promise<WallPiece | null>>();
  known.set(wall, cache);
  const asked =
    cache.get(url.href) ??
    look(wall, url).then((found) => {
      const kind = found?.kind ?? null;
      // A frame with no picture in it is nothing to look at.
      if (!found || kind === null || !found.title || (kind === "art" && found.cover === null)) return null;
      return { ...found, kind, id: url.href, why: "", url: url.href };
    });
  if (!cache.has(url.href)) {
    for (const oldest of cache.keys()) {
      if (cache.size < mostKnown) break;
      cache.delete(oldest);
    }
    cache.set(url.href, asked);
    // One that could not be read is asked again the next time.
    void asked.then((piece) => piece ?? cache.delete(url.href));
  }
  return asked;
}
