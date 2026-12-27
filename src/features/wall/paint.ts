// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What is printed on a thing: its cover, its title and who made it, on the parts a person would fill in.
import type { WallKind, WallPiece } from "../../backend/wall";
import { coverOf, edgeColour, luminance, mainColour, type Rgb } from "./covers";
import { type Dimensions, type Rect } from "./things";

const font = (px: number) => `900 ${px}px "Peoples Cut", "Londrina Solid", sans-serif`;
const dark = "#231a1b";
const light = "#fcf6e8";
const cream = "#f4ead6";

/** Of a thing without a cover: the brand's inks. A thing is no part of the page, so it does not turn with the chat's colours. */
const inks: Readonly<Record<WallKind, Rgb>> = {
  music: [191, 47, 85],
  game: [95, 116, 36],
  art: [106, 44, 79],
  film: [35, 26, 27],
  book: [230, 125, 50],
  board: [191, 47, 85],
};

const css = (rgb: Rgb) => `rgb(${rgb.map(Math.round).join(" ")})`;
const inkOn = (rgb: Rgb) => (luminance(rgb) > 0.24 ? dark : light);

/** `text` at `px`, or smaller down to `least` of it, or cut short. Sets the font. */
function fit(x: CanvasRenderingContext2D, text: string, px: number, width: number, least = 0.55): string {
  x.font = font(px);
  const wide = x.measureText(text).width;
  if (wide <= width) return text;
  x.font = font(Math.max(px * least, (px * width) / wide));
  let cut = text;
  while (cut.length > 2 && x.measureText(cut).width > width) cut = cut.replace(/.…?$/u, "…");
  return cut;
}

type Place = readonly [x: number, y: number, width: number, height: number];

/** Fills the place. `up`: how much of what does not fit is cut off above; a game's name is mostly at the top. */
function drawCover(x: CanvasRenderingContext2D, image: HTMLImageElement, [left, top, width, height]: Place, up: number) {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const [w, h] = [width / scale, height / scale];
  x.drawImage(image, (image.naturalWidth - w) / 2, (image.naturalHeight - h) * up, w, h, left, top, width, height);
}

/** Without a cover: the title as large as it fits, on the ink of its kind. */
function drawBare(x: CanvasRenderingContext2D, piece: WallPiece, [left, top, width, height]: Place) {
  const ink = inks[piece.kind];
  x.fillStyle = css(ink);
  x.fillRect(left, top, width, height);
  const words = piece.title.split(/\s+/).filter(Boolean);
  let px = height * 0.3;
  const wrap = () => {
    x.font = font(px);
    const lines: string[] = [];
    for (const word of words) {
      const longer = `${lines.at(-1) ?? ""} ${word}`.trim();
      if (lines.length === 0 || x.measureText(longer).width > width * 0.86) lines.push(word);
      else lines[lines.length - 1] = longer;
    }
    return lines;
  };
  let lines = wrap();
  while (px > 8 && (lines.length * px * 1.02 > height * 0.84 || lines.some((line) => x.measureText(line).width > width * 0.88))) {
    px *= 0.93;
    lines = wrap();
  }
  x.fillStyle = inkOn(ink);
  x.textAlign = "center";
  x.textBaseline = "middle";
  lines.forEach((line, i) => x.fillText(line, left + width / 2, top + height / 2 + (i - (lines.length - 1) / 2) * px * 1.02));
}

/** The surface `surface` of the thing `piece` is, as a picture. */
export function paint(piece: WallPiece, surface: string, { shape, grow, deep }: Dimensions): HTMLCanvasElement {
  const [left, right, bottom, top] = shape.rects[surface] ?? [0, 1, 0, 1];
  const grows = surface === "art" || (surface === "front" && piece.kind === "board");
  const width = right - left + (grows ? 2 * grow[0] : 0);
  const height = top - bottom + (grows ? 2 * grow[1] : 0) + (surface === "sides" ? deep : 0);
  /** Pixels per cm. */
  const k = 1100 / Math.max(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * k);
  canvas.height = Math.round(height * k);
  const x = canvas.getContext("2d");
  if (!x) return canvas;
  const [W, H] = [canvas.width, canvas.height];
  const all: Place = [0, 0, W, H];
  const place = (name: string): Place => {
    const [a, b, c, d]: Rect = shape.places[name] ?? [left, right, bottom, top];
    return [(a - left) * k, (top - d) * k, (b - a) * k, (d - c) * k];
  };
  const image = coverOf(piece);
  const picture = (at: Place, up = 0.5) => (image ? drawCover(x, image, at, up) : drawBare(x, piece, at));
  const { title, by } = piece;
  const write = (text: string, align: CanvasTextAlign, at: number, y: number) => {
    x.textAlign = align;
    x.textBaseline = "middle";
    x.fillText(text, at, y);
  };
  x.imageSmoothingQuality = "high";

  if (surface === "label") {
    // A cassette: the cover in its middle, and a line below, or two when they are long.
    const ink = image ? mainColour(image) : inks.music;
    x.fillStyle = css(ink);
    x.fillRect(...all);
    const at = place("Cassette cover picture");
    if (image) picture(at);
    x.fillStyle = inkOn(ink);
    const edge = 0.3 * k;
    const middle = (at[1] + at[3] + H) / 2;
    x.font = font(0.62 * k);
    if (x.measureText(title).width + x.measureText(by).width < W - 2 * edge - 0.5 * k) {
      write(title, "left", edge, middle);
      write(by, "right", W - edge, middle);
    } else {
      const px = 0.5 * k;
      write(fit(x, title, px, W - 2 * edge, 0.8), "left", edge, middle - px * 0.52);
      write(fit(x, by, px, W - 2 * edge, 0.8), "left", edge, middle + px * 0.56);
    }
  } else if (surface === "sticker") {
    picture(all, 0.12);
  } else if (surface === "art" || (surface === "front" && piece.kind !== "film")) {
    x.fillStyle = cream;
    x.fillRect(...all);
    picture(all);
  } else if (surface === "front") {
    // A film's sleeve: the poster, and its title on the black below.
    x.fillStyle = dark;
    x.fillRect(...all);
    const poster = place("Sleeve poster picture");
    const end = poster[1] + poster[3];
    picture([0, 0, W, end]);
    x.fillStyle = light;
    const [edge, px, middle] = [0.62 * k, 1.12 * k, (end + H) / 2];
    write(fit(x, title, px, W - 2 * edge), "left", edge, middle - px * 0.56);
    write(fit(x, by, px, W - 2 * edge), "left", edge, middle + px * 0.6);
  } else if (surface === "spine" && piece.kind === "book") {
    const ink = image ? edgeColour(image) : inks.book;
    x.fillStyle = css(ink);
    x.fillRect(...all);
    x.fillStyle = inkOn(ink);
    const edge = 0.55 * k;
    const maker = fit(x, by, 0.72 * k, W * 0.3, 0.7);
    const taken = x.measureText(maker).width;
    write(maker, "right", W - edge, H / 2);
    write(fit(x, title, 0.98 * k, W - 2 * edge - (taken > 0 ? taken + 0.7 * k : 0), 0.6), "left", edge, H / 2);
  } else if (surface === "sides") {
    const ink = image ? mainColour(image) : inks.board;
    x.fillStyle = css(ink);
    x.fillRect(...all);
    x.fillStyle = inkOn(ink);
    write(fit(x, title, 1.5 * k, W - 1.6 * k, 0.6), "left", 0.8 * k, H * 0.52);
  } else {
    // The label on a video tape's edge.
    x.fillStyle = cream;
    x.fillRect(...all);
    x.fillStyle = dark;
    write(fit(x, title, 1.05 * k, W * 0.9), "left", 0.35 * k, H * 0.52);
  }
  return canvas;
}
