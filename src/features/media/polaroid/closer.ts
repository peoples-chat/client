// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. Looking closer: the polaroid itself comes up to the eye. The same thing in the same shape, only nearer,
// and it goes back to where it lies.
import { calm, mix } from "../../conversation/page/motion";
import { card, frontOf, hidePile, Pile, poseOf } from "./pile";

const easing = "cubic-bezier(.3,.05,.15,1)";

/** The same curve as `easing`, to reckon with. */
export function curve(x: number, a = 0.3, b = 0.05, c = 0.15, d = 1): number {
  let [low, high, t] = [0, 1, x];
  for (let i = 0; i < 22; i++) {
    t = (low + high) / 2;
    if (3 * a * t * (1 - t) ** 2 + 3 * c * t * t * (1 - t) + t ** 3 < x) low = t;
    else high = t;
  }
  return 3 * b * t * (1 - t) ** 2 + 3 * d * t * t * (1 - t) + t ** 3;
}

/** From `from` to `to` in `ms`, with a speed (px per ms) at either end. */
export function glide(from: number, to: number, startSpeed: number, endSpeed: number, ms: number, t: number): number {
  const a = t * t;
  const b = a * t;
  return (2 * b - 3 * a + 1) * from + (b - 2 * a + t) * ms * startSpeed + (3 * a - 2 * b) * to + (b - a) * ms * endSpeed;
}

/** How fast it goes where two ways meet: never so fast that it would have to turn back, if it goes on the same way. */
function joint(first: number, firstMs: number, second: number, secondMs: number): number {
  const [a, b] = [first / firstMs, second / secondMs];
  return a * b > 0 ? (2 * a * b) / (a + b) : a * 0.45;
}

const outTime = (distance: number) => Math.min(330, Math.max(150, 120 + Math.abs(distance) * 0.7));

function along(element: HTMLElement, ms: number, transform: (t: number) => string): Animation {
  const steps = Math.max(2, Math.ceil(ms / 9));
  return element.animate(
    Array.from({ length: steps + 1 }, (_, i) => ({ transform: transform(i / steps) })),
    { duration: ms, fill: "both" },
  );
}

const placed = (x: number, y: number, scale: number) =>
  `translate(${x.toFixed(2)}px,${y.toFixed(2)}px) scale(${scale.toFixed(4)})`;

/** Room for the button below it. */
const foot = 72;

export interface Closer {
  pile: Pile;
  /** It goes back to where it lies, and then `done`. */
  putBack(done: () => void): void;
  /** At once, as when something else takes the screen. */
  leave(): void;
}

/** Brings the pile of the message `id` up into `layer`, which covers the window. Null: it is not on the screen. */
export function bringCloser(id: string, layer: HTMLElement, onFront: (front: number) => void): Closer | null {
  const find = () => [...document.querySelectorAll<HTMLElement>(".timeline .polaroids")].filter(({ dataset }) => dataset.pile === id).at(-1);
  const source = find();
  const near = layer.querySelector<HTMLElement>(".look-near");
  const haze = layer.querySelector<HTMLElement>(".look-haze");
  if (!source || !near || !haze) return null;
  const still = calm();
  const [width, height] = [layer.offsetWidth, layer.offsetHeight];
  const many = source.querySelectorAll(".polaroid").length > 1;
  const scale = Math.max(0.6, Math.min((width - (many ? 56 : 30)) / card.width, (height - 2 * foot) / card.height));
  const [w, h] = [card.width * scale, card.height * scale];
  const [x, y] = [(width - w) / 2, (height - h) / 2];
  Object.assign(near.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });

  const copy = source.cloneNode(true) as HTMLElement;
  copy.classList.add("polaroids-near");
  if (source.closest(".shell[data-radio]") || source.closest(".main")?.querySelector(':scope > .pane-header[data-tone="radio"]')) {
    copy.classList.add("polaroids-night");
  }
  copy.inert = true;
  copy.style.visibility = "";
  copy.style.setProperty("zoom", String(scale));
  for (const element of [copy, ...copy.querySelectorAll("*")]) element.removeAttribute("data-testid");
  near.replaceChildren(copy);
  const pile = new Pile(id, copy, true, onFront);

  /**
   * Where it lies, and how far it has to slide to be clear of what lies over it: one that is partly under the header or the
   * composer cannot be lifted straight through that.
   */
  const lies = () => {
    const element = find();
    const scroller = element?.closest(".timeline-scroller")?.getBoundingClientRect();
    if (!element || !scroller || scroller.width === 0) return null;
    const frame = layer.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    let slide = 0;
    if (!still && box.top < scroller.top + 6) slide = scroller.top - box.top + 16;
    else if (!still && box.bottom > scroller.bottom - 4) slide = scroller.bottom - box.bottom - 18;
    return {
      element,
      slide,
      x: box.left + box.width / 2 - frame.left - width / 2,
      y: box.top + box.height / 2 - frame.top + slide - y - h / 2,
    };
  };

  let sliding: Animation | null = null;
  /** That first bit is done by the photo in the chat itself, so that the header really is on top of it. */
  const slideOut = (element: HTMLElement, distance: number, ms: number, speed: number, back: boolean) => {
    element.style.zIndex = "9";
    const animation = along(element, ms, (t) => {
      const at = back ? glide(distance, 0, speed, 0, ms, t) : glide(0, distance, 0, speed, ms, t);
      return `translateY(${at.toFixed(2)}px)`;
    });
    sliding = animation;
    animation.finished
      .catch(() => {})
      .then(() => {
        animation.cancel();
        element.style.zIndex = "";
        if (sliding === animation) sliding = null;
      });
    return animation;
  };

  const leave = () => {
    sliding?.cancel();
    pile.leave();
    hidePile(id, false);
    pile.hold(false);
  };

  /** The shadow, the turn and the light of a polaroid on its way up or down. */
  const lift = (up: boolean, ms: number) => {
    const options = { duration: ms, easing, fill: "both" } as const;
    const to = (element: HTMLElement | null | undefined, look: Record<string, string>) => {
      if (!element) return;
      const now = getComputedStyle(element);
      element.animate([Object.fromEntries(Object.keys(look).map((name) => [name, now.getPropertyValue(name)])), look], options);
    };
    to(copy.querySelector<HTMLElement>(".polaroid-shadow-far"), {
      opacity: up ? "0.36" : "0",
      transform: up ? "translate(9px,20px)" : "translate(5px,8px)",
    });
    to(pile.lastSheet?.shadow, { opacity: up ? "0" : "0.5" });
    const front = pile.frontSheet;
    if (!front) return;
    // Turned to the side it already leans to, so its angle grows a little and then goes, and never back and forth.
    const way = up ? 1 : -1;
    const lean = front.turn < 0 ? -1 : 1;
    const turned = (a: number, b: number) => `perspective(1000px) rotateX(${a}deg) rotateY(${b}deg)`;
    copy.querySelector(".polaroid-deck")?.animate(
      [
        { transform: turned(0, 0), easing: "cubic-bezier(.45,0,.4,1)" },
        { transform: turned(-9 * way, 13 * way * lean), offset: 0.42, easing: "ease-in-out" },
        { transform: turned(0, 0) },
      ],
      { duration: ms },
    );
    // The light runs over it while it is turned, and is off the other side before it is straight again.
    const from = front.light !== null && Math.abs(front.light) < 62 ? front.light : -90 * way * lean;
    for (const shine of front.shines) {
      shine.animate([{ transform: `translateX(${from}%)` }, { transform: `translateX(${90 * way * lean}%)` }], {
        duration: ms * 0.86,
        easing: "cubic-bezier(.35,.2,.6,.9)",
        fill: "backwards",
      });
    }
  };
  const depths = (up: boolean, ms: number) => {
    if (!many) return;
    for (const { dim, body } of pile.sheets) {
      const [dark, soft] = [getComputedStyle(dim).opacity, getComputedStyle(body).filter];
      const timing = { duration: ms, easing: "ease-in-out", fill: up ? "none" : "both" } as const;
      if (Number(dark) !== 0) dim.animate(up ? [{ opacity: 0 }, { opacity: dark }] : [{ opacity: dark }, { opacity: 0 }], timing);
      if (soft !== "none" && soft !== "blur(0px)") {
        const sharp = "blur(0px)";
        body.animate(up ? [{ filter: sharp }, { filter: soft }] : [{ filter: soft }, { filter: sharp }], timing);
      }
    }
  };

  if (still) {
    haze.style.opacity = "1";
    hidePile(id, true);
    return {
      pile,
      leave,
      putBack(done) {
        leave();
        done();
      },
    };
  }

  // --- Up.
  const ms = 480;
  const start = lies() ?? { element: source, slide: 0, x: 0, y: height };
  const outMs = outTime(start.slide);
  const speed = start.slide ? joint(start.slide, outMs, -start.y, ms) : 0;
  pile.hold(true);
  haze.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: "cubic-bezier(.3,.2,.3,1)", fill: "both" });
  lift(true, ms);
  depths(true, ms);
  along(near, ms, (t) => {
    const u = curve(t);
    const at = start.slide ? glide(start.y, 0, speed, 0, ms, t) : start.y * (1 - u);
    return placed(start.x * (1 - u), at, mix(1 / scale, 1, u));
  }).finished.then(
    () => pile.hold(false),
    () => {},
  );
  const lifted = pile.frontSheet;
  // It is picked up the way it lies, and only comes straight once it is well off the page.
  lifted?.element.animate(
    [
      { transform: poseOf(lifted) },
      { transform: poseOf(lifted), offset: 0.22, easing: "ease-in-out" },
      { transform: poseOf(lifted, 1) },
    ],
    { duration: ms },
  );
  let waits = false;
  if (start.slide) {
    // All of it is made ready at the press, and only set going once the photo is clear of the edge.
    const ready = layer.getAnimations({ subtree: true });
    for (const animation of ready) animation.pause();
    waits = true;
    layer.classList.add("look-waits");
    const out = slideOut(source, start.slide, outMs, speed, false);
    out.finished.then(
      () => {
        if (!waits) return;
        waits = false;
        hidePile(id, true);
        layer.classList.remove("look-waits");
        for (const animation of ready) animation.play();
      },
      () => {},
    );
  } else hidePile(id, true);

  return {
    pile,
    leave,
    putBack(done) {
      if (waits) {
        waits = false;
        const back = sliding;
        const end = () => {
          leave();
          done();
        };
        if (!back) return end();
        back.reverse();
        back.finished.then(end, end);
        return;
      }
      pile.hold(true);
      pile.finish();
      const down = 400;
      haze.animate([{ opacity: getComputedStyle(haze).opacity }, { opacity: 0 }], { duration: down, easing: "ease-in-out", fill: "both" });
      lift(false, down);
      depths(false, down);
      const sheet = pile.sheets[frontOf(id)];
      sheet?.element.animate([{ transform: getComputedStyle(sheet.element).transform }, { transform: poseOf(sheet) }], {
        duration: down,
        easing: "ease-in-out",
        fill: "both",
      });
      const now = getComputedStyle(near).transform;
      const back = lies();
      const end = () => {
        leave();
        done();
      };
      if (!back) {
        near
          .animate([{ transform: now }, { transform: `translate(0,${height}px)` }], { duration: down, easing, fill: "both" })
          .finished.then(end, end);
        return;
      }
      const slideMs = outTime(back.slide);
      const landing = back.slide ? -joint(back.slide, slideMs, -back.y, down) : 0;
      const sink = along(near, down, (t) => {
        const u = curve(t);
        return placed(back.x * u, back.slide ? glide(0, back.y, 0, landing, down, t) : back.y * u, mix(1, 1 / scale, u));
      });
      sink.finished.then(() => {
        if (!back.slide) return end();
        const slid = slideOut(back.element, back.slide, slideMs, landing, true);
        hidePile(id, false);
        layer.classList.add("look-waits");
        slid.finished.then(end, end);
      }, end);
    },
  };
}
