// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Walls for the browser and the tests, kept in memory: the front end's only back end until there is a
// real one (docs/wall-plan.md). Every work here is old enough to be anyone's; the pictures are only served by the dev server.
import type { FoundLink, OwnWall, WallBackend, WallKind, WallPiece } from "../wall";
import { fakePeople } from "./fixtures";

const picture = (name: string) => `/tests/browser/wall/${name}.webp`;
const piece = (id: string, kind: WallKind, title: string, by: string, more: Partial<WallPiece> = {}): WallPiece => ({
  id,
  kind,
  title,
  by,
  why: "",
  url: null,
  cover: null,
  size: null,
  ...more,
});

/** By the place of their owner in `fakePeople`; the first is oneself. */
const walls: WallPiece[][] = [
  [],
  [
    piece("ana-1", "music", "Peer Gynt", "Edvard Grieg", { why: "The morning one. Every single morning", url: "https://music.apple.com/us/album/peer-gynt/1" }),
    piece("ana-2", "film", "A Trip to the Moon", "Georges Méliès", { cover: picture("moon"), why: "They built all of that by hand", url: "https://www.imdb.com/title/tt0000417/" }),
    piece("ana-3", "board", "Go", "Nobody knows", { size: [45, 42, 6], why: "I lose to my grandmother every Sunday", url: "https://boardgamegeek.com/boardgame/188/go" }),
    piece("ana-4", "art", "Sunlight in the Blue Room", "Anna Ancher", { cover: picture("anna"), why: "I had this as a postcard on the fridge for years", url: "https://commons.wikimedia.org/wiki/File:Anna_Ancher" }),
    piece("ana-5", "book", "Alice's Adventures in Wonderland", "Lewis Carroll", { cover: picture("alice"), url: "https://www.gutenberg.org/ebooks/11" }),
  ],
  [piece("ben-1", "game", "Spacewar!", "Steve Russell", { why: "From 1962, and still fun", url: "https://spacewar.example/" })],
];

const links: Record<string, FoundLink> = {
  "https://www.gutenberg.org/ebooks/11": { kind: "book", title: "Alice's Adventures in Wonderland", by: "Lewis Carroll", cover: picture("alice"), sides: null },
  "https://commons.wikimedia.org/wiki/File:Anna_Ancher": { kind: "art", title: "Sunlight in the Blue Room", by: "Anna Ancher", cover: picture("anna"), sides: null },
  "https://boardgamegeek.com/boardgame/188/go": { kind: "board", title: "Go", by: "", cover: null, sides: [45, 42, 6] },
};

export function createFakeWall(): WallBackend {
  const own = new Map<string, OwnWall>();
  const hidden = new Set<string>();
  const listeners = new Set<(accountIdHex: string) => void>();
  return {
    ownWall: async (scopeId) => own.get(scopeId) ?? { up: [], drawer: [] },
    async saveOwnWall(scopeId, wall) {
      own.set(scopeId, wall);
    },
    wallOf: async (_scopeId, accountIdHex) => walls[fakePeople.findIndex((person) => person.accountIdHex === accountIdHex)] ?? [],
    showsWallTo: async (scopeId, accountIdHex) => !hidden.has(`${scopeId}/${accountIdHex}`),
    async setShowsWallTo(scopeId, accountIdHex, shows) {
      if (shows) hidden.delete(`${scopeId}/${accountIdHex}`);
      else hidden.add(`${scopeId}/${accountIdHex}`);
    },
    lookUpLink: async (url) => links[url] ?? null,
    onWallChanged(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
