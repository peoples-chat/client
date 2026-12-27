// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. What the person sends is ink, and this is what prints it: a beech block with a turned handle, lit by
// one window, and a rubber foot wet with the chat's ink. The stamp is an object and not a print, so it is shaded (docs/brand.md).
//
// The page is the plane z = 0 and lies exactly on the screen, so the foot, resting on it, is the message's own rectangle to
// the pixel: when the stamp lifts, nothing changes shape.
import { boxIn, clamp } from "./motion";
import { fragmentShader, vertexShader } from "./stampShaders";

/** In milliseconds: in, resting on the page, and off again. */
export const stampTimes = { come: 360, rest: 70, go: 460 };
const eye = [-30, 560, 1050] as const;
const block = 27;
const rubber = 7;
const degrees = 180 / Math.PI;

type Mesh = () => void;
type Vector = [number, number, number];
interface Press {
  target: HTMLElement;
  start: number | null;
  ink: Vector;
  seed: number;
  dark: boolean;
  onPrint: () => void;
  printed: boolean;
}
interface Machine {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  uniform: (name: string) => WebGLUniformLocation | null;
  foot: Mesh;
  body: Mesh;
  handle: Mesh;
  page: Mesh;
}

/** One swing of the arm: in over the page with its wet foot showing, flat for the press, and off again heel last. */
export function swing(t: number, width: number, height: number) {
  const { come, rest, go } = stampTimes;
  const cap = (angle: number, px: number, length: number) => Math.min(angle, Math.asin(Math.min(0.5, px / length)) * degrees);
  if (t < come) {
    const p = t / come;
    const q = 1 - p;
    return {
      x: q ** 1.75,
      z: 170 * (1 - p ** 3.4) * (1 - 0.3 * q ** 2),
      roll: -cap(15, 70, width) * q ** 1.3,
      pitch: cap(24, 46, height) * q ** 1.15,
      yaw: 7 * q ** 1.5,
    };
  }
  const since = t - come - rest;
  if (since < 0) return { x: 0, z: 0, roll: 0, pitch: 0, yaw: 0 };
  const p = Math.min(1, since / go);
  const e = p * p * (3 - 2 * p);
  return {
    x: 1.1 * p ** 2.1,
    z: 185 * p ** 1.55,
    roll: cap(13, 44, width) * Math.sin(Math.PI * Math.min(1, p * 1.25) ** 0.8) - 6 * e,
    pitch: cap(27, 46, height) * Math.sin(Math.PI * 0.62 * p ** 0.75),
    yaw: -3 * Math.sin(Math.PI * p) + 7 * p ** 2,
  };
}

/** Yaw, then roll, then pitch, in columns: roll lifts the right edge and pitch the near one, so the foot turns to the reader. */
function turned(pitch: number, roll: number, yaw: number): number[] {
  const [a, b, c] = [pitch / degrees, roll / degrees, yaw / degrees];
  const [ca, sa, cb, sb, cy, sy] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(c), Math.sin(c)];
  const times = (m: number[], n: number[]) =>
    n.map((_, i) => {
      const [column, row] = [Math.floor(i / 3), i % 3];
      return [0, 1, 2].reduce((sum, k) => sum + (m[k * 3 + row] ?? 0) * (n[column * 3 + k] ?? 0), 0);
    });
  return times(times([cy, sy, 0, -sy, cy, 0, 0, 0, 1], [cb, 0, sb, 0, 1, 0, -sb, 0, cb]), [1, 0, 0, 0, ca, sa, 0, -sa, ca]);
}

function build(gl: WebGL2RenderingContext, vertices: number[], indices: number[]): Mesh {
  const array = gl.createVertexArray();
  gl.bindVertexArray(array);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  for (const place of [0, 1]) {
    gl.enableVertexAttribArray(place);
    gl.vertexAttribPointer(place, 4, gl.FLOAT, false, 32, place * 16);
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
  return () => {
    gl.bindVertexArray(array);
    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
  };
}

/** A slab with round corners and edges, from rings of [inset, height, outwards, upwards]. */
function slab(gl: WebGL2RenderingContext, z0: number, z1: number, inset: number, under: number, over: number): Mesh {
  const rings: number[][] = [];
  for (let k = 0; k <= 4; k++) {
    const a = ((k / 4) * Math.PI) / 2;
    rings.push([inset + under * (1 - Math.sin(a)), z0 + under * (1 - Math.cos(a)), Math.sin(a), -Math.cos(a)]);
  }
  for (let k = 0; k <= 6; k++) {
    const a = ((k / 6) * Math.PI) / 2;
    rings.push([inset + over * (1 - Math.cos(a)), z1 - over * (1 - Math.sin(a)), Math.cos(a), Math.sin(a)]);
  }
  const outline: number[][] = [];
  for (const [sx, sy, from] of [[1, 1, 0], [-1, 1, 90], [-1, -1, 180], [1, -1, 270]] as const) {
    for (let k = 0; k <= 8; k++) {
      const a = (from + (90 * k) / 8) / degrees;
      outline.push([sx, sy, Math.cos(a), Math.sin(a)]);
    }
  }
  const vertices: number[] = [];
  const indices: number[] = [];
  const n = outline.length;
  for (const ring of rings) for (const point of outline) vertices.push(...point, ...ring);
  for (let j = 0; j < rings.length - 1; j++) {
    for (let i = 0; i < n; i++) {
      const [a, b] = [j * n + i, j * n + ((i + 1) % n)];
      indices.push(a, b, a + n, b, b + n, a + n);
    }
  }
  for (const [ring, up] of [[rings[0], -1], [rings.at(-1), 1]] as const) {
    const first = vertices.length / 8;
    const [r = 0, z = 0] = ring ?? [];
    for (const point of outline) vertices.push(...point, r, z, 0, up);
    vertices.push(0, 0, 0, 0, r, z, 0, up);
    for (let i = 0; i < n; i++) indices.push(first + i, first + ((i + 1) % n), first + n);
  }
  return build(gl, vertices, indices);
}

/** The handle, turned on a lathe: [radius, height] from the block up, and then the ball. */
const profile = [
  [19.5, 0], [20.4, 1.2], [20, 3.2], [18.4, 4.6], [17.2, 5.4], [17.6, 6.3], [16.4, 8.2], [13, 11.2], [10.4, 15], [8.9, 19.5], [8.6, 23.5], [9.4, 26.2],
] as const;

function lathe(gl: WebGL2RenderingContext): Mesh {
  const points: { r: number; z: number; ball: boolean }[] = [];
  const spline = (a: number, b: number, c: number, d: number, t: number) =>
    0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
  const at = (i: number) => profile[clamp(i, 0, profile.length - 1)] ?? profile[0];
  for (let i = 0; i < profile.length - 1; i++) {
    for (let k = 0; k < 4; k++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      points.push({ r: spline(a[0], b[0], c[0], d[0], k / 4), z: spline(a[1], b[1], c[1], d[1], k / 4), ball: false });
    }
  }
  for (let k = 0; k <= 26; k++) {
    const a = -1.135 + ((Math.PI / 2 + 1.135) * k) / 26;
    points.push({ r: 22.5 * Math.cos(a), z: 46 + 22.5 * Math.sin(a), ball: true });
  }
  const vertices: number[] = [];
  const indices: number[] = [];
  const around = 56;
  points.forEach(({ r, z, ball }, i) => {
    const [a, b] = [points[Math.max(0, i - 1)], points[Math.min(points.length - 1, i + 1)]];
    const [dr, dz] = [(b?.r ?? r) - (a?.r ?? r), (b?.z ?? z) - (a?.z ?? z)];
    const length = Math.hypot(dr, dz);
    for (let k = 0; k <= around; k++) {
      const angle = (k / around) * Math.PI * 2;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      vertices.push(r * c, r * s, z, ball ? 1 : 0, (dz / length) * c, (dz / length) * s, -dr / length, 0);
    }
  });
  for (let j = 0; j < points.length - 1; j++) {
    for (let k = 0; k < around; k++) {
      const a = j * (around + 1) + k;
      indices.push(a, a + 1, a + around + 1, a + 1, a + around + 2, a + around + 1);
    }
  }
  return build(gl, vertices, indices);
}

/** Names of drawing done by the processor. There the stamp would hold everything up for half a second, and then stutter. */
const slow = /swiftshader|llvmpipe|softpipe|software|basic render/i;

function drawsSlowly(gl: WebGL2RenderingContext): boolean {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return slow.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
}

/** The first half: what the graphics chip then works out by itself, beside everything else. */
function begin(): { finished: () => boolean; finish: () => Machine | null } | null {
  const canvas = document.createElement("canvas");
  // A device that would draw this without its graphics chip is better off without it.
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true, failIfMajorPerformanceCaveat: true });
  if (!gl || drawsSlowly(gl)) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexShader], [gl.FRAGMENT_SHADER, fragmentShader]] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  return {
    finished: () => !parallel || gl.isContextLost() || gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR) === true,
    finish: () => (gl.getProgramParameter(program, gl.LINK_STATUS) ? build3d(canvas, gl, program) : null),
  };
}

function build3d(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, program: WebGLProgram): Machine {
  gl.useProgram(program);
  const places = new Map<string, WebGLUniformLocation | null>();
  const uniform = (name: string) => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
    return places.get(name) ?? null;
  };
  const machine: Machine = {
    canvas,
    gl,
    uniform,
    foot: slab(gl, 0, rubber + 0.6, 0, 0.7, 0.4),
    body: slab(gl, rubber, rubber + block, 1.4, 1.2, 3.4),
    handle: lathe(gl),
    page: build(gl, [-1, -1, 0, 0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 0, -1, 1, 0, 0, 0, 0, 0, 0], [0, 1, 2, 0, 2, 3]),
  };
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  // Everything once, out of sight: the first drawing is when the graphics chip gets ready.
  canvas.width = 8;
  canvas.height = 8;
  gl.uniform2f(uniform("size"), 8, 8);
  drawStamp(machine, { box: { x: -26, y: -16, w: 60, h: 40 }, t: 0, ink: [0, 0, 0], seed: 0, dark: false });
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  return machine;
}

function drawStamp(
  { gl, uniform, page, foot, body, handle }: Machine,
  { box, t, ink, seed, dark }: { box: { x: number; y: number; w: number; h: number }; t: number; ink: Vector; seed: number; dark: boolean },
) {
  const { x, z, roll, pitch, yaw } = swing(t, box.w, box.h);
  const turn = turned(pitch, roll, yaw);
  const [middleX, middleY] = [box.x + box.w / 2, box.y + box.h / 2];
  const height = z + (Math.abs(turn[2] ?? 0) * box.w) / 2 + (Math.abs(turn[5] ?? 0) * box.h) / 2;
  gl.uniformMatrix3fv(uniform("R"), false, turn);
  gl.uniform2f(uniform("half_"), box.w / 2, box.h / 2);
  gl.uniform3f(uniform("at"), middleX + x * (box.w + 90), middleY, height);
  gl.uniform3f(uniform("eye"), middleX + eye[0], middleY + eye[1], eye[2]);
  gl.uniform1f(uniform("q"), clamp(box.h / 88, 0.9, 1.45));
  gl.uniform1f(uniform("lift"), block + rubber);
  gl.uniform1f(uniform("sd"), seed);
  gl.uniform1f(uniform("night"), dark ? 1 : 0);
  gl.uniform3f(uniform("ink"), ...ink);
  gl.depthMask(false);
  gl.uniform1f(uniform("kind"), 3);
  page();
  gl.depthMask(true);
  for (const [kind, mesh] of [[2, foot], [0, body], [1, handle]] as const) {
    gl.uniform1f(uniform("kind"), kind);
    mesh();
  }
}

let machine: Machine | null = null;
/** There is none on this device, or it is still being made. */
let without = false;
let pressing: Press[] = [];

/** Made while a chat is open, so that the first stamp does not wait for it. */
export function warmStamp(): void {
  if (machine?.gl.isContextLost()) machine = null;
  if (machine || without) return;
  without = true;
  const making = begin();
  if (!making) return;
  let looks = 0;
  const look = () => {
    if (!making.finished() && looks++ < 100) return void setTimeout(look, 50);
    machine = making.finish();
    without = machine === null;
  };
  setTimeout(look, 50);
}

/** A colour of the page as light: "rgb(191, 47, 85)" and what is written like it. */
export function lightOf(colour: string): Vector {
  const [r = 0, g = 0, b = 0] = (colour.match(/[\d.]+/g) ?? []).map(Number);
  return [(r / 255) ** 2.2, (g / 255) ** 2.2, (b / 255) ** 2.2];
}

/** Prints `target`, a message that is hidden until then. False when there is no stamp on this device. */
export function pressStamp(target: HTMLElement, layer: HTMLElement, colour: string, dark: boolean, onPrint: () => void): boolean {
  if (!machine || machine.gl.isContextLost()) {
    warmStamp();
    return false;
  }
  const { canvas } = machine;
  if (canvas.parentElement !== layer) layer.append(canvas);
  canvas.className = "stamp-canvas";
  target.style.visibility = "hidden";
  pressing.push({ target, start: null, ink: lightOf(colour), seed: Math.random(), dark, onPrint, printed: false });
  if (pressing.length === 1) requestAnimationFrame(frame);
  return true;
}

function frame(now: number) {
  const layer = machine?.canvas.parentElement;
  const { come, rest, go } = stampTimes;
  const lost = !machine || !layer?.isConnected || machine.gl.isContextLost();
  for (const press of pressing) {
    press.start ??= now;
    const t = now - press.start;
    if (press.printed || (t < come && !lost)) continue;
    press.printed = true;
    press.target.style.visibility = "";
    if (!lost) press.onPrint();
  }
  pressing = lost ? [] : pressing.filter(({ start, target }) => target.isConnected && now - (start ?? now) < come + rest + go);
  if (!machine || !layer || pressing.length === 0) {
    machine?.canvas.remove();
    return;
  }
  const { gl, canvas, uniform } = machine;
  const [width, height] = [layer.offsetWidth, layer.offsetHeight];
  const density = Math.min(2.5, devicePixelRatio || 1);
  const [w, h] = [Math.round(width * density), Math.round(height * density)];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.uniform2f(uniform("size"), width, height);
  for (const { target, start, ink, seed, dark } of pressing) {
    drawStamp(machine, { box: boxIn(target, layer), t: now - (start ?? now), ink, seed, dark });
  }
  requestAnimationFrame(frame);
}
