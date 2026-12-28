// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A photo is a polaroid: a real thing that lies on the page. Several at once are a loose pile, which one
// goes through with a swipe, a wheel or the arrow keys: the front one slides off to the side, and in again under the others.
// How it looks is src/styles/objects.css; this moves it.
import { calm, clamp, eased, mix } from "../../conversation/page/motion";

/** As wide and as high as the real one: 88 by 107 mm. */
export const card = { width: 244, height: 297, picture: 220 };
/** How far to the side the front one goes. */
const aside = 286;
const mod = (value: number, by: number) => ((value % by) + by) % by;

export interface Lay {
  /** Degrees. */
  turn: number;
  x: number;
  y: number;
}

function dice(text: string): number {
  let h = 7;
  for (const letter of text) h = Math.imul(h ^ letter.charCodeAt(0), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Each lies a little crooked in its own way, and keeps that whatever is on top of it. */
export function layOf(id: string, index: number, count: number): Lay {
  const h = dice(`${id}${index || ""}`);
  const share = (h % 100) / 100;
  if (count < 2) return { turn: (share * 1.7 + 0.7) * (h & 256 ? 1 : -1), x: 0, y: 0 };
  return {
    turn: (share * 2 + 1.4) * (index % 2 ? 1 : -1) * (dice(id) & 256 ? 1 : -1),
    x: ((h >>> 9) % 9) - 4,
    y: ((h >>> 14) % 9) - 4,
  };
}

/** The way it lies, or less so: 1 is straight. */
export const poseOf = ({ x, y, turn }: Lay, straight = 0) => {
  const as = 1 - straight;
  return `translate(${(x * as).toFixed(2)}px,${(y * as).toFixed(2)}px) rotate(${(turn * as).toFixed(3)}deg)`;
};

export interface Sheet extends Lay {
  element: HTMLElement;
  shadow: HTMLElement;
  body: HTMLElement;
  dim: HTMLElement;
  shines: HTMLElement[];
  z: number | null;
  /** On its way over or under the others. */
  going: boolean;
  /** It catches light now. */
  lit: boolean;
  /** Where the light is on it, in percent. */
  light: number | null;
}

/** What a message's piles share: the one in the chat, the one seen from close by, and the one lifted into the menu. */
interface Shared {
  front: number;
  hidden: boolean;
  piles: Set<Pile>;
  /** `x`, `y`: how the front one is turned, from -1 to 1. `under`: those below it, a little later. */
  tilt: { x: number; y: number; underX: number; underY: number; goalX: number; goalY: number; held: boolean; light: number | null };
}
const known = new Map<string, Shared>();

function sharedOf(id: string): Shared {
  let shared = known.get(id);
  if (!shared) {
    shared = {
      front: 0,
      hidden: false,
      piles: new Set(),
      tilt: { x: 0, y: 0, underX: 0, underY: 0, goalX: 0, goalY: 0, held: false, light: null },
    };
    known.set(id, shared);
  }
  return shared;
}

/** For the tests, whose messages have the same ids. */
export const forgetPiles = () => known.clear();

export const frontOf = (id: string) => known.get(id)?.front ?? 0;

/** While it is in the air it does not lie in the chat too. */
export function hidePile(id: string, hidden: boolean) {
  const shared = sharedOf(id);
  shared.hidden = hidden;
  for (const pile of shared.piles) if (!pile.near) pile.root.style.visibility = hidden ? "hidden" : "";
}

/** From close by a photo gets a little less light the further down it lies, and is further out of focus. */
const dimAt = (depth: number) => (0.17 * (1 - Math.exp(-depth * 0.5))).toFixed(3);
const blurAt = (depth: number) => `blur(${(1.9 * (1 - Math.exp(-((depth * 0.4) ** 1.5)))).toFixed(2)}px)`;
type Look = Record<string, string>;

const partsOf = (element: HTMLElement, name: string) => element.querySelector<HTMLElement>(`.${name}`) ?? element;

export class Pile {
  readonly sheets: Sheet[];
  private readonly shared: Shared;
  private at: number | null = null;
  private turning: Animation[] = [];
  private run: object | null = null;
  private next = 0;
  dragging = false;

  constructor(
    readonly id: string,
    readonly root: HTMLElement,
    /** Seen from close by: straight, and the ones below out of focus. */
    readonly near = false,
    private readonly onFront: (front: number) => void = () => {},
  ) {
    this.shared = sharedOf(id);
    const elements = [...root.querySelectorAll<HTMLElement>(".polaroid")];
    this.sheets = elements.map((element, index) => ({
      ...layOf(id, index, elements.length),
      element,
      shadow: partsOf(element, "polaroid-shadow"),
      body: partsOf(element, "polaroid-card"),
      dim: partsOf(element, "polaroid-dim"),
      shines: [...element.querySelectorAll<HTMLElement>(".polaroid-shine")],
      z: null,
      going: false,
      lit: false,
      light: null,
    }));
    if (this.shared.front >= elements.length) this.shared.front = 0;
    this.shared.piles.add(this);
    if (!near && this.shared.hidden) root.style.visibility = "hidden";
    this.draw(this.shared.front);
  }

  get front() {
    return this.shared.front;
  }
  get tilt() {
    return this.shared.tilt;
  }
  get frontSheet() {
    return this.sheets[this.front];
  }
  get lastSheet() {
    return this.sheets[mod(this.front - 1, this.sheets.length)];
  }
  get moving() {
    return this.run !== null || this.dragging;
  }

  leave() {
    this.halt();
    this.shared.piles.delete(this);
    if (this.shared.piles.size === 0 && !this.shared.hidden) {
      Object.assign(this.shared.tilt, { x: 0, y: 0, underX: 0, underY: 0, goalX: 0, goalY: 0, held: false, light: null });
    }
  }

  /** What every part looks like at `at`: 2 is the third photo on top, 2.5 is that one all the way off to the side. */
  private looks(at: number): [HTMLElement, Look][] {
    const count = this.sheets.length;
    const k = Math.floor(at);
    const t = at - k;
    const straight = this.near ? 1 : 0;
    const out = Math.sin(Math.PI * t);
    const e = eased(t);
    const looks: [HTMLElement, Look][] = [];
    this.sheets.forEach((sheet, index) => {
      const place = mod(index - k, count);
      const goes = place === 0 && t > 0;
      const up = place === 0 ? 1 - e : place === 1 % count ? e : 0;
      if (this.near) {
        // One on its way to the back stays sharp while it is still over the others.
        const depth = goes ? eased(clamp((t - 0.35) / 0.65, 0, 1)) * (count - 1) : Math.max(0, place - e);
        looks.push([sheet.dim, { opacity: dimAt(depth) }], [sheet.body, { filter: blurAt(depth) }]);
      }
      if (!goes) {
        looks.push([sheet.element, { transform: poseOf(sheet, straight * up) }]);
        return;
      }
      const over = t < 0.5 ? out : out * 0.35;
      const as = 1 - straight * up;
      looks.push(
        [
          sheet.element,
          {
            transform:
              `translate(${(-aside * out + sheet.x * as).toFixed(2)}px,${(sheet.y * as + 9 * out).toFixed(2)}px) ` +
              `rotate(${(sheet.turn * as - 5 * out).toFixed(3)}deg) perspective(1000px) rotateY(${(-13 * over).toFixed(2)}deg)`,
          },
        ],
        [
          sheet.shadow,
          {
            transform: `translate(${(2 + 7 * over).toFixed(2)}px,${(4 + 13 * over).toFixed(2)}px)`,
            opacity: (0.5 - 0.18 * over).toFixed(3),
          },
        ],
      );
      for (const shine of sheet.shines) {
        looks.push([shine, { transform: `translateX(${mix(sheet.light ?? 90, -90, Math.min(1, t * 1.7)).toFixed(1)}%)` }]);
      }
    });
    return looks;
  }

  /** Which lies on which. */
  private order(at: number) {
    const count = this.sheets.length;
    const k = Math.floor(at);
    const t = at - k;
    this.at = at;
    this.sheets.forEach((sheet, index) => {
      const place = mod(index - k, count);
      const going = place === 0 && t > 0;
      const z = going && t > 0.5 ? 0 : count - place;
      if (sheet.z !== z) {
        sheet.z = z;
        sheet.element.style.zIndex = String(z);
      }
      if (sheet.going === going) return;
      sheet.going = going;
      sheet.element.classList.toggle("polaroid-going", going);
      if (!going) {
        sheet.shadow.style.transform = "";
        sheet.shadow.style.opacity = "";
      }
    });
  }

  draw(at: number) {
    this.order(at);
    for (const [element, look] of this.looks(at)) Object.assign(element.style, look);
    for (const sheet of this.sheets) if (sheet.going) sheet.lit = true;
  }

  halt() {
    for (const animation of this.turning) animation.cancel();
    this.turning = [];
    this.run = null;
  }

  private settle(front: number) {
    this.shared.front = front;
    // The one in the chat and the one seen from close by are the same pile.
    for (const pile of this.shared.piles) {
      if (pile !== this) pile.halt();
      pile.draw(front);
      pile.onFront(front);
    }
  }

  /** Stops where it is, on the photo that is nearest. */
  finish() {
    if (!this.moving) return;
    this.halt();
    this.dragging = false;
    this.settle(mod(Math.round(this.at ?? this.front), this.sheets.length));
  }

  /**
   * The whole way is worked out first and handed to the browser: moved step by step from here, Firefox drew the whole chat
   * again each time.
   */
  private turnTo(to: number, ms: number, ease = eased) {
    const from = this.at ?? this.front;
    const count = this.sheets.length;
    this.halt();
    if (calm()) return this.settle(mod(Math.round(to), count));
    const me = {};
    this.run = me;
    const steps = Math.max(2, Math.ceil(ms / 9));
    const base = Math.floor(Math.min(from, to) + 1e-6);
    // Its two ends are the same photo on its way, not yet or just no longer lying.
    const inside = (value: number) => clamp(value, base + 1e-6, base + 1 - 1e-6);
    const frames = new Map<HTMLElement, Look[]>();
    for (let i = 0; i <= steps; i++) {
      for (const [element, look] of this.looks(inside(mix(from, to, ease(i / steps))))) {
        const all = frames.get(element) ?? [];
        all.push(look);
        frames.set(element, all);
      }
    }
    this.order(inside(from));
    const start = Number(document.timeline.currentTime ?? 0);
    const changes = (all: Look[]) => all.some((look) => Object.entries(look).some(([name, value]) => all[0]?.[name] !== value));
    this.turning = [...frames]
      .filter(([, all]) => changes(all))
      .map(([element, all]) => {
        const animation = element.animate(all, { duration: ms, fill: "both" });
        animation.startTime = start;
        return animation;
      });
    const step = () => {
      if (this.run !== me) return;
      const p = clamp((Number(document.timeline.currentTime ?? 0) - start) / ms, 0, 1);
      if (p < 1) {
        this.order(inside(mix(from, to, ease(p))));
        requestAnimationFrame(step);
        return;
      }
      const front = mod(Math.round(to), count);
      this.settle(front);
      this.halt();
      const again = this.next;
      this.next = 0;
      if (again) this.flip(again, true);
    };
    requestAnimationFrame(step);
  }

  /** To the next one, or the one before. Asked again while one is on its way, it comes right after, a little quicker. */
  flip(by: number, quick = false) {
    if (this.sheets.length < 2) return;
    if (this.run) this.next = by;
    else this.turnTo(Math.round(this.at ?? this.front) + by, quick ? 430 : 600);
  }

  /** Swipes, the wheel and the mouse on `surface`. While `paused` is true (e.g. zoomed), swipes and wheel are left alone. */
  listen(surface: HTMLElement, paused: () => boolean = () => false): () => void {
    const stops = new AbortController();
    const { signal } = stops;
    this.listenToMouse(surface, signal);
    if (this.sheets.length > 1) {
      this.listenToSwipes(surface, signal, paused);
      this.listenToWheel(surface, signal, paused);
    }
    return () => stops.abort();
  }

  private listenToSwipes(surface: HTMLElement, signal: AbortSignal, paused: () => boolean) {
    let drag: { x: number; y: number; at: number; on: boolean; zoom: number; speed: number; lastX: number; last: number } | null = null;
    let swiped = false;
    const settle = (to: number) => this.turnTo(to, 140 + 400 * Math.abs(to - (this.at ?? to)), (t) => 1 - (1 - t) ** 2);
    // A second finger, or zooming in, ends a swipe: what was half turned goes back.
    const abandon = () => {
      const done = drag;
      drag = null;
      if (!done?.on || !this.dragging) return;
      this.dragging = false;
      settle(done.at);
    };
    surface.addEventListener(
      "pointerdown",
      (event) => {
        swiped = false;
        if (!event.isPrimary) {
          abandon();
          return;
        }
        if (event.button !== 0 || this.run || paused()) return;
        const { clientX: x, clientY: y, timeStamp: last } = event;
        const zoom = this.root.getBoundingClientRect().width / card.width || 1;
        drag = { x, y, at: this.front, on: false, zoom, speed: 0, lastX: x, last };
      },
      { signal },
    );
    surface.addEventListener(
      "pointermove",
      (event) => {
        if (!drag) return;
        if (paused()) {
          abandon();
          return;
        }
        const x = event.clientX - drag.x;
        const y = event.clientY - drag.y;
        if (!drag.on) {
          if (Math.hypot(x, y) < 7) return;
          // Up and down is the chat's.
          if (Math.abs(x) <= Math.abs(y)) {
            drag = null;
            return;
          }
          drag.on = swiped = this.dragging = true;
          this.halt();
          surface.setPointerCapture(event.pointerId);
        }
        const dt = event.timeStamp - drag.last;
        if (dt > 0) {
          drag.speed = drag.speed * 0.6 + ((event.clientX - drag.lastX) / dt) * 0.4;
          drag.lastX = event.clientX;
          drag.last = event.timeStamp;
        }
        // To the left the front one stays under the finger. To the right the last one comes out, and then over.
        const u = x / drag.zoom / aside;
        this.draw(x < 0 ? drag.at + Math.asin(Math.min(1, -u)) / Math.PI : drag.at - Math.min(0.96, u * 0.9));
      },
      { signal },
    );
    const drop = (event: PointerEvent) => {
      const done = drag;
      drag = null;
      if (!done?.on || !this.dragging) return;
      this.dragging = false;
      const x = event.clientX - done.x;
      const far = Math.abs(x) > 64 || Math.abs(done.speed) > 0.45;
      const same = Math.abs(done.speed) < 0.2 || Math.sign(done.speed) === Math.sign(x);
      const to = event.type === "pointerup" && far && same ? done.at - Math.sign(x) : done.at;
      settle(to);
    };
    surface.addEventListener("pointerup", drop, { signal });
    surface.addEventListener("pointercancel", drop, { signal });
    // The click at the end of a swipe opens nothing.
    surface.addEventListener(
      "click",
      (event) => {
        if (!swiped) return;
        swiped = false;
        event.stopImmediatePropagation();
        event.preventDefault();
      },
      { capture: true, signal },
    );
  }

  /** Sideways in the chat, where up and down is the chat's; either way from close by. One push is one photo. */
  private listenToWheel(surface: HTMLElement, signal: AbortSignal, paused: () => boolean) {
    let push = { at: 0, last: 0, sum: 0, done: false };
    surface.addEventListener(
      "wheel",
      (event) => {
        if (event.ctrlKey || paused()) return;
        const sideways = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX;
        const upright = event.shiftKey ? 0 : event.deltaY;
        if (!this.near && Math.abs(sideways) <= Math.abs(upright)) return;
        event.preventDefault();
        const by = (Math.abs(upright) > Math.abs(sideways) ? upright : sideways) * (event.deltaMode ? 30 : 1);
        const again = push.done && !this.run && Math.abs(by) > Math.abs(push.last) * 1.4;
        if (event.timeStamp - push.at > 130 || Math.sign(by) !== Math.sign(push.last) || again) {
          push = { at: 0, last: 0, sum: 0, done: false };
        }
        push.at = event.timeStamp;
        push.last = by;
        push.sum += by;
        if (push.done || Math.abs(push.sum) <= 24 || this.run) return;
        push.done = true;
        this.flip(Math.sign(push.sum));
      },
      { passive: false, signal },
    );
  }

  /** Measured on the place where it lies and not on the tilted card, or it would tremble at the edges. */
  private listenToMouse(surface: HTMLElement, signal: AbortSignal) {
    const aim = (event: PointerEvent | null) => {
      if (event?.pointerType === "touch" || calm()) return;
      const { tilt } = this;
      const box = this.root.getBoundingClientRect();
      const x = event ? ((event.clientX - box.left) / box.width) * 2 - 1 : 2;
      const y = event ? ((event.clientY - box.top) / box.height) * 2 - 1 : 2;
      const over = Math.abs(x) < 1.06 && Math.abs(y) < 1.06;
      tilt.goalX = over ? clamp(x, -1, 1) : 0;
      tilt.goalY = over ? clamp(y, -1, 1) : 0;
      wakeTilts();
    };
    surface.addEventListener("pointermove", aim, { signal });
    surface.addEventListener("pointerleave", () => aim(null), { signal });
  }

  /** Lifted or put back it goes flat, as it then turns by itself. */
  hold(held: boolean) {
    this.tilt.held = held;
    if (!calm()) wakeTilts();
  }
}

// Under the mouse a polaroid gives way, like a card pressed down with a finger: it turns towards where the mouse is and catches
// the light as it does. Flat, there is no light on it. The ones underneath follow a little later, and less the deeper they lie.
const most = 13;
const tilted = (x: number, y: number) =>
  `perspective(1000px) rotateX(${(-y * most).toFixed(2)}deg) rotateY(${(x * most).toFixed(2)}deg)`;
let awake = false;
let last = 0;

function wakeTilts() {
  if (awake) return;
  awake = true;
  last = performance.now();
  requestAnimationFrame(tiltStep);
}

function tiltStep(now: number) {
  const dt = clamp((now - last) / 1000, 0, 0.05);
  last = now;
  const e = 1 - Math.exp(-dt / 0.13);
  let more = false;
  for (const { tilt, piles } of known.values()) {
    if (piles.size === 0) continue;
    const moving = [...piles].some((pile) => pile.moving);
    const still = tilt.held || moving;
    tilt.x += ((still ? 0 : tilt.goalX) - tilt.x) * e;
    tilt.y += ((still ? 0 : tilt.goalY) - tilt.y) * e;
    tilt.underX += (tilt.x - tilt.underX) * e;
    tilt.underY += (tilt.y - tilt.underY) * e;
    // The light comes in over the edge as it turns away from flat, and always runs the way the mouse goes.
    const s = clamp(tilt.x * 0.8 + tilt.y * 0.45, -1, 1);
    if (moving && tilt.light !== null) tilt.light += (Math.sign(tilt.light || 1) * 64 - tilt.light) * e;
    else tilt.light = Math.abs(s) < 0.004 ? null : Math.sign(s) * (76 * Math.abs(s) - 62);
    const turn = Math.max(...[tilt.x, tilt.y, tilt.underX, tilt.underY].map(Math.abs));
    const flat = turn < 0.003 && (still || (tilt.goalX === 0 && tilt.goalY === 0));
    if (!flat) more ||= still || Math.abs(tilt.goalX - tilt.underX) + Math.abs(tilt.goalY - tilt.underY) > 0.002;
    for (const pile of piles) tiltPile(pile, flat, moving);
  }
  if (more) requestAnimationFrame(tiltStep);
  else awake = false;
}

function tiltPile(pile: Pile, flat: boolean, moving: boolean) {
  const { tilt, sheets, front, root } = pile;
  if (flat && !root.classList.contains("polaroids-tilted")) return;
  root.classList.toggle("polaroids-tilted", !flat);
  sheets.forEach((sheet, index) => {
    const depth = mod(index - front, sheets.length);
    const less = 0.62 ** depth;
    const [x, y] = depth ? [tilt.underX * less, tilt.underY * less] : [tilt.x, tilt.y];
    sheet.body.style.transform = flat ? "" : tilted(x, y);
    sheet.light = depth || flat ? null : tilt.light;
    if (moving) return;
    if (depth > 0) {
      if (!sheet.lit) return;
      sheet.lit = false;
      for (const shine of sheet.shines) shine.style.transform = "";
      sheet.shadow.style.transform = "";
      return;
    }
    sheet.lit = !flat;
    for (const shine of sheet.shines) shine.style.transform = sheet.light === null ? "" : `translateX(${sheet.light.toFixed(1)}%)`;
    // The side that comes up throws a longer shadow.
    sheet.shadow.style.transform = flat ? "" : `translate(${(2 - 5 * x).toFixed(2)}px,${(4 - 5 * y).toFixed(2)}px)`;
  });
}
