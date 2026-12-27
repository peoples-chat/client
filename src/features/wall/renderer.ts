// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Draws the things in 3D. Their light was worked out once, in Blender; here it only shifts a little when a
// thing is turned, and what is glossy catches it. One that hangs still is a picture and costs nothing: it is only drawn again
// while it moves. Where there is no WebGL its front is drawn, flat, and it does not turn.
import type { WallPiece } from "../../backend/wall";
import { aspectOf, coverOf } from "./covers";
import { bytesOf } from "./bytes";
import { decodeImage } from "./image";
import { paint } from "./paint";
import { dimensions, thingShapes, type ThingName } from "./things";

/** How far away the eye is, in cm. */
const eye = 62;
/** The room around a thing that turning it takes, in cm. */
export const room = 1.7;
/** Bytes per corner: place 3 floats, normal and surface 4 bytes, light and own picture 4 shorts, gloss 4 bytes. */
const stride = 28;

const vertexShader = `#version 300 es
precision highp float;
layout(location=0) in vec3 place; layout(location=1) in vec4 normal; layout(location=2) in vec4 uv; layout(location=3) in vec4 gloss;
uniform vec2 grow, size; uniform vec3 middle; uniform mat3 turn; uniform float scale, eye, deep;
out vec3 N, P; out vec4 U, G; flat out int K;
void main() {
  K = int(normal.w * 127. + .5);
  vec3 p = place; p.xy += sign(p.xy) * grow; if (K > 0 && p.z > 2.) p.z += deep;
  vec3 q = turn * (p - middle); P = q; N = normal.xyz; U = uv; G = gloss;
  float w = (eye - q.z) / eye;
  gl_Position = vec4(2. * q.xy * scale / size, 2.5 * (w - 1.), w);
}`;
const fragmentShader = `#version 300 es
precision highp float;
in vec3 N, P; in vec4 U, G; flat in int K; out vec4 colour;
uniform sampler2D light, first, second; uniform mat3 turn; uniform float eye, dim; uniform int glass;
const vec3 L = vec3(-.461, .501, .732);
// The window that shines on it
float window(vec3 d, float b) {
  vec2 w = vec2(dot(d, normalize(vec3(.74, .67, 0))), dot(d, normalize(vec3(.5, -.55, .67))));
  vec2 s = smoothstep(vec2(.3 + b), vec2(.3 - b), abs(w));
  return s.x * s.y * step(0., dot(d, L));
}
void main() {
  vec3 n0 = normalize(N), n = turn * n0, v = normalize(vec3(0, 0, eye) - P), r = reflect(-v, n);
  float facing = max(dot(n, v), 0.), fresnel = .04 + .96 * pow(1. - facing, 5.);
  if (K == glass) {
    float s = window(r, .05);
    colour = vec4(vec3(1., .95, .86) * (s * .42 + fresnel * .5) * dim, .1 + fresnel * .4);
    return;
  }
  vec3 lit = texture(light, U.xy).rgb; lit *= lit * 1.5; vec3 c = lit;
  if (K > 0) { vec3 t = K == 1 ? texture(first, U.zw).rgb : texture(second, U.zw).rgb; c = pow(t, vec3(2.2)) * lit * 1.62; }
  // Turned to the window it gets lighter, away from it darker
  c *= clamp((.42 + max(dot(n, L), 0.)) / (.42 + max(dot(n0, L), 0.)), .55, 1.5);
  float rough = G.x, metal = G.y, coat = G.z, blur = .04 + rough * .62;
  float s = window(r, blur) * (.13 / (.13 + blur));
  vec3 tint = mix(vec3(1., .95, .86), normalize(lit + .02) * 1.7, metal);
  c += tint * s * (metal > .5 ? 1.5 : .05 + fresnel * 2.2 + (1. - rough) * .09);
  c += tint * (metal > .5 ? .16 + .5 * smoothstep(-.4, 1., r.y - r.x) : 0.);
  c += vec3(1., .95, .86) * coat * (window(r, .12) * .2 + fresnel * .35);
  colour = vec4(pow(max(c * dim, 0.), vec3(1. / 2.2)), 1);
}`;

interface Engine {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  at: (name: string) => WebGLUniformLocation | null;
  things: Map<ThingName, { shape: WebGLVertexArrayObject; light: WebGLTexture }>;
  painted: Map<string, { key: string; texture: WebGLTexture }>;
  finer: EXT_texture_filter_anisotropic | null;
  /** The processor does the work of a graphics card: enough for a picture, not for what moves. */
  slow: boolean;
}
let engine: Engine | null = null;
let loading: Promise<void> | null = null;
/** At most so many covers and labels are kept painted. */
const mostPainted = 40;

function texture({ gl, finer }: Pick<Engine, "gl" | "finer">, source: TexImageSource, into?: WebGLTexture): WebGLTexture {
  const made = into ?? gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, made);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  if (finer) gl.texParameterf(gl.TEXTURE_2D, finer.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  return made;
}

async function start(): Promise<void> {
  await document.fonts?.load('900 40px "Peoples Cut"').catch(() => []);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 4;
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true });
  if (!gl) return;
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertexShader], [gl.FRAGMENT_SHADER, fragmentShader]] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  const places = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    if (!places.has(name)) places.set(name, gl.getUniformLocation(program, name));
    return places.get(name) ?? null;
  };
  gl.uniform1i(at("light"), 0);
  gl.uniform1i(at("first"), 1);
  gl.uniform1i(at("second"), 2);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const named = gl.getExtension("WEBGL_debug_renderer_info");
  const card = String(gl.getParameter(named ? named.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  const finer = gl.getExtension("EXT_texture_filter_anisotropic");
  const things: Engine["things"] = new Map();
  const { meshes } = await import("./meshes");
  await Promise.all(
    (Object.keys(meshes) as ThingName[]).map(async (name) => {
      const light = await decodeImage(meshes[name].light);
      const bytes = bytesOf(meshes[name].shape);
      const { verts } = thingShapes[name];
      const shape = gl.createVertexArray();
      gl.bindVertexArray(shape);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, bytes.subarray(0, verts * stride), gl.STATIC_DRAW);
      const parts = [[3, gl.FLOAT, false, 0], [4, gl.BYTE, true, 12], [4, gl.UNSIGNED_SHORT, true, 16], [4, gl.UNSIGNED_BYTE, true, 24]] as const;
      parts.forEach(([count, type, whole, offset], index) => {
        gl.enableVertexAttribArray(index);
        gl.vertexAttribPointer(index, count, type, whole, stride, offset);
      });
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bytes.subarray(verts * stride), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      things.set(name, { shape, light: texture({ gl, finer }, light) });
    }),
  );
  engine = { canvas, gl, at, things, painted: new Map(), finer, slow: /swiftshader|llvmpipe|softpipe|software|basic render/i.test(card) };
  // The system took the graphics memory: the next wall starts anew.
  canvas.addEventListener("webglcontextlost", () => {
    engine = null;
    loading = null;
  });
}

/** Done when things can be drawn, in 3D or flat. */
export function loadThings(): Promise<void> {
  loading ??= start().catch(() => {});
  return loading;
}
/** Whether a thing can be drawn as often as turning it takes. */
export const canTurn = () => engine !== null && !engine.slow;

/** Changes when what is printed on a piece does. */
export const looksOf = (piece: WallPiece) =>
  [piece.kind, piece.title, piece.by, piece.cover?.length, piece.cover?.slice(-40), coverOf(piece) !== null, piece.size].join("|");

function painted(own: Engine, piece: WallPiece, surface: string): WebGLTexture {
  const id = `${piece.id}/${surface}`;
  const key = looksOf(piece);
  const known = own.painted.get(id);
  own.painted.delete(id);
  const made = known?.key === key ? known.texture : texture(own, paint(piece, surface, dimensions(piece, aspectOf(piece))), known?.texture);
  own.painted.set(id, { key, texture: made });
  const [oldest] = own.painted;
  if (own.painted.size > mostPainted && oldest) {
    own.gl.deleteTexture(oldest[1].texture);
    own.painted.delete(oldest[0]);
  }
  return made;
}

export interface Pose {
  /** Pixels of the canvas per cm. */
  scale: number;
  /** In degrees: the top away from the eye, and the right side away from it. */
  x?: number;
  y?: number;
  night?: boolean;
}

export function draw(canvas: HTMLCanvasElement, piece: WallPiece, { scale, x = 0, y = 0, night = false }: Pose): void {
  const size = dimensions(piece, aspectOf(piece));
  const { shape, grow, deep, name } = size;
  const [W, H] = [Math.ceil((size.width + 2 * room) * scale), Math.ceil((size.height + 2 * room) * scale)];
  if (canvas.width !== W || canvas.height !== H) [canvas.width, canvas.height] = [W, H];
  const flat = canvas.getContext("2d");
  if (!flat) return;
  flat.clearRect(0, 0, W, H);
  const [, first = null, second = null] = shape.surfaces;
  const thing = engine?.things.get(name);
  if (!engine || !thing || first === null) {
    if (first === null) return;
    const front = paint(piece, first, size);
    const [left = 0, right = 0, bottom = 0, top = 0] = shape.rects[first] ?? [];
    flat.fillStyle = name === "frame" ? "#b5793a" : "#2b2422";
    flat.fillRect(room * scale, room * scale, size.width * scale, size.height * scale);
    flat.drawImage(front, (room + left - shape.lo[0]) * scale, (room + shape.hi[1] - top) * scale, (right - left + 2 * grow[0]) * scale, (top - bottom + 2 * grow[1]) * scale);
    return;
  }
  const { canvas: stage, gl, at } = engine;
  const pictures = [painted(engine, piece, first), shape.surfaces.length > 3 && second !== null ? painted(engine, piece, second) : null];
  if (stage.width < W || stage.height < H) [stage.width, stage.height] = [Math.max(stage.width, W), Math.max(stage.height, H)];
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, thing.light);
  pictures.forEach((picture, index) => {
    if (!picture) return;
    gl.activeTexture(gl.TEXTURE1 + index);
    gl.bindTexture(gl.TEXTURE_2D, picture);
  });
  const [a, b] = [(x * Math.PI) / 180, (y * Math.PI) / 180];
  const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
  gl.uniformMatrix3fv(at("turn"), false, [cb, sa * sb, -ca * sb, 0, ca, sa, sb, -sa * cb, ca * cb]);
  gl.uniform2f(at("grow"), grow[0], grow[1]);
  gl.uniform2f(at("size"), W, H);
  gl.uniform3f(at("middle"), (shape.lo[0] + shape.hi[0]) / 2, (shape.lo[1] + shape.hi[1]) / 2, (shape.hi[2] + deep) / 2);
  gl.uniform1f(at("deep"), deep);
  gl.uniform1f(at("scale"), scale);
  gl.uniform1f(at("eye"), eye);
  gl.uniform1f(at("dim"), night ? 0.72 : 1);
  gl.uniform1i(at("glass"), shape.surfaces.length - 1);
  gl.bindVertexArray(thing.shape);
  const [numbers, bytes] = shape.wide ? [gl.UNSIGNED_INT, 4] : [gl.UNSIGNED_SHORT, 2];
  gl.drawElements(gl.TRIANGLES, shape.solid, numbers, 0);
  if (shape.count > shape.solid) gl.drawElements(gl.TRIANGLES, shape.count - shape.solid, numbers, shape.solid * bytes);
  gl.bindVertexArray(null);
  flat.drawImage(stage, 0, stage.height - H, W, H, 0, 0, W, H);
}
