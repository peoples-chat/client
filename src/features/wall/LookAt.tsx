// SPDX-License-Identifier: AGPL-3.0-only
// No White Noise source. A thing held up to the eye, with what its owner says about it. The same thing in the same shape, only
// nearer; a press beside it puts it back where it was.
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WallPiece } from "../../backend/wall";
import { useT } from "../../i18n";
import { useBackStep } from "../../shell/useHistoryDepth";
import { useLatest } from "../../ui";
import { calm, eased, run } from "../conversation/page/motion";
import { aspectOf } from "./covers";
import { canTurn } from "./renderer";
import { Thing, type ThingHandle } from "./Thing";
import { dimensions } from "./things";

const easing = "cubic-bezier(.3,.05,.15,1)";
const [upMs, backMs] = [520, 420];

export function LookAt({
  piece,
  scale,
  lean,
  from,
  night,
  onClose,
  children,
}: {
  piece: WallPiece;
  /** How it hangs: CSS pixels per cm, and degrees. */
  scale: number;
  lean: number;
  from: HTMLElement;
  night: boolean;
  onClose: () => void;
  children: (leave: (then?: () => void, off?: boolean) => void) => ReactNode;
}) {
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const said = useRef<HTMLDivElement>(null);
  const thing = useRef<ThingHandle>(null);
  const leaving = useRef(false);
  const swinging = useRef(0);
  const [near, setNear] = useState(scale);
  const size = dimensions(piece, aspectOf(piece));

  const placeOf = () => {
    const [a, b] = [from.getBoundingClientRect(), holder.current?.parentElement?.getBoundingClientRect()];
    if (!b || a.width === 0) return null;
    return `translate(${a.left + a.width / 2 - b.left - b.width / 2}px,${a.top + a.height / 2 - b.top - b.height / 2}px)`;
  };
  // It is turned a little on its way, so that one sees how thick it is.
  const swing = (ms: number, up: boolean) => {
    const own = (swinging.current += 1);
    const side = lean < 0 ? -1 : 1;
    const [x, y] = thing.current?.at() ?? [0, 0];
    thing.current?.hold(true);
    if (ms < 2 || !canTurn()) {
      thing.current?.show(0, 0, up ? 1 : 0);
      thing.current?.hold(false);
      return;
    }
    run((passed) => {
      if (swinging.current !== own || !thing.current) return true;
      const at = Math.min(1, passed / ms);
      const way = Math.sin(Math.PI * at) ** 1.2;
      const kept = 1 - eased(Math.min(1, at * 2));
      thing.current.show((up ? 20 : -13) * way + x * kept, (up ? -24 : 16) * side * way + y * kept, up ? eased(at) : 1 - eased(at));
      if (at < 1) return false;
      thing.current.hold(false);
      return true;
    });
  };

  useLayoutEffect(() => {
    const element = layer.current;
    const card = said.current;
    const own = holder.current;
    if (!element || !card || !own) return;
    const before = document.activeElement;
    const others = [...document.body.children].filter(
      (other) => other !== element && !other.hasAttribute("inert") && !other.hasAttribute("data-above-modals") && other.tagName !== "SCRIPT",
    );
    for (const other of others) other.setAttribute("inert", "");
    element.focus({ preventScroll: true });
    const place = holder.current?.parentElement;
    const fit = () => place && Math.min((place.clientWidth - 48) / size.width, (place.clientHeight - 60) / size.height, 40);
    const to = fit() || scale;
    setNear(to);
    const start = placeOf();
    const ms = calm() ? 1 : upMs;
    if (!calm() && start) {
      own.animate([{ transform: `${start} scale(${scale / to}) rotate(${lean}deg)` }, { transform: "none" }], { duration: ms, easing });
      element.querySelector(".wall-near-haze")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ms, easing: "ease-in-out" });
      const wide = card.offsetWidth < element.offsetWidth * 0.7;
      card.animate([{ transform: wide ? "translateX(70px)" : "translateY(108%)" }, { transform: "none" }], { duration: ms - 60, easing });
    }
    swing(ms, true);
    const onResize = () => setNear(fit() || scale);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      swinging.current += 1;
      for (const other of others) other.removeAttribute("inert");
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const leave = (then?: () => void, off = false) => {
    if (leaving.current) return;
    leaving.current = true;
    const [element, card, own] = [layer.current, said.current, holder.current];
    const done = () => {
      onClose();
      then?.();
    };
    const end = off ? `translate(-20%,${window.innerHeight}px) scale(.6) rotate(-24deg)` : placeOf();
    if (calm() || !element || !card || !own || !end) return done();
    element.style.pointerEvents = "none";
    const hold = { duration: backMs, fill: "forwards" } as const;
    element.querySelector(".wall-near-haze")?.animate([{ opacity: 1 }, { opacity: 0 }], { ...hold, easing: "ease-in-out" });
    const wide = card.offsetWidth < element.offsetWidth * 0.7;
    if (wide) card.style.visibility = "hidden";
    else card.animate([{ transform: "none" }, { transform: "translateY(108%)" }], { ...hold, duration: 300, easing });
    swing(backMs, false);
    const back = own.animate([{ transform: "none" }, { transform: off ? end : `${end} scale(${scale / near}) rotate(${lean}deg)` }], {
      ...hold,
      easing: off ? "cubic-bezier(.5,0,.8,.6)" : easing,
    });
    back.finished.then(done, done);
  };
  useBackStep(() => leave());

  // Before anybody else hears of it: a sheet it is drawn over would close. Wherever the focus is: a button that was pressed can
  // be gone.
  const onKey = useLatest((event: KeyboardEvent) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") leave();
    else if (event.key === "Tab") {
      const stops = [...(layer.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey.current(event);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);

  return createPortal(
    <div ref={layer} className="wall-near" role="dialog" aria-modal="true" aria-label={piece.title} tabIndex={-1} data-testid="wall-near">
      <i className={night ? "wall-near-haze wall-near-night" : "wall-near-haze"} />
      <button type="button" className="wall-near-back" aria-label={t("media.put-back")} data-testid="wall-near-close" onClick={() => leave()} />
      <div className="wall-near-place">
        <div ref={holder} className="wall-near-thing">
          <Thing ref={thing} piece={piece} scale={near} night={night} near />
        </div>
      </div>
      <div ref={said} className="ui-modal wall-near-said">
        <h2>{piece.title}</h2>
        {piece.by && <p className="wall-near-by">{piece.by}</p>}
        {children(leave)}
      </div>
    </div>,
    document.body,
  );
}
