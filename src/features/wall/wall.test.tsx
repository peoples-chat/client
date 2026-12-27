// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";
import { createFakeWall } from "../../backend/fake/wall";
import { mostUp, type WallPiece, wallKinds } from "../../backend/wall";
import { guess, linkIn, siteOf, sites } from "./links";
import { pieceOf } from "./look";
import { chatSize, dimensions, hang } from "./things";
import { linkToThing } from "./WallSection";

const piece = (id: string, more: Partial<WallPiece> = {}): WallPiece => ({ id, kind: "music", title: "x", by: "", why: "", url: null, cover: null, size: null, ...more });

describe("links", () => {
  it("finds the link among words, always https, and none with a name, a password or a port", () => {
    expect(linkIn("listen! http://x.bandcamp.com/album/y")?.href).toBe("https://x.bandcamp.com/album/y");
    expect(linkIn("steampowered.com/app/1")?.href).toBe("https://steampowered.com/app/1");
    for (const bad of ["", "hello", "javascript:alert(1)", "https://a:b@imdb.com/", "https://imdb.com:8080/", "https://localhost/"]) expect(linkIn(bad), bad).toBeNull();
  });

  it("knows a site by its whole name, not by how it ends", () => {
    expect(siteOf(linkIn("https://www.imdb.com/title/tt1"))?.kind).toBe("film");
    expect(siteOf(linkIn("https://notimdb.com/title/tt1"))).toBeNull();
    for (const kind of wallKinds) expect(sites.some((site) => site.kind === kind), kind).toBe(true);
  });

  it("guesses from the address when the page cannot be read", () => {
    expect(guess(new URL("https://some-band.bandcamp.com/album/first-record"))).toEqual({ title: "First record", by: "Some band" });
  });

  it("takes the first link in a message that goes to a thing", () => {
    expect(linkToThing(["https://dr.dk/", "https://www.imdb.com/title/tt1"])).toBe("https://www.imdb.com/title/tt1");
    expect(linkToThing(["https://dr.dk/"])).toBeNull();
  });
});

describe("a link in a chat", () => {
  it("is looked up once, and only when it goes to a site the wall knows", async () => {
    const wall = createFakeWall();
    const asked = vi.spyOn(wall, "lookUpLink");
    expect(await pieceOf(wall, "https://dr.dk/nyheder")).toBeNull();
    expect(asked).not.toHaveBeenCalled();
    const go = "https://boardgamegeek.com/boardgame/188/go";
    const [one, two] = await Promise.all([pieceOf(wall, go), pieceOf(wall, go)]);
    expect(one).toMatchObject({ kind: "board", title: "Go", url: go });
    expect(two).toBe(one);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("stays a link when it cannot be read, and is asked again the next time", async () => {
    const wall = createFakeWall();
    const asked = vi.spyOn(wall, "lookUpLink").mockRejectedValue(new Error("offline"));
    for (let i = 0; i < 2; i++) expect(await pieceOf(wall, "https://www.imdb.com/title/tt1")).toBeNull();
    expect(asked).toHaveBeenCalledTimes(2);
  });
});

describe("how it hangs", () => {
  it("keeps to the wall, one thing never over another, and at most five", () => {
    const pieces = wallKinds.map((kind) => piece(kind, { kind }));
    for (const width of [280, 350, 420]) {
      const { hung, height } = hang([...pieces, ...pieces], width, () => null);
      expect(hung).toHaveLength(mostUp);
      for (const one of hung) {
        expect(one.x).toBeGreaterThanOrEqual(0);
        expect(one.x + one.width).toBeLessThanOrEqual(width + 0.01);
        expect(one.y + one.height).toBeLessThanOrEqual(height);
        for (const other of hung) {
          if (other === one) continue;
          const apart = one.x + one.width <= other.x || other.x + other.width <= one.x || one.y + one.height <= other.y || other.y + other.height <= one.y;
          expect(apart).toBe(true);
        }
      }
    }
  });

  it("gives a game's box its own sides, and a frame its picture's", () => {
    const box = dimensions({ kind: "board", size: [30, 20, 5] }, null);
    const square = dimensions({ kind: "board", size: null }, null);
    expect(box.width).toBeGreaterThan(square.width);
    expect(box.height).toBeLessThan(square.height);
    expect(dimensions({ kind: "art", size: null }, 2).width).toBeGreaterThan(dimensions({ kind: "art", size: null }, 0.5).width);
  });

  it("is never taller in a chat than there is room for", () => {
    for (const kind of wallKinds) for (const aspect of [null, 0.5, 1, 2]) expect(chatSize(piece("a", { kind }), aspect).height).toBeLessThan(233);
  });
});
