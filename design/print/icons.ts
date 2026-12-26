// SPDX-License-Identifier: AGPL-3.0-only
// `node design/print/icons.ts`: cuts the app's icons as a lino knife would, into src/ui/iconShapes.ts. Each is drawn here solid in
// a box of 100 with its detail cut out, gets a slightly uneven edge, and is traced to one path. In the path, not a filter:
// Firefox rounds so small a shift away on an ordinary screen, and a filter on every icon costs time.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const line = (d: string, width = 11) => `<path d="${d}" fill="none" stroke-width="${width}"/>`;
/** Cut away again. */
const cut = (d: string, width = 7) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="${width}"/>`;
const hole = (d: string) => `<path d="${d}" fill="#fff" stroke="none"/>`;
const solid = (d: string, width = 7) => `<path d="${d}" stroke-width="${width}"/>`;
const disc = (x: number, y: number, r: number, white = false) => `<circle cx="${x}" cy="${y}" r="${r}"${white ? ' fill="#fff"' : ""} stroke="none"/>`;
const rect = (x: number, y: number, w: number, h: number, rx: number, width = 5) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" stroke-width="${width}"/>`;
const turned = (degrees: number, body: string) => `<g transform="rotate(${degrees} 50 50)">${body}</g>`;
/** Struck through, with ground on both sides of the bar. */
const struck = (body: string) => `${body}${cut("M14 14L88 86", 23)}${line("M14 14L88 86", 9)}`;

const handset = '<path stroke-width="9" d="M18 17L35 14L43 35L32 44Q40 60 56 68L65 57L86 65L83 82Q81 87 74 86Q20 78 14 26Q13 19 18 17Z"/>';
const microphone = rect(35, 9, 30, 50, 15, 3) + line("M19 48Q20 74 50 74Q80 74 81 48", 9) + line("M50 75V91", 9);
const bell = solid("M50 14Q74 15 74 42Q74 60 84 71H16Q26 60 26 42Q26 15 50 14Z") + line("M43 87H57", 9);
const shield = solid("M50 10L83 22Q86 66 50 90Q14 66 17 22Z");
const camera = solid("M12 31H29L38 17H62L71 31H88V82H12Z");
const back = line("M62 18L30 50L62 82", 13);
const clockFace = disc(50, 50, 41) + cut("M50 27V52L66 62", 8);
const arrow = line("M50 84V20", 12) + line("M24 45L50 18L76 45", 12);

const drawings: Record<string, string> = {
  lock: rect(19, 45, 62, 43, 6, 7) + line("M31 45V32Q31 13 50 13Q69 13 69 32V45", 10) + cut("M50 60V73", 9),
  "user-plus": disc(38, 30, 17.5) + solid("M12 84Q12 56 38 56Q64 56 64 84Z") + line("M79 27V55", 10) + line("M65 41H93", 10),
  video: rect(9, 26, 55, 48, 6, 7) + solid("M77 44L91 34V66L77 56Z"),
  mic: microphone,
  computer: rect(14, 18, 72, 50, 5, 6) + hole("M24 28H76V58H24Z") + line("M10 83H90", 10),
  speaker: solid("M12 37H30L52 17V83L30 63H12Z") + line("M67 35Q78 50 67 65", 9) + line("M80 22Q100 50 80 78", 9),
  "call-end": turned(135, handset),
  message: '<path d="M15 16H85V70H45L25 87V70H15Z" stroke-width="10"/>' + cut("M32 37H68") + cut("M32 53H56"),
  phone: handset,
  sliders: line("M10 29H90", 12) + line("M10 71H90", 12) + disc(65, 29, 17.5) + disc(34, 71, 17.5),
  link: line("M44 58L58 44") + line("M52 30L62 20Q74 10 84 20T80 42L70 52") + line("M48 70L38 80Q26 90 16 80T20 58L30 48"),
  "chevron-right": turned(180, back),
  "arrow-up-right": line("M24 76L74 26", 12) + line("M36 22H78V64", 12),
  users:
    disc(33, 30, 16.5) + solid("M9 83Q9 56 33 56Q57 56 57 83Z") + disc(72, 35, 13.5) + solid("M71 83H91Q92 59 72 59Q69 59 67 60Q71 69 71 83Z"),
  "arrow-down-left": line("M76 24L26 74", 12) + line("M64 78H22V36", 12),
  pencil: solid("M14 86L19 65L67 17L83 33L35 81Z") + cut("M57 27L73 43", 6),
  search: '<circle cx="43" cy="43" r="28" fill="none" stroke-width="12"/>' + line("M65 65L87 87", 13),
  pin: solid("M34 13H66L62 40L75 57H25L38 40Z") + line("M50 60V90", 9),
  radio:
    disc(50, 40, 10.5) + line("M50 44V90", 10) + line("M31 59Q18 40 31 21", 9) + line("M69 59Q82 40 69 21", 9) + line("M17 69Q-4 40 17 11", 9) + line("M83 69Q104 40 83 11", 9),
  bookmark: solid("M28 14H72V86L50 68L28 86Z", 8),
  folder: solid("M12 23H40L50 34H88V80H12Z", 8),
  "bell-off": struck(bell),
  "mic-off": struck(microphone),
  picture: rect(10, 17, 80, 66, 6) + hole("M20 72L42 42L57 60L66 50L80 72Z") + disc(68, 34, 7, true),
  info: disc(50, 50, 41) + cut("M50 47V72", 10) + cut("M50 29V31", 11),
  timer: disc(50, 56, 35) + line("M39 10H61", 10) + line("M50 12V26", 9) + cut("M50 38V57L61 66", 8),
  "double-tick": line("M6 54L26 74L62 32", 11) + line("M47 68L53 74L93 32", 11),
  plus: line("M50 16V84", 13) + line("M16 50H84", 13),
  smile: disc(50, 50, 41) + cut("M30 57Q50 82 70 57", 8) + cut("M36 36V40", 10) + cut("M64 36V40", 10),
  "arrow-up": arrow,
  send: '<path stroke-width="8" d="M12 47L88 13L70 86L45 62Z"/>' + cut("M45 62L74 28", 6),
  close: line("M22 22L78 78", 13) + line("M78 22L22 78", 13),
  backspace: solid("M37 22H88V78H37L12 50Z", 8) + cut("M49 38L72 62", 8) + cut("M72 38L49 62", 8),
  "shield-check": shield + cut("M35 50L46 61L66 38", 9),
  bell,
  shield,
  block: '<circle cx="50" cy="50" r="35" fill="none" stroke-width="12"/>' + line("M26 26L74 74", 12),
  "qr-code":
    ["12 12", "58 12", "12 58"].map((at) => `<g transform="translate(${at})"><path d="M0 0H30V30H0Z" fill="none" stroke-width="9"/>${rect(11, 11, 8, 8, 0, 3)}</g>`).join("") +
    solid("M56 56H68V68H56ZM76 56H88V68H76ZM66 74H78V88H66Z", 3),
  user: disc(50, 31, 19.5) + solid("M17 87Q17 57 50 57Q83 57 83 87Z"),
  moon: solid("M58 12Q30 18 28 48Q28 82 62 84Q78 84 88 70Q58 72 54 48Q51 28 58 12Z"),
  help: disc(50, 50, 41) + cut("M37 40Q38 27 50 27Q63 28 62 40Q61 48 50 53V59", 8) + cut("M50 73V74", 9),
  tick: line("M16 54L39 77L84 25", 13),
  file: solid("M25 13H57L78 34V87H25Z", 8) + cut("M55 11V37H80", 6),
  eye: solid("M8 50Q28 20 50 20Q72 20 92 50Q72 80 50 80Q28 80 8 50Z", 5) + disc(50, 50, 19, true) + disc(50, 50, 9),
  globe: disc(50, 50, 41) + cut("M11 50H89", 6) + cut("M50 9Q26 50 50 91", 6) + cut("M50 9Q74 50 50 91", 6),
  "chevron-left": back,
  "chevron-up": turned(90, back),
  key: disc(33, 63, 24) + disc(31, 65, 8.5, true) + line("M48 48L84 14", 12) + line("M68 30L82 44", 11),
  download: line("M50 14V62", 12) + line("M26 41L50 65L74 41", 12) + line("M18 86H82", 11),
  trash: solid("M23 34H77L71 88H29Z") + line("M15 24H85", 10) + line("M42 13H58", 9) + cut("M42 47V76") + cut("M58 47V76"),
  camera: camera + disc(50, 55, 17, true) + disc(50, 55, 8.5),
  "camera-switch": camera + cut("M36 53Q38 40 50 40Q58 40 63 47V38", 6) + cut("M64 58Q62 71 50 71Q42 71 37 64V73", 6),
  "screen-share": rect(14, 18, 72, 50, 5, 6) + cut("M50 58V32", 8) + cut("M39 42L50 31L61 42", 8) + line("M10 83H90", 10),
  location: solid("M50 89Q18 58 18 38Q19 11 50 11Q81 11 82 38Q82 58 50 89Z", 5) + disc(50, 39, 12, true),
  sticker: solid("M17 17H83V55L56 83H17Z", 9) + cut("M53 86V53H86", 6),
  "chevron-down": turned(-90, back),
  archive: rect(9, 17, 82, 22, 4, 4) + solid("M17 46H83V84H17Z", 6) + cut("M40 57H60", 8),
  clock: clockFace,
  play: solid("M28 15L82 50L28 85Z", 9),
  more: disc(20, 50, 10) + disc(50, 50, 10) + disc(80, 50, 10),
  flag: line("M23 88V14", 11) + solid("M26 18H80L69 35L80 53H26Z", 7),
  poll: line("M16 24H60", 15) + line("M16 50H84", 15) + line("M16 76H42", 15),
  smartphone: rect(26, 9, 48, 82, 9, 4) + hole("M36 23H64V67H36Z") + cut("M45 80H55", 7),
  share: line("M50 62V16", 12) + line("M29 34L50 13L71 34", 12) + line("M19 58V86H81V58", 11),
  forward: line("M62 22L88 48L62 74", 12) + line("M84 48H42Q15 49 15 82", 12),
  reply: line("M38 22L12 48L38 74", 12) + line("M16 48H58Q85 49 85 82", 12),
  copy: rect(34, 32, 50, 56, 6, 5) + line("M20 66V20Q20 14 26 14H62", 9),
  database: solid("M15 24Q16 11 50 11Q84 11 85 24V76Q84 89 50 89Q16 89 15 76Z", 4) + cut("M15 34Q28 45 50 45Q72 45 85 34", 6) + cut("M15 58Q28 69 50 69Q72 69 85 58", 6),
  code: line("M31 25L9 50L31 75", 11) + line("M69 25L91 50L69 75", 11) + line("M57 17L43 83", 10),
  activity: line("M9 52H26L39 21L57 79L70 47H91", 11),
  retry: line("M78 34Q66 16 48 17Q18 20 17 50Q18 82 50 83Q72 82 81 64") + solid("M86 13V42H57Z", 5),
  pause: '<rect x="22" y="15" width="20" height="70" rx="4"/><rect x="58" y="15" width="20" height="70" rx="4"/>',
  stop: rect(20, 20, 60, 60, 4),
  window: rect(12, 17, 76, 66, 6, 5) + hole("M21 41H79V74H21Z"),
};

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage();
const shapes: Record<string, string> = {};
for (const [name, body] of Object.entries(drawings)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="960" viewBox="-10 -10 120 120" fill="#000" stroke="#000" stroke-width="0" stroke-linecap="round" stroke-linejoin="round"><filter id="q" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence baseFrequency=".09" numOctaves="2" seed="9"/><feDisplacementMap in="SourceGraphic" scale="2.7" xChannelSelector="R" yChannelSelector="G"/></filter><g filter="url(#q)">${body}</g></svg>`;
  shapes[name] = await page.evaluate(trace, svg);
}
await browser.close();

/** The outlines of a drawing's black, in its box of 100. Runs in the page. */
async function trace(svg: string): Promise<string> {
  const size = 960;
  const picture = new Image();
  picture.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  await picture.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  if (!context) return "";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, size, size);
  context.filter = "blur(2px)";
  context.drawImage(picture, 0, 0);
  const { data } = context.getImageData(0, 0, size, size);
  const black = (x: number, y: number) => x >= 0 && y >= 0 && x < size && y < size && (data[(y * size + x) * 4] ?? 255) < 128;
  // Every border between black and white, black on its right; each starts where another ends.
  const next = new Map<number, number[]>();
  const add = (x: number, y: number, toX: number, toY: number) => {
    const from = y * (size + 1) + x;
    next.set(from, [...(next.get(from) ?? []), toY * (size + 1) + toX]);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!black(x, y)) continue;
      if (!black(x, y - 1)) add(x, y, x + 1, y);
      if (!black(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!black(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!black(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  type Point = [number, number];
  const simple = (points: Point[], most: number): Point[] => {
    const first = points[0];
    const last = points.at(-1);
    if (!first || !last || points.length < 3) return points;
    const [dx, dy] = [last[0] - first[0], last[1] - first[1]];
    const length = Math.hypot(dx, dy);
    let far = 0;
    let at = 0;
    points.forEach(([x, y], i) => {
      const off = length ? Math.abs(dy * (x - first[0]) - dx * (y - first[1])) / length : Math.hypot(x - first[0], y - first[1]);
      if (off > far) [far, at] = [off, i];
    });
    return far <= most ? [first, last] : [...simple(points.slice(0, at + 1), most).slice(0, -1), ...simple(points.slice(at), most)];
  };
  let path = "";
  for (;;) {
    const start = next.keys().next().value;
    if (start === undefined) break;
    const points: Point[] = [];
    let here = start;
    do {
      points.push([here % (size + 1), Math.floor(here / (size + 1))]);
      const ways = next.get(here) ?? [];
      const to = ways.pop();
      if (!ways.length) next.delete(here);
      if (to === undefined) break;
      here = to;
    } while (here !== start);
    const area = points.reduce((sum, [x, y], i) => sum + x * (points[(i + 1) % points.length]?.[1] ?? 0) - y * (points[(i + 1) % points.length]?.[0] ?? 0), 0) / 2;
    if (Math.abs(area) < 160) continue;
    const middle = Math.floor(points.length / 2);
    const outline = [...simple(points.slice(0, middle + 1), 1.4).slice(0, -1), ...simple([...points.slice(middle), points[0] as Point], 1.4).slice(0, -1)];
    path += `M${outline.map(([x, y]) => `${Number((x / 8 - 10).toFixed(1))} ${Number((y / 8 - 10).toFixed(1))}`).join("L")}Z`;
  }
  return path;
}

const file = join(import.meta.dirname, "../../src/ui/iconShapes.ts");
writeFileSync(
  file,
  `// SPDX-License-Identifier: AGPL-3.0-only\n// Made by design/print/icons.ts: change it there. Each icon's outlines, in a box of 100, filled even-odd.\nexport const iconShapes = {\n${Object.entries(shapes)
    .map(([name, d]) => `  ${/-/.test(name) ? JSON.stringify(name) : name}: ${JSON.stringify(d)},`)
    .join("\n")}\n} as const;\n`,
);
console.log(Object.keys(shapes).length, "icons,", Object.values(shapes).join("").length, "bytes");
