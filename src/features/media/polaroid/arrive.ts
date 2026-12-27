// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A photo is put down on the page from the side of whoever sends it: one edge touches first, then it
// lies flat.
import { boxIn, eased, run } from "../../conversation/page/motion";
import { hidePile } from "./pile";

const ms = 620;

export function layPolaroid(pile: HTMLElement, layer: HTMLElement, mine: boolean, onDown: () => void): void {
  const id = pile.dataset.pile;
  const row = pile.closest("li");
  if (!id || !row) return;
  const side = mine ? 1 : -1;
  const copy = pile.cloneNode(true) as HTMLElement;
  copy.classList.add("polaroids-flying");
  copy.inert = true;
  for (const element of [copy, ...copy.querySelectorAll("*")]) element.removeAttribute("data-testid");
  const far = copy.querySelector<HTMLElement>(".polaroid-shadow-far");
  const close = copy.querySelector<HTMLElement>(".polaroid-shadow");
  const shines = copy.querySelectorAll<HTMLElement>(".polaroid-shine");
  hidePile(id, true);
  layer.append(copy);
  let down = false;
  run((t) => {
    // It can be another element by now: the message was sent meanwhile.
    const place = row.querySelector<HTMLElement>(".polaroids");
    const p = t / ms;
    if (p > 0.74 && !down && place) {
      down = true;
      onDown();
    }
    if (p >= 1 || !place || !layer.isConnected) {
      hidePile(id, false);
      copy.remove();
      return true;
    }
    const { x, y, w } = boxIn(place, layer);
    const near = Math.min(1, p / 0.8);
    const away = (1 - near) ** 2.1;
    const z = 170 * (1 - near ** 2.3);
    const edge = p < 0.8 ? 1 - (0.55 * p) / 0.8 : 0.45 * (1 - eased((p - 0.8) / 0.2));
    copy.style.transform =
      `translate(${(x + side * away * (w + 90)).toFixed(2)}px,${(y + away * 70).toFixed(2)}px) perspective(1000px) ` +
      `translateZ(${z.toFixed(2)}px) rotateY(${(-side * 20 * edge).toFixed(2)}deg) rotateX(${(9 * edge).toFixed(2)}deg) ` +
      `rotate(${(side * 11 * away).toFixed(2)}deg)`;
    for (const shine of shines) shine.style.transform = `translateX(${(-side * (90 - 180 * Math.min(1, p / 0.9))).toFixed(1)}%)`;
    // How far it is off the page shows in its shadow: a sharp one close by gives way to a wide, soft one.
    const height = Math.min(1, z / 110 + edge * 0.25);
    if (far) {
      far.style.opacity = String(0.34 * Math.min(1, height * 1.6));
      far.style.transform = `translate(${5 + 9 * height}px,${8 + 20 * height}px)`;
    }
    if (close) close.style.opacity = String(0.5 * (1 - height));
    return false;
  });
}
