// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Room for a new message, and then the message. The chat is one body on one spring: whatever changes, it
// stays where the eye last saw it and glides from there, keeping its speed, so that two changes close together are still one
// movement. Only when it is there does the new message come, and the others never move meanwhile.
import { layPolaroid } from "../../media/polaroid/arrive";
import { calm } from "./motion";
import type { Ground } from "./ground";
import { pressStamp } from "./stamp";
import { laySticker } from "./sticker";

const spring = 30;
const step = 1000 / 120;
/** More than these at once are news from while the app was away: they are there, and nothing lands. */
export const mostAtOnce = 3;

type Moment = readonly [at: number, lead: number, speed: number];

/** The whole way from `from` to nothing. What is seen follows the spring, `lead`, a little behind: so it also sets off gently. */
export function glidePath(from: number, startLead = 0, startSpeed = 0): Moment[] {
  let [at, lead, speed] = [from, from + startLead, startSpeed];
  const path: Moment[] = [[at, lead, speed]];
  const dt = step / 1000;
  const e = Math.exp(-spring * dt);
  while (path.length < 200 && (Math.abs(at) > 0.4 || Math.abs(lead) > 0.4 || Math.abs(speed) > 12)) {
    const b = speed + spring * lead;
    lead = (lead + b * dt) * e;
    speed = b * e - spring * lead;
    at += (lead - at) * (1 - e);
    path.push([at, lead, speed]);
  }
  path.push([0, 0, 0]);
  return path;
}

export interface Before {
  /** The last rows, and where they were seen. */
  rows: [key: string, y: number][];
  keys: Set<string>;
}

export interface Arrivals {
  /** Before a rendering changes the rows. Null: nothing will move. */
  before(atBottom: boolean): Before | null;
  after(before: Before | null, follows: boolean): void;
  /** The reader goes somewhere else. */
  settle(): void;
}

export function createArrivals(options: {
  scroller: () => HTMLElement | null;
  sheet: () => HTMLElement | null;
  ground: () => Ground | null;
}): Arrivals {
  let glide: { animation: Animation; path: Moment[] } | null = null;
  let [lead, speed] = [0, 0];
  let waiting = new Map<string, HTMLElement>();

  const rows = () => [...(options.sheet()?.querySelectorAll<HTMLElement>(":scope > .timeline-rows > li[data-row]") ?? [])];
  const seenAt = (row: Element) => row.getBoundingClientRect().top - (options.scroller()?.getBoundingClientRect().top ?? 0);

  function halt() {
    if (!glide) {
      [lead, speed] = [0, 0];
      return;
    }
    const { animation, path } = glide;
    glide = null;
    const index = Math.round(Number(animation.currentTime ?? 0) / step);
    const [at, itsLead, itsSpeed] = path[Math.min(path.length - 1, index)] ?? [0, 0, 0];
    [lead, speed] = [itsLead - at, itsSpeed];
    animation.onfinish = null;
    animation.cancel();
  }

  function comeIn() {
    const landing = waiting;
    waiting = new Map();
    for (const row of landing.values()) {
      row.classList.remove("timeline-soon");
      if (row.isConnected) land(row);
    }
  }

  function land(row: HTMLElement) {
    const message = row.querySelector<HTMLElement>(".message");
    const area = row.closest<HTMLElement>(".conversation") ?? row.closest<HTMLElement>(".timeline");
    if (!message || !area) return;
    const mine = message.classList.contains("message-own");
    const ripple = (target: HTMLElement) => () => options.ground()?.ripple(target);
    // Whoever sends it steps up beside it.
    const lane = message.querySelector<HTMLElement>(".message-lane");
    lane?.animate([{ transform: "translateX(-64px)" }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(.25,.8,.25,1)" });
    const layer = layerIn(area);
    const pile = message.querySelector<HTMLElement>(".polaroids");
    if (pile) layPolaroid(pile, layer, mine, ripple(pile));
    const bubble = message.querySelector<HTMLElement>(".message-bubble");
    if (!bubble) {
      if (!pile) slideIn(message, mine);
      return;
    }
    // One that waits for the internet is not printed yet.
    if (bubble.classList.contains("message-bubble-waiting") || message.classList.contains("message-poll")) slideIn(bubble, mine);
    else if (!mine) laySticker(bubble, layer, ripple(bubble));
    else {
      const style = getComputedStyle(bubble);
      const colour = getComputedStyle(bubble, "::before").backgroundColor;
      if (!pressStamp(bubble, layer, colour, style.colorScheme.includes("dark"), ripple(bubble))) slideIn(bubble, mine, ripple(bubble));
    }
  }

  function settle() {
    halt();
    const left = waiting;
    waiting = new Map();
    for (const row of left.values()) row.classList.remove("timeline-soon");
  }

  return {
    before(atBottom) {
      if (calm() || !atBottom || !options.sheet()) {
        settle();
        return null;
      }
      const all = rows();
      const seen = all.slice(-8).map((row): [string, number] => [row.dataset.row ?? "", seenAt(row)]);
      return { rows: seen, keys: new Set(all.map((row) => row.dataset.row ?? "")) };
    },

    after(before, follows) {
      const sheet = options.sheet();
      if (!before || !follows || !sheet || before.keys.size === 0) return;
      const all = rows();
      const known = all.map((row) => before.keys.has(row.dataset.row ?? "")).lastIndexOf(true);
      const fresh = known < 0 ? [] : all.slice(known + 1);
      if (known < 0 || fresh.length > mostAtOnce) return settle();
      const last = before.rows.filter(([key]) => all.some((row) => row.dataset.row === key)).at(-1);
      const anchor = last && all.find((row) => row.dataset.row === last[0]);
      if (fresh.length === 0 && !glide) return;
      for (const row of fresh) {
        if (!row.querySelector(".message")) continue;
        row.classList.add("timeline-soon");
        waiting.set(row.dataset.row ?? "", row);
      }
      halt();
      // Without the glide, as `halt` took it away: where the row is now, and from where it is seen to come.
      const from = last && anchor ? last[1] - seenAt(anchor) : 0;
      if (Math.abs(from) < 0.5 && Math.abs(speed) < 12) return comeIn();
      const path = glidePath(from, lead, speed);
      const animation = sheet.animate(
        path.map(([y]) => ({ transform: `translateY(${y.toFixed(2)}px)` })),
        { duration: (path.length - 1) * step, easing: "linear" },
      );
      glide = { animation, path };
      animation.onfinish = () => {
        glide = null;
        comeIn();
      };
    },

    settle,
  };
}

function slideIn(element: HTMLElement, mine: boolean, onDown?: () => void) {
  const animation = element.animate([{ transform: `translateX(${mine ? 64 : -64}px)` }, { transform: "none" }], {
    duration: 260,
    easing: "cubic-bezier(.25,.8,.25,1)",
  });
  if (onDown) animation.onfinish = onDown;
}

/** Over the messages and what one writes in, never in the way of a press. */
function layerIn(area: HTMLElement): HTMLElement {
  const old = area.querySelector<HTMLElement>(":scope > .page-layer");
  if (old) return old;
  const layer = document.createElement("div");
  layer.className = "page-layer";
  layer.setAttribute("aria-hidden", "true");
  area.append(layer);
  return layer;
}
