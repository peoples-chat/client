// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. The things that hang on a wall: which object a piece is, how large it is, and where it hangs.
// Their shapes, light and shadows are in src/styles/objects/wall/, worked out beforehand from a Blender file, in cm.
import { mostUp, type WallKind, type WallPiece } from "../../backend/wall";
import shapes from "../../styles/objects/wall/things.json";
import { clamp } from "../conversation/page/motion";

export type ThingName = "cassette" | "cartridge" | "tape" | "frame" | "book" | "box";
export type Rect = readonly [left: number, right: number, bottom: number, top: number];
export interface Shape {
  /** How many corners, how many of them are in triangles, and how many of those are not glass. */
  verts: number;
  count: number;
  solid: number;
  /** The corners are numbered with 32 bits, not 16. */
  wide: boolean;
  lo: readonly [number, number, number];
  hi: readonly [number, number, number];
  /** What each number in the mesh is: nothing of ours, one or two surfaces the app paints, and glass. */
  surfaces: readonly (string | null)[];
  rects: Readonly<Record<string, Rect>>;
  /** Where on a surface something goes. */
  places: Readonly<Record<string, Rect>>;
  /** The wall around it that is in its shadow's picture. */
  margin: number;
}
export const thingShapes = shapes as unknown as Readonly<Record<ThingName, Shape>>;

/** Which object, and how wide it hangs on a wall of 350 px. */
export const things: Readonly<Record<WallKind, { thing: ThingName; width: number }>> = {
  music: { thing: "cassette", width: 168 },
  game: { thing: "cartridge", width: 122 },
  art: { thing: "frame", width: 158 },
  film: { thing: "tape", width: 122 },
  book: { thing: "book", width: 126 },
  board: { thing: "box", width: 138 },
};

export interface Dimensions {
  name: ThingName;
  shape: Shape;
  /** How far each quarter is moved outwards, and how much deeper it is, than the shape. */
  grow: readonly [number, number];
  deep: number;
  width: number;
  height: number;
}

const boxSide = 17;
const frameSide = 11.2;

/**
 * A frame takes the shape of its picture. A game's box takes its real one when that is known, or else its picture's. Both stay
 * about as big. `aspect` is the cover's width over its height, or null without one.
 */
export function dimensions({ kind, size }: Pick<WallPiece, "kind" | "size">, aspect: number | null): Dimensions {
  const { thing: name } = things[kind];
  const shape = thingShapes[name];
  let grow: [number, number] = [0, 0];
  let deep = 0;
  const rect = name === "frame" ? shape.rects.art : name === "box" ? shape.rects.front : undefined;
  if (rect) {
    const box = name === "box" ? size : null;
    const side = name === "box" ? boxSide : frameSide;
    const ratio = box ? clamp(box[0] / box[1], 0.45, 2.2) : aspect === null ? 1 : name === "box" ? clamp(aspect, 0.62, 1.6) : clamp(aspect, 0.5, 2.1);
    const width = side * Math.sqrt(ratio);
    grow = [(width - (rect[1] - rect[0])) / 2, (width / ratio - (rect[3] - rect[2])) / 2];
    if (box) deep = clamp((box[2] * boxSide) / Math.sqrt(box[0] * box[1]), 1.8, 9) - shape.hi[2];
  }
  return {
    name,
    shape,
    grow,
    deep,
    width: shape.hi[0] - shape.lo[0] + 2 * grow[0],
    height: shape.hi[1] - shape.lo[1] + 2 * grow[1],
  };
}

/** A small box hangs smaller than a big one, though not by as much as in the hand. */
function boxScale(size: WallPiece["size"]): number {
  if (!size) return 1;
  const [across, up] = size;
  return clamp(Math.sqrt(Math.sqrt(across * up) / 29) * (across / up) ** 0.3, 0.68, 1.14);
}

function dice(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return (hash ^ (hash >>> 13)) >>> 0;
}

export interface Hung {
  piece: WallPiece;
  /** Pixels per cm. */
  scale: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** In degrees. A person hung it, so it is never quite straight. */
  lean: number;
}

const leanOf = (chance: number) => (((chance % 100) / 100) * 1.8 + 0.5) * (chance & 512 ? 1 : -1);

/** How a thing lies in a chat: larger than on a wall, and never taller than a polaroid's picture. */
export function chatSize(piece: WallPiece, aspect: number | null): Pick<Hung, "width" | "height" | "scale" | "lean"> {
  const size = dimensions(piece, aspect);
  const width = Math.min(things[piece.kind].width * 1.24 * (piece.kind === "board" ? boxScale(piece.size) : 1), 232, (232 * size.width) / size.height);
  const scale = width / size.width;
  return { width, height: size.height * scale, scale, lean: leanOf(dice(piece.id)) };
}

const between = 14;
/** For the title and the maker below each. */
const words = 62;

/** Two columns, a little crooked, the shortest one next. `aspectOf` knows the covers that are loaded. */
export function hang(pieces: readonly WallPiece[], width: number, aspectOf: (piece: WallPiece) => number | null): { hung: Hung[]; height: number } {
  const column = (width - between) / 2;
  const ends: [number, number] = [0, 16];
  const hung = pieces.slice(0, mostUp).map((piece): Hung => {
    const size = dimensions(piece, aspectOf(piece));
    const more = piece.kind === "art" ? Math.min(1.12, 0.94 + (0.1 * size.width) / size.height) : piece.kind === "board" ? boxScale(piece.size) : 1;
    const wide = Math.min(column, (things[piece.kind].width * more * width) / 350);
    const scale = wide / size.width;
    const at = ends[0] <= ends[1] ? 0 : 1;
    const y = ends[at];
    ends[at] += size.height * scale + words;
    const chance = dice(piece.id);
    const free = column - wide;
    return {
      piece,
      scale,
      x: at * (column + between) + free / 2 + clamp(((chance >> 10) % 9) - 4, -free / 2, free / 2),
      y,
      width: wide,
      height: size.height * scale,
      lean: leanOf(chance),
    };
  });
  return { hung, height: hung.length === 0 ? 0 : hung.length === 1 ? ends[0] : Math.max(...ends) };
}
