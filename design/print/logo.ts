// SPDX-License-Identifier: AGPL-3.0-only
// `node design/print/logo.ts`: draws the logo and the launcher icons' sources into design/assets/, from the people the app
// draws itself (src/ui/art/cut.ts), in the brand guide's proportions. Then `npm run icons` makes the launcher icons.
// The logo's pictures need rsvg-convert.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { logoWave, pathOf, person } from "../../src/ui/art/cut.ts";

const assets = join(import.meta.dirname, "../assets");
const [raspberry, paper] = ["#bf2f55", "#fcf6e8"];
const shape = (i: number) => pathOf(person(i, i * 100, 0, 100, logoWave, 0.8));

/** The guide draws the icon on a tile of 440: the space between two people, the first one's shoulders, the corner. */
const tile = { side: 440, apart: 126, x: 94, y: 203, corner: 104 };

/** Three people in the tile, as two look like a couple, `scale` times the guide's size around its middle. Folded: the right halves lie in shade. */
function three(folded: boolean, scale = 1): string {
  const [middle, unit] = [tile.side / 2, (tile.apart * scale) / 100];
  const at = (from: number) => (middle + (from - middle) * scale).toFixed(2);
  const people = [0, 1, 2].map((i) => {
    const whole = `<path fill="${paper}" d="${shape(i)}"/>`;
    if (!folded) return whole;
    return `${whole}<clipPath id="half-${i}"><rect x="${i * 100}" y="-150" width="80" height="300"/></clipPath><path fill="#e1dbce" clip-path="url(#half-${i})" d="${shape(i)}"/>`;
  });
  const shadow = `<filter id="shadow" x="-10%" y="-10%" width="120%" height="125%"><feDropShadow dx="0" dy="1.8" stdDeviation="1.7" flood-color="#000" flood-opacity="0.3"/></filter>`;
  return `${folded ? shadow : ""}<g transform="translate(${at(tile.x)} ${at(tile.y)}) scale(${unit.toFixed(4)})"${folded ? ' filter="url(#shadow)"' : ""}>${people.join("")}</g>`;
}

/** Printed: the rim of the raspberry is worn by random grain, as every print's is (edges.ts). */
const print = `<filter id="print" x="-2%" y="-2%" width="104%" height="104%"><feTurbulence baseFrequency=".07" numOctaves="3" seed="4"/><feDisplacementMap in="SourceGraphic" scale=".7" xChannelSelector="R" yChannelSelector="G" result="s"/><feGaussianBlur in="s" stdDeviation="1.25" result="ramp"/><feTurbulence type="fractalNoise" baseFrequency=".34" numOctaves="3" seed="8" result="n"/><feComposite in="ramp" in2="n" operator="arithmetic" k2=".5" k3=".62"/><feColorMatrix values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 14 -8.8" result="m"/><feComposite in="s" in2="m" operator="in" result="w"/><feMorphology in="s" operator="erode" radius="3.2" result="core"/><feMerge><feMergeNode in="w"/><feMergeNode in="core"/></feMerge></filter>`;
const inside = tile.side - 4;
const printed = `${print}<rect x="2" y="2" width="${inside}" height="${inside}" rx="${tile.corner}" fill="${raspberry}" filter="url(#print)"/>`;
const plain = `<rect x="2" y="2" width="${inside}" height="${inside}" rx="${tile.corner}" fill="${raspberry}"/>`;

const svg = (body: string, title: string, width = tile.side, height = width) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${title}">\n<title>${title}</title>\n${body}\n</svg>\n`;
const write = (name: string, text: string) => writeFileSync(join(assets, name), text);

const icon = "peoples.chat app icon";
write("app-icon.svg", svg(printed + three(true), icon));
// Below 80 pixels the fold and the shadow go, so that the shape stays clear.
write("app-icon-small.svg", svg(plain + three(false), icon));
// iOS rounds the corners itself, and a worn rim would show under its own.
const square = `<rect width="${tile.side}" height="${tile.side}" fill="${raspberry}"/>`;
write("app-icon-square.svg", svg(square + three(true), icon));
write("app-icon-square-small.svg", svg(square + three(false), icon));
// Android shows the middle two thirds of this, and may cut them to a circle: the outer hands need room.
write("app-icon-android-foreground.svg", svg(three(true, 0.57), icon));

const count = 4;
const people = Array.from({ length: count }, (_, i) => `<path d="${shape(i)}"/>`).join("");
write("logo.svg", svg(`<g fill="${raspberry}" transform="translate(60 112)">${people}</g>`, "peoples.chat logo", (count - 1) * 100 + 120, 216));
for (const [name, size] of [["logo.png", 1024], ["logo-512.png", 512], ["logo-152.png", 152]] as const) {
  const { status, error } = spawnSync("rsvg-convert", ["-w", `${size}`, "-o", join(assets, name), join(assets, "logo.svg")], { stdio: "inherit" });
  if (error) throw error;
  if (status !== 0) process.exit(status ?? 1);
}
