// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What the wall on a profile needs from a back end. NOT BUILT: only the browser's fake has it, at
// `/?wall`, so the wall is nowhere in the app. How to build it, and what is still to be decided: docs/wall-plan.md.
//
// It is written by hand, as there is no Rust side to generate it from. When there is one, its commands come into
// `bindings.ts` as all others do, and this becomes a thin layer over them or goes.

export const wallKinds = ["music", "game", "art", "film", "book", "board"] as const;
/** What a piece is: it decides which object it is. `board` is a board game. */
export type WallKind = (typeof wallKinds)[number];

export interface WallPiece {
  /** Its own for as long as it is on the wall or in the drawer: how it leans is worked out from it. */
  id: string;
  kind: WallKind;
  title: string;
  /** Who made it, or none. */
  by: string;
  /** Why its owner loves it, in their words, or none. */
  why: string;
  /** Where it is played, read or seen. Somebody else chose it: `https` only, and nothing is loaded from it by itself. */
  url: string | null;
  /**
   * A picture the web view may read back from a canvas: `data:`, `blob:`, or a scheme that answers with
   * `Access-Control-Allow-Origin`. Never the address at the shop: showing it would tell the shop who looks.
   */
  cover: string | null;
  /** A board game's box in cm, when it is known: across, up, deep. */
  size: readonly [number, number, number] | null;
}

export interface OwnWall {
  /** At most `mostUp`, as they were glued on. */
  up: readonly WallPiece[];
  /** What has come off. It is nobody else's to see, so it must never leave the person's own devices. */
  drawer: readonly WallPiece[];
}

/** What a link says about what it goes to. What it does not say is empty. */
export interface FoundLink {
  kind: WallKind | null;
  title: string;
  by: string;
  /** As `WallPiece.cover`, and brought along whole: later nothing is fetched again. */
  cover: string | null;
  /** The sides of a board game's box in cm, the longest first; which way up it stands is seen from the cover. */
  sides: readonly [number, number, number] | null;
}

/** How many pieces hang on a wall. */
export const mostUp = 5;

/** Every call rejects when it cannot be done. `scopeId` is the active account's, as for every command. */
export interface WallBackend {
  ownWall(scopeId: string): Promise<OwnWall>;
  /** Replaces both. It resolves once they are kept here; reaching others may wait for the internet. */
  saveOwnWall(scopeId: string, wall: OwnWall): Promise<void>;
  /** What this device has of somebody's wall. Empty: nothing on it, or they do not show it to this person. */
  wallOf(scopeId: string, accountIdHex: string): Promise<readonly WallPiece[]>;
  /** Whether somebody the person shares a chat with can see their wall: yes until it is turned off. */
  showsWallTo(scopeId: string, accountIdHex: string): Promise<boolean>;
  setShowsWallTo(scopeId: string, accountIdHex: string, shows: boolean): Promise<void>;
  /** Asked only when the person themselves gave the link, as it tells the site. Null: the link could not be read. */
  lookUpLink(url: string): Promise<FoundLink | null>;
  /** Runs when a wall changed: the own one from another device, or somebody else's. Returns how to stop. */
  onWallChanged(listener: (accountIdHex: string) => void): () => void;
}
